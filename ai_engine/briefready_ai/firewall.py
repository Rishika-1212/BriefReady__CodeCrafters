"""The Assumption Firewall.

Gemini is treated as an *untrusted witness*. Nothing it labels ``confirmed`` reaches the brief
unless its ``evidence_quote`` can be located in the client's raw text:

1. exact substring match; else
2. match after case / whitespace / smart-quote normalisation (still exact coordinates); else
3. fuzzy match with ``partial_ratio >= 88`` (rapidfuzz), *plus two guards* a pure similarity
   score cannot give you: the numbers inside the quote must equal the numbers inside the matched
   window (``$5,000`` must never "fuzzy-match" ``$50,000``), and negation must agree
   (``should have login`` must never match ``should not have login``).

Items that fail are demoted to ``unclear`` (or ``missing`` when no quote was given at all),
shown to the user as "To be confirmed", and recorded as an ``assumption_blocked`` audit flag.

On top of evidence verification the firewall applies two deterministic cross-checks and one
deterministic completion step:

* a ``confirmed`` *budget* item must contain a money / number entity, and a ``confirmed``
  *timeline* item a date / duration entity (so "reasonable budget" and "ASAP" can never be
  confirmed);
* archetype checklist gaps (``archetypes.py``) are merged in as ``missing`` items.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Optional, Sequence

from . import _textmatch as tm
from .archetypes import checklist_by_key, get_checklist, is_addressed
from .schemas import (
    AuditFlag,
    AuditFlagType,
    BlockReason,
    GeminiRequirement,
    Importance,
    ItemOrigin,
    MatchType,
    PreprocessedText,
    ProjectArchetype,
    RequirementCategory,
    RequirementItem,
    RequirementStatus,
    SourceSpan,
)

FUZZY_THRESHOLD = 88
MIN_FUZZY_QUOTE_CHARS = 12  # shorter quotes must match exactly - fuzzy on 5 chars proves nothing
MAX_EVIDENCE_CHARS = 400  # a quote this long is "the whole brief", not evidence
GAP_DEDUPE_SIMILARITY = 80

_WRAP_CHARS = "\"'`“”‘’«» "


# --------------------------------------------------------------------------------------
# Spans
# --------------------------------------------------------------------------------------
def utf16_len(s: str) -> int:
    return len(s.encode("utf-16-le")) // 2


def make_span(text: str, start: int, end: int, match_type: MatchType, score: float) -> SourceSpan:
    """Build a ``SourceSpan``. ``matched_text`` is always ``text[start:end]`` by construction."""
    return SourceSpan(
        start_char=start,
        end_char=end,
        start_utf16=utf16_len(text[:start]),
        end_utf16=utf16_len(text[:end]),
        matched_text=text[start:end],
        match_type=match_type,
        score=round(min(max(score, 0.0), 100.0), 2),
    )


# --------------------------------------------------------------------------------------
# Quote verification
# --------------------------------------------------------------------------------------
@dataclass(frozen=True)
class QuoteVerification:
    ok: bool
    reason: Optional[BlockReason] = None
    best_score: float = 0.0
    span: Optional[SourceSpan] = None


def clean_quote(quote: str) -> str:
    """Strip whitespace, wrapping quote marks and leading / trailing ellipses the LLM may add."""
    q = (quote or "").strip()
    # Loop: wrapping marks and ellipses can nest in either order ("...", “quote”...).
    for _ in range(4):
        before = q
        q = q.strip(_WRAP_CHARS)
        q = re.sub(r"^(?:\.{3}|…)\s*", "", q)
        q = re.sub(r"\s*(?:\.{3}|…)$", "", q)
        if q == before:
            break
    return q.strip()


_NUMBER_RE = re.compile(r"\d[\d,]*(?:\.\d+)?")
_NEGATION_RE = re.compile(r"\b(?:no|not|never|none|nor|neither|without|cannot|nothing|nobody)\b|n't\b")


def _numbers(text: str) -> frozenset[str]:
    return frozenset(n.replace(",", "").rstrip(".") for n in _NUMBER_RE.findall(text))


def _has_negation(text: str) -> bool:
    return _NEGATION_RE.search(text) is not None


def _is_word_char(ch: str) -> bool:
    return ch.isalnum() or ch == "_"


def _snap_to_words(text: str, start: int, end: int) -> tuple[int, int]:
    """Widen a fuzzy window to whole words and trim whitespace (cleaner highlights)."""
    while start > 0 and _is_word_char(text[start]) and _is_word_char(text[start - 1]):
        start -= 1
    while end < len(text) and _is_word_char(text[end - 1]) and _is_word_char(text[end]):
        end += 1
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return start, end


def verify_quote(
    source_text: str,
    quote: str,
    *,
    threshold: float = FUZZY_THRESHOLD,
    max_chars: int = MAX_EVIDENCE_CHARS,
) -> QuoteVerification:
    """Locate ``quote`` in ``source_text`` and return exact coordinates, or the reason it failed.

    This is the single verifier shared by requirement evidence and chat-trigger evidence.
    """
    cleaned = clean_quote(quote)
    if not cleaned:
        return QuoteVerification(False, BlockReason.QUOTE_MISSING)
    if len(cleaned) > max_chars:
        return QuoteVerification(False, BlockReason.EVIDENCE_TOO_BROAD)
    if not source_text:
        return QuoteVerification(False, BlockReason.QUOTE_NOT_FOUND)

    # 1. exact
    idx = source_text.find(cleaned)
    if idx >= 0:
        return QuoteVerification(True, None, 100.0, make_span(source_text, idx, idx + len(cleaned), MatchType.EXACT, 100.0))

    # 2. exact after normalisation (case, whitespace runs, smart quotes / dashes)
    norm_src = tm.normalize_with_map(source_text)
    norm_q = tm.normalize_plain(cleaned)
    if not norm_q:
        return QuoteVerification(False, BlockReason.QUOTE_MISSING)
    idx = norm_src.text.find(norm_q)
    if idx >= 0:
        start = norm_src.index_map[idx]
        end = norm_src.index_map[idx + len(norm_q) - 1] + 1
        return QuoteVerification(True, None, 100.0, make_span(source_text, start, end, MatchType.NORMALIZED, 100.0))

    # 3. fuzzy, with number + negation guards
    best = 0.0
    if len(norm_q) >= MIN_FUZZY_QUOTE_CHARS:
        al = tm.partial_ratio_alignment(norm_q, norm_src.text)
        best = al.score
        if al.score >= threshold and al.end > al.start:
            start = norm_src.index_map[al.start]
            end = norm_src.index_map[al.end - 1] + 1
            start, end = _snap_to_words(source_text, start, end)
            window = tm.normalize_plain(source_text[start:end])
            if _numbers(norm_q) != _numbers(window):
                return QuoteVerification(False, BlockReason.NUMBER_MISMATCH, best)
            if _has_negation(norm_q) != _has_negation(window):
                return QuoteVerification(False, BlockReason.NEGATION_MISMATCH, best)
            return QuoteVerification(True, None, best, make_span(source_text, start, end, MatchType.FUZZY, best))
    return QuoteVerification(False, BlockReason.QUOTE_NOT_FOUND, best)


# --------------------------------------------------------------------------------------
# Requirement audit
# --------------------------------------------------------------------------------------
def item_id_for(label: str) -> str:
    """Stable id derived from the label, so the same requirement keeps its id across re-analyses."""
    digest = hashlib.sha1(tm.normalize_plain(label).encode("utf-8")).hexdigest()[:8]
    return f"req_{digest}"


_STATUS_RANK = {RequirementStatus.CONFIRMED: 0, RequirementStatus.UNCLEAR: 1, RequirementStatus.MISSING: 2}
_IMPORTANCE_RANK = {Importance.CRITICAL: 0, Importance.STANDARD: 1, Importance.MINOR: 2}


@dataclass
class AuditResult:
    confirmed: list[RequirementItem] = field(default_factory=list)
    unclear: list[RequirementItem] = field(default_factory=list)
    missing: list[RequirementItem] = field(default_factory=list)
    flags: list[AuditFlag] = field(default_factory=list)


def _specificity_failure(category: RequirementCategory, span: SourceSpan, pre: PreprocessedText) -> Optional[BlockReason]:
    """Budget needs a figure; timeline needs a concrete date or duration. 'ASAP' / 'jaldi' / unanchored phrases fail."""
    if category == RequirementCategory.BUDGET:
        if not pre.entities_in(span.start_char, span.end_char, {"MONEY", "CARDINAL"}):
            return BlockReason.NO_BUDGET_FIGURE
    elif category == RequirementCategory.TIMELINE:
        if not pre.entities_in(span.start_char, span.end_char, {"DATE", "TIME"}):
            return BlockReason.NO_DATE_OR_DURATION
        vague_hits = pre.vague_in(span.start_char, span.end_char)
        if any(v.kind in {"urgency", "timeline"} for v in vague_hits) and not re.search(r"\d", span.matched_text):
            return BlockReason.NO_DATE_OR_DURATION
    return None


def _vague_terms(pre: PreprocessedText, span: Optional[SourceSpan]) -> list[str]:
    if span is None:
        return []
    seen: list[str] = []
    for v in pre.vague_in(span.start_char, span.end_char):
        if v.matched_text.lower() not in (s.lower() for s in seen):
            seen.append(v.matched_text)
    return seen


def audit_extraction(
    source_text: str,
    wire_items: Sequence[GeminiRequirement],
    pre: PreprocessedText,
    *,
    archetype: ProjectArchetype = ProjectArchetype.OTHER,
    threshold: float = FUZZY_THRESHOLD,
) -> AuditResult:
    """Verify every Gemini requirement against the source text and partition by *verified* status."""
    checklist = checklist_by_key(archetype)
    result = AuditResult()
    chosen: dict[str, RequirementItem] = {}

    for w in wire_items:
        label = re.sub(r"\s+", " ", (w.label or "")).strip() or "Untitled requirement"
        description = (w.description or "").strip() or label
        quote = (w.evidence_quote or "").strip()
        key = (w.checklist_key or "").strip() or None
        if key not in checklist:
            key = None
        importance = checklist[key].importance if key else Importance.STANDARD
        item_id = item_id_for(label)
        reason_text = (w.reason or "").strip() or None

        def build(status: RequirementStatus, span: Optional[SourceSpan], reason: Optional[str], blocked: bool = False) -> RequirementItem:
            return RequirementItem(
                id=item_id, label=label, description=description, category=w.category, status=status,
                importance=importance, origin=ItemOrigin.GEMINI, checklist_key=key,
                evidence_quote=span.matched_text if span else None, evidence_span=span, reason=reason,
                vague_terms=_vague_terms(pre, span), assumption_blocked=blocked,
            )

        if w.status == RequirementStatus.CONFIRMED:
            v = verify_quote(source_text, quote, threshold=threshold) if quote else QuoteVerification(False, BlockReason.QUOTE_MISSING)
            if not v.ok:
                new_status = RequirementStatus.UNCLEAR if quote else RequirementStatus.MISSING
                item = build(
                    new_status, None,
                    "Not stated explicitly by the client - the AI's supporting quote could not be verified in the request.",
                    blocked=True,
                )
                result.flags.append(AuditFlag(
                    type=AuditFlagType.ASSUMPTION_BLOCKED,
                    message=f"Blocked AI assumption '{label}': evidence quote failed verification ({v.reason.value}). Downgraded to {new_status.value}.",
                    item_id=item_id, item_label=label, original_status=RequirementStatus.CONFIRMED.value,
                    claimed_quote=quote or None, reason=v.reason, best_score=round(v.best_score, 2),
                ))
            else:
                failure = _specificity_failure(w.category, v.span, pre)
                if failure is not None:
                    item = build(
                        RequirementStatus.UNCLEAR, v.span,
                        "The client touched on this but gave no concrete figure or date." ,
                    )
                    result.flags.append(AuditFlag(
                        type=AuditFlagType.SPECIFICITY_DOWNGRADE,
                        message=f"'{label}' downgraded to unclear: evidence is real but not specific ({failure.value}).",
                        item_id=item_id, item_label=label, original_status=RequirementStatus.CONFIRMED.value,
                        claimed_quote=quote, reason=failure,
                    ))
                else:
                    item = build(RequirementStatus.CONFIRMED, v.span, None)
        elif w.status == RequirementStatus.UNCLEAR:
            span = None
            if quote:
                v = verify_quote(source_text, quote, threshold=threshold)
                if v.ok:
                    span = v.span
                else:
                    result.flags.append(AuditFlag(
                        type=AuditFlagType.UNVERIFIED_EVIDENCE_REMOVED,
                        message=f"Removed unverifiable quote from unclear item '{label}' ({v.reason.value}).",
                        item_id=item_id, item_label=label, original_status=RequirementStatus.UNCLEAR.value,
                        claimed_quote=quote, reason=v.reason, best_score=round(v.best_score, 2),
                    ))
            item = build(RequirementStatus.UNCLEAR, span, reason_text or "Vague or ambiguous as stated.")
        else:  # MISSING - any quote is ignored by definition
            item = build(RequirementStatus.MISSING, None, reason_text or "Not mentioned in the client's request.")

        prior = chosen.get(item_id)
        if prior is None or _STATUS_RANK[item.status] < _STATUS_RANK[prior.status]:
            chosen[item_id] = item

    for item in chosen.values():
        {RequirementStatus.CONFIRMED: result.confirmed, RequirementStatus.UNCLEAR: result.unclear, RequirementStatus.MISSING: result.missing}[item.status].append(item)

    def doc_order(i: RequirementItem) -> int:
        return i.evidence_span.start_char if i.evidence_span else 10**9

    result.confirmed.sort(key=doc_order)
    result.unclear.sort(key=doc_order)
    return result


# --------------------------------------------------------------------------------------
# Archetype gap merge
# --------------------------------------------------------------------------------------
def merge_archetype_gaps(
    source_text: str,
    archetype: ProjectArchetype,
    existing: Sequence[RequirementItem],
    pre: PreprocessedText,
) -> tuple[list[RequirementItem], list[AuditFlag]]:
    """Return ``missing`` items for every checklist topic the client never touched and Gemini never raised."""
    existing_keys = {i.checklist_key for i in existing if i.checklist_key}
    existing_labels = [i.label for i in existing]
    gaps: list[RequirementItem] = []
    flags: list[AuditFlag] = []

    for ci in get_checklist(archetype):
        if ci.key in existing_keys or is_addressed(ci, source_text, pre):
            continue
        if any(tm.token_set_ratio(ci.label, lab) >= GAP_DEDUPE_SIMILARITY for lab in existing_labels):
            continue
        gaps.append(RequirementItem(
            id=f"gap_{ci.key}", label=ci.label, description=ci.description, category=ci.category,
            status=RequirementStatus.MISSING, importance=ci.importance, origin=ItemOrigin.ARCHETYPE,
            checklist_key=ci.key, reason="Not mentioned in the client's request.",
        ))
        flags.append(AuditFlag(
            type=AuditFlagType.ARCHETYPE_GAP_ADDED,
            message=f"Added deterministic {archetype.value} checklist gap: {ci.label}.",
            item_id=f"gap_{ci.key}", item_label=ci.label,
        ))
    return gaps, flags


# --------------------------------------------------------------------------------------
# One-call entry point
# --------------------------------------------------------------------------------------
@dataclass
class FirewallResult:
    confirmed: list[RequirementItem]
    unclear: list[RequirementItem]
    missing: list[RequirementItem]
    audit_flags: list[AuditFlag]


def run_firewall(
    source_text: str,
    wire_items: Sequence[GeminiRequirement],
    archetype: ProjectArchetype,
    pre: PreprocessedText,
    *,
    threshold: float = FUZZY_THRESHOLD,
) -> FirewallResult:
    """Audit Gemini's items, then complete the picture with deterministic archetype gaps."""
    audited = audit_extraction(source_text, wire_items, pre, archetype=archetype, threshold=threshold)
    everything = [*audited.confirmed, *audited.unclear, *audited.missing]
    gaps, gap_flags = merge_archetype_gaps(source_text, archetype, everything, pre)
    missing = sorted(
        [*audited.missing, *gaps],
        key=lambda i: (_IMPORTANCE_RANK[i.importance], 0 if i.origin == ItemOrigin.ARCHETYPE else 1),
    )
    return FirewallResult(audited.confirmed, audited.unclear, missing, [*audited.flags, *gap_flags])
