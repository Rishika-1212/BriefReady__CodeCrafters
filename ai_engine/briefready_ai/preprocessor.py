"""Deterministic NLP pre-pass: sentences, vague-language flags and baseline entities.

Everything returned is expressed as exact ``(start_char, end_char)`` offsets into the
*unmodified* input string, so downstream code (the firewall, the frontend highlighter) can
trust the coordinates.

spaCy is optional at runtime:

* With ``en_core_web_sm`` available we use it for POS / lemma flagging and NER, and add a
  rule-based ``sentencizer`` instead of the dependency parser. The parser is excluded at load
  time (``exclude=["parser"]``), which keeps the process comfortably inside the ~180 MB budget.
* Without it we fall back to a regex sentence splitter and regex entity patterns. The regex
  entity patterns also run *alongside* spaCy as a backstop, because ``en_core_web_sm`` is
  weak on things like ``Rs 50,000``, ``5 lakh`` or ``in 3 weeks``.
"""

from __future__ import annotations

import bisect
import logging
import re
import threading
from typing import Optional

from .schemas import EntitySpan, PreprocessedText, SentenceSpan, VagueFlag

logger = logging.getLogger(__name__)

SPACY_MODEL = "en_core_web_sm"
ENTITY_LABELS = {"MONEY", "DATE", "TIME", "CARDINAL"}

# --------------------------------------------------------------------------------------
# Lazy spaCy loader
# --------------------------------------------------------------------------------------
_NLP = None
_NLP_FAILED = False
_NLP_LOCK = threading.Lock()


def get_nlp():
    """Load ``en_core_web_sm`` once, lazily. Returns ``None`` if spaCy / the model is missing."""
    global _NLP, _NLP_FAILED
    if _NLP is not None or _NLP_FAILED:
        return _NLP
    with _NLP_LOCK:
        if _NLP is None and not _NLP_FAILED:
            try:
                import spacy

                # Disable heavy unused pipeline components to stay well within Render's 512 MB RAM limit
                nlp = spacy.load(SPACY_MODEL, exclude=["parser", "textcat", "senter"])
                if "sentencizer" not in nlp.pipe_names:
                    nlp.add_pipe("sentencizer", first=True)
                _NLP = nlp
            except Exception as exc:  # ImportError, OSError (model missing), ...
                logger.warning(
                    "spaCy / %s unavailable (%s); using regex-only preprocessing. "
                    "Install with: pip install spacy && python -m spacy download %s",
                    SPACY_MODEL,
                    exc,
                    SPACY_MODEL,
                )
                _NLP_FAILED = True
    return _NLP


def warm_up() -> bool:
    """Call at FastAPI startup to pay the model-load cost once. True if spaCy is active."""
    return get_nlp() is not None


