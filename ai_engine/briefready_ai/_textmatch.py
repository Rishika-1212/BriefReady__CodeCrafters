"""Low-level text-matching helpers (private; used by firewall, archetypes and pipeline).

Two jobs:

1. **Normalisation with an index map** -- lower-case, NFKC, smart-quote/dash folding and
   whitespace collapsing, while remembering which original character every normalised
   character came from. That is what lets a fuzzy match found in normalised space be mapped
   back to exact coordinates in the untouched source string.
2. **Fuzzy primitives** -- ``partial_ratio_alignment`` and ``token_set_ratio``. They use
   ``rapidfuzz`` when it is installed. If it is not, a slower pure-Python ``difflib``
   fallback with the same semantics keeps the engine working (and keeps the unit tests
   runnable in minimal environments). Production should install rapidfuzz.
"""

from __future__ import annotations

import difflib
import re
import unicodedata
from typing import NamedTuple

try:  # pragma: no cover - exercised implicitly depending on the environment
    from rapidfuzz import fuzz as _rf_fuzz
except ImportError:  # pragma: no cover
    _rf_fuzz = None

# Tests flip this to exercise the pure-Python path even when rapidfuzz is installed.
_FORCE_FALLBACK = False


def rapidfuzz_available() -> bool:
    return _rf_fuzz is not None and not _FORCE_FALLBACK


# --------------------------------------------------------------------------------------
# Normalisation
# --------------------------------------------------------------------------------------
_ZERO_WIDTH = {"​", "‌", "‍", "⁠", "﻿", "­"}
_PUNCT_TABLE = str.maketrans(
    {
        "“": '"',
        "”": '"',
        "„": '"',
        "‘": "'",
        "’": "'",
        "‚": "'",
        "–": "-",
        "—": "-",
        "−": "-",
        "‐": "-",
        "‑": "-",
    }
)


class NormalizedText(NamedTuple):
    text: str
    index_map: list[int]  # index_map[i] = index in the original string of normalised char i


def normalize_with_map(text: str) -> NormalizedText:
    """Casefold + NFKC + fold smart punctuation + collapse whitespace, keeping an index map."""
    out: list[str] = []
    idx: list[int] = []
    prev_space = False
    for i, ch in enumerate(text):
        if ch in _ZERO_WIDTH:
            continue
        piece = unicodedata.normalize("NFKC", ch).translate(_PUNCT_TABLE).casefold()
        for p in piece:
            if p.isspace():
                if prev_space:
                    continue
                out.append(" ")
                idx.append(i)
                prev_space = True
            else:
                out.append(p)
                idx.append(i)
                prev_space = False
    return NormalizedText("".join(out), idx)


def normalize_plain(text: str) -> str:
    return normalize_with_map(text).text.strip()


# --------------------------------------------------------------------------------------
# Fuzzy primitives
# --------------------------------------------------------------------------------------
class Alignment(NamedTuple):
    score: float  # 0-100
    start: int  # window start in the haystack
    end: int  # window end (exclusive) in the haystack


def ratio(a: str, b: str) -> float:
    if not a and not b:
        return 100.0
    if not a or not b:
        return 0.0
    if rapidfuzz_available():
        return float(_rf_fuzz.ratio(a, b))
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() * 100.0


def partial_ratio_alignment(needle: str, haystack: str) -> Alignment:
    """Best-matching window of ``haystack`` for ``needle`` (needle should be the shorter one)."""
    if not needle or not haystack:
        return Alignment(0.0, 0, 0)
    if len(needle) > len(haystack):
        return Alignment(ratio(needle, haystack), 0, len(haystack))
    if rapidfuzz_available():
        try:
            al = _rf_fuzz.partial_ratio_alignment(needle, haystack)
        except AttributeError:  # very old rapidfuzz without the alignment API
            al = None
        if al is not None:
            return Alignment(float(al.score), int(al.dest_start), int(al.dest_end))
    return _fallback_alignment(needle, haystack)


def _fallback_alignment(needle: str, hay: str) -> Alignment:
    n, h = len(needle), len(hay)
    best_score, best_start, best_end = 0.0, 0, min(n, h)
    starts = [0] + [m.start() for m in re.finditer(r"(?<=\s)\S", hay)]

    sm = difflib.SequenceMatcher(None, autojunk=False)
    sm.set_seq2(needle)  # seq2 statistics are cached across set_seq1 calls

    def consider(s: int, e: int) -> None:
        nonlocal best_score, best_start, best_end
        sm.set_seq1(hay[s:e])
        if sm.real_quick_ratio() * 100 <= best_score:
            return
        if sm.quick_ratio() * 100 <= best_score:
            return
        score = sm.ratio() * 100
        if score > best_score:
            best_score, best_start, best_end = score, s, e

    for s in starts:
        consider(s, min(h, s + n))

    # Refine the window length around the best start (handles inserted / dropped words).
    lo = max(1, int(n * 0.8))
    hi = min(h - best_start, int(n * 1.25) + 1)
    start0 = best_start
    for length in range(lo, hi + 1):
        consider(start0, start0 + length)
    return Alignment(best_score, best_start, best_end)


def _tokens(text: str) -> list[str]:
    return re.findall(r"\w+", normalize_plain(text))


def token_set_ratio(a: str, b: str) -> float:
    """Order-insensitive similarity (rapidfuzz semantics); used to dedupe labels / questions."""
    if rapidfuzz_available():
        return float(_rf_fuzz.token_set_ratio(a, b))
    ta, tb = set(_tokens(a)), set(_tokens(b))
    if not ta or not tb:
        return 0.0
    inter = ta & tb
    diff_a, diff_b = ta - tb, tb - ta
    if inter and (not diff_a or not diff_b):
        return 100.0
    t0 = " ".join(sorted(inter))
    t1 = (t0 + " " + " ".join(sorted(diff_a))).strip()
    t2 = (t0 + " " + " ".join(sorted(diff_b))).strip()
    return max(ratio(t0, t1), ratio(t0, t2), ratio(t1, t2))