# --------------------------------------------------------------------------------------
# Vague-language lexicon
# --------------------------------------------------------------------------------------
# (canonical term, alternation of surface forms, kind, reason)
_VAGUE_ENTRIES: list[tuple[str, str, str, str]] = [
    ("modern", r"modern|contemporary|state[- ]of[- ]the[- ]art|cutting[- ]edge", "aesthetic",
     "Subjective style - needs reference sites or concrete design criteria."),
    ("simple", r"simple|simpler|simplest|simplistic|straightforward|basic", "scope",
     "'Simple' / 'basic' does not define what is in or out of scope."),
    ("user-friendly", r"user[- ]friendly|easy[- ]to[- ]use|easy to navigate|intuitive|seamless|smooth|easy|easier", "usability",
     "Usability claim with no measurable acceptance criteria."),
    ("fast", r"fast|faster|fastest|quick|quickly|speedy|snappy|lightning[- ]fast|high[- ]performance|performant", "performance",
     "Performance claim with no target (e.g. page load under 2s)."),
    ("ASAP", r"asap|a\.s\.a\.p|urgent|urgently|immediately|right away|as soon as possible|rush|jaldi|jldi|fatafat|turant", "urgency",
     "Urgency with no actual deadline date."),
    ("soon", r"soon|shortly|in no time|quick turnaround|sometime|someday|eventually|later|a few (?:days|weeks|months)|couple of (?:days|weeks|months)", "timeline",
     "Vague timing - needs a concrete date or duration."),
    ("clean", r"clean|minimal|minimalist|sleek|elegant|neat|beautiful|attractive|stylish|nice|pretty|professional(?:-looking)?|premium|polished|eye[- ]catching|catchy|stunning|awesome", "aesthetic",
     "Subjective visual quality - needs references or a style guide."),
    ("scalable", r"scalable|scalability|scale (?:up|well)|future[- ]proof|robust|flexible|extensible|enterprise[- ]grade|high[- ]traffic", "scale",
     "Scale claim with no numbers (users, requests, data volume)."),
    ("best", r"best|best[- ]in[- ]class|world[- ]class|top[- ]notch|top[- ]quality|high[- ]quality|great|good|excellent|perfect|better|superior|amazing", "quality",
     "Unmeasurable quality claim."),
    ("secure", r"secure|secured", "quality", "Security level unspecified (standards, compliance, auth method)."),
    ("etc", r"etc\.?|and so on|and more|and stuff|things like|something like|similar to|just like|same as|like (?:amazon|flipkart|uber|ola|airbnb|netflix|instagram|facebook|zomato|swiggy|shopify|etsy|tiktok|youtube)", "scope",
     "Open-ended / by-analogy scope - the actual feature list is unstated."),
    ("a few", r"a few|several|many|lots of|a lot of|numerous", "quantity",
     "Unquantified amount."),
    ("large", r"small|big|large|huge|tiny|massive|bigger|smaller", "quantity",
     "Relative size with no number."),
    ("affordable", r"cheap|affordable|low[- ]cost|reasonable|budget[- ]friendly|expensive|not too (?:expensive|much)|within budget|flexible budget", "budget",
     "Budget described without a figure."),
]

_VAGUE_REGEXES: list[tuple[str, re.Pattern[str], str, str]] = [
    (
        canonical,
        re.compile(rf"(?<![\w])(?:{alt})(?![\w])", re.IGNORECASE),
        kind,
        reason,
    )
    for canonical, alt, kind, reason in _VAGUE_ENTRIES
]

# Single-word surface forms, used to match *lemmas* in the POS pass ("faster" -> "fast").
_LEMMA_LOOKUP: dict[str, tuple[str, str, str]] = {}
for _canonical, _alt, _kind, _reason in _VAGUE_ENTRIES:
    for _piece in _alt.split("|"):
        if re.fullmatch(r"[a-z]+", _piece):
            _LEMMA_LOOKUP.setdefault(_piece, (_canonical, _kind, _reason))

_COMPARATIVE_TAGS = {"JJR", "JJS", "RBR", "RBS"}


# --------------------------------------------------------------------------------------
# Regex entity backstop
# --------------------------------------------------------------------------------------
_NUM = r"(?:\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
_MONTH_FULL = r"(?:january|february|march|april|june|july|august|september|october|november|december)"
_MONTH_ANY = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_WEEKDAY = r"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)"
_SMALL_WORDS = r"(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|sixty|ninety)"

_ENTITY_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("MONEY", re.compile(
        rf"(?<![A-Za-z])(?:₹|Rs\.?|INR|USD|US\$|\$|€|EUR|£|GBP)\s*~?{_NUM}(?:\s?(?:k|hazar|hazaar|lakhs?|lacs?|crores?|cr|million|mn|thousand)\b)?"
        rf"|(?<![\w.])~?{_NUM}\s?(?:hazar|hazaar|lakhs?|lacs?|crores?)\b"
        rf"|(?<![\w.])~?{_NUM}\s?k(?:\s?(?:rupees|rs|inr|usd|dollars|euros|pounds|bucks))?\b"
        rf"|(?<![\w.])~?{_NUM}\s?(?:thousand|million)?\s?(?:rupees|rs|inr|usd|dollars|euros|pounds|bucks)\b",
        re.IGNORECASE)),
    ("DATE", re.compile(
        rf"\b(?:{_NUM}|{_SMALL_WORDS})(?:\s?-\s?|\s)(?:business\s|working\s)?(?:days?|weeks?|wks?|months?|mos?|mths?|years?|yrs?|sprints?)\b"
        rf"|\b{_MONTH_ANY}\.?\s+\d{{1,2}}(?:st|nd|rd|th)?(?:,?\s+\d{{4}})?\b"
        rf"|\b{_MONTH_ANY}\.?,?\s+\d{{4}}\b"
        rf"|\b\d{{1,2}}(?:st|nd|rd|th)?\s+(?:of\s+)?{_MONTH_ANY}\b(?:,?\s+\d{{4}})?"
        rf"|\b{_MONTH_FULL}\b"
        r"|\b\d{4}-\d{2}-\d{2}\b"
        r"|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b"
        r"|\bQ[1-4](?:\s?\d{4})?\b"
        r"|\b(?:today|tomorrow|tonight|yesterday|weekend)\b"
        rf"|\b(?:next|this|last)\s+(?:week|month|quarter|year|{_WEEKDAY})\b"
        r"|\bend of (?:the\s)?(?:day|week|month|quarter|year)\b"
        rf"|\b{_WEEKDAY}\b",
        re.IGNORECASE)),
    ("TIME", re.compile(
        rf"\b(?:{_NUM}|{_SMALL_WORDS})\s?(?:hours?|hrs?)\b"
        r"|\b\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)(?!\w)"
        r"|\b(?:[01]?\d|2[0-3]):[0-5]\d\b"
        r"|\b(?:noon|midnight)\b",
        re.IGNORECASE)),
    ("CARDINAL", re.compile(
        rf"(?<![\w.]){_NUM}(?![\w.]*\w)"
        r"|\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred|hundreds|thousand|thousands)\b",
        re.IGNORECASE)),
]
_LABEL_PRIORITY = {"MONEY": 0, "DATE": 1, "TIME": 2, "CARDINAL": 3}


# --------------------------------------------------------------------------------------
# Sentence segmentation
# --------------------------------------------------------------------------------------
_REGEX_SENT_BOUNDARY = re.compile(r"(?<=[.!?])[\"')\]]*\s+(?=[\"'(\[]*[A-Z0-9])")


def _regex_sentence_spans(text: str) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    pos = 0
    for m in _REGEX_SENT_BOUNDARY.finditer(text):
        spans.append((pos, m.start()))
        pos = m.end()
    spans.append((pos, len(text)))
    return spans


def _split_on_lines(text: str, spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Client briefs are often bullet lists without full stops: also break on newlines."""
    pieces: list[tuple[int, int]] = []
    for s, e in spans:
        pos = s
        for m in re.finditer(r"\n+", text[s:e]):
            pieces.append((pos, s + m.start()))
            pos = s + m.end()
        pieces.append((pos, e))
    out: list[tuple[int, int]] = []
    for s, e in pieces:
        while s < e and text[s].isspace():
            s += 1
        while e > s and text[e - 1].isspace():
            e -= 1
        if e > s:
            out.append((s, e))
    return out


# --------------------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------------------
def preprocess(text: str, *, use_spacy: bool = True) -> PreprocessedText:
    """Run the deterministic pass. ``text`` is never modified; all offsets index into it."""
    nlp = get_nlp() if use_spacy else None
    doc = nlp(text) if nlp is not None and text.strip() else None

    base_spans = [(s.start_char, s.end_char) for s in doc.sents] if doc is not None else _regex_sentence_spans(text)
    span_pairs = _split_on_lines(text, base_spans)
    sentences = [SentenceSpan(index=i, start_char=s, end_char=e, text=text[s:e]) for i, (s, e) in enumerate(span_pairs)]
    starts = [s.start_char for s in sentences]

    def sentence_of(pos: int) -> int:
        i = bisect.bisect_right(starts, pos) - 1
        return max(i, 0)

    vague = _flag_vague(text, doc, sentence_of)
    entities = _extract_entities(text, doc, sentence_of)
    return PreprocessedText(
        text=text,
        sentences=sentences,
        vague_flags=vague,
        entities=entities,
        used_spacy=doc is not None,
    )


def _flag_vague(text: str, doc, sentence_of) -> list[VagueFlag]:
    flags: list[VagueFlag] = []
    covered: list[tuple[int, int]] = []

    def overlaps(s: int, e: int) -> bool:
        return any(s < ce and e > cs for cs, ce in covered)

    for canonical, pattern, kind, reason in _VAGUE_REGEXES:
        for m in pattern.finditer(text):
            if overlaps(m.start(), m.end()):
                continue
            covered.append((m.start(), m.end()))
            flags.append(VagueFlag(
                term=canonical, matched_text=m.group(0), start_char=m.start(), end_char=m.end(),
                sentence_index=sentence_of(m.start()), kind=kind, reason=reason, via="lexicon",
            ))

    if doc is not None:  # POS / lemma pass
        for tok in doc:
            s, e = tok.idx, tok.idx + len(tok.text)
            if overlaps(s, e) or tok.pos_ not in {"ADJ", "ADV"}:
                continue
            hit = _LEMMA_LOOKUP.get(tok.lemma_.lower())
            if hit is not None:
                canonical, kind, reason = hit
                flags.append(VagueFlag(
                    term=canonical, matched_text=tok.text, start_char=s, end_char=e,
                    sentence_index=sentence_of(s), kind=kind, reason=reason, via="pos",
                ))
                covered.append((s, e))
            elif tok.tag_ in _COMPARATIVE_TAGS and tok.lower_ not in {"more", "most", "less", "least", "earlier", "later", "longer", "further"}:
                flags.append(VagueFlag(
                    term=tok.lower_, matched_text=tok.text, start_char=s, end_char=e,
                    sentence_index=sentence_of(s), kind="comparative",
                    reason="Comparative / superlative with no baseline to compare against.", via="pos",
                ))
                covered.append((s, e))

    flags.sort(key=lambda f: (f.start_char, f.end_char))
    return flags


def _extract_entities(text: str, doc, sentence_of) -> list[EntitySpan]:
    candidates: list[tuple[str, int, int, str]] = []  # label, start, end, source
    if doc is not None:
        for ent in doc.ents:
            if ent.label_ in ENTITY_LABELS:
                candidates.append((ent.label_, ent.start_char, ent.end_char, "spacy"))
    for label, pattern in _ENTITY_PATTERNS:
        for m in pattern.finditer(text):
            candidates.append((label, m.start(), m.end(), "regex"))

    # Greedy non-overlapping selection: exact regex TIME beats noisy spaCy TIME spans; otherwise longest span wins.
    candidates.sort(key=lambda c: (1 if (c[0] == "TIME" and c[3] == "spacy") else 0, -(c[2] - c[1]), _LABEL_PRIORITY[c[0]], c[3] != "spacy", c[1]))
    chosen: list[tuple[str, int, int, str]] = []
    for cand in candidates:
        if not any(cand[1] < c[2] and cand[2] > c[1] for c in chosen):
            chosen.append(cand)
    chosen.sort(key=lambda c: c[1])
    return [
        EntitySpan(label=l, text=text[s:e], start_char=s, end_char=e, sentence_index=sentence_of(s), source=src)
        for l, s, e, src in chosen
    ]


def summarize_hints(pre: PreprocessedText, *, max_items: int = 25) -> dict[str, list[str]]:
    """Compact view of the deterministic findings, used to prime the LLM prompt."""
    vague = [f"{v.matched_text!r} ({v.kind})" for v in pre.vague_flags[:max_items]]
    ents: dict[str, list[str]] = {}
    for e in pre.entities:
        ents.setdefault(e.label, []).append(e.text)
    return {"vague": vague, **{k: v[:max_items] for k, v in ents.items()}}


def first_sentence_index(pre: PreprocessedText, pos: int) -> Optional[int]:
    for s in pre.sentences:
        if s.start_char <= pos < s.end_char:
            return s.index
    return None
