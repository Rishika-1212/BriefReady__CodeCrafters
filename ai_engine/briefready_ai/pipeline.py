"""Orchestrator: the functions the FastAPI backend calls.

    analyze_request(text)                      -> BriefOutput
    update_with_reply(brief, reply_text)       -> BriefOutput        (client answered; re-analyse)
    detect_scope_change(brief, chat_messages)  -> ScopeDetectionResult
    embed_text(text)                           -> list[float]
    build_ticket_embedding_text(brief)         -> str

Flow of ``analyze_request``::

    raw text --preprocess (spaCy + regex)--> sentences / vague flags / entities
             --Gemini classify archetype--> (falls back to keyword guess)
             --Gemini structured extraction (hinted by the pre-pass)-->
             --Assumption Firewall (verify quotes, cross-check entities, merge archetype gaps)-->
             --rank questions--> --readiness score--> BriefOutput

If Gemini is unreachable the pipeline still returns a useful, honest brief (``degraded=True``):
deterministic vague-wording items plus every archetype checklist gap.
"""

from __future__ import annotations

import logging
import os
from typing import Optional, Sequence, Union

from . import _textmatch as tm
from .archetypes import checklist_by_key, get_checklist, guess_archetype
from .firewall import FUZZY_THRESHOLD, FirewallResult, run_firewall
from .gemini_client import (
    GeminiClient,
    GeminiError,
    build_ticket_embedding_text,
    embed_text,
    get_default_client,
)
from .preprocessor import preprocess
from .readiness import compute_readiness
from .schemas import (
    AuditFlag,
    AuditFlagType,
    BriefChanges,
    BriefOutput,
    ChatMessage,
    ClarificationQuestion,
    GeminiExtraction,
    GeminiRequirement,
    Importance,
    ItemOrigin,
    PreprocessedText,
    ProjectArchetype,
    ProposalDraftOutput,
    RequirementCategory,
    RequirementItem,
    RequirementStatus,
    ScopeDetectionResult,
    SourceSegment,
)
from .scope_detector import detect_scope_changes

logger = logging.getLogger(__name__)

__all__ = [
    "analyze_request",
    "update_with_reply",
    "detect_scope_change",
    "draft_proposal",
    "embed_text",
    "build_ticket_embedding_text",
    "SEGMENT_SEPARATOR",
    "MAX_SOURCE_CHARS",
]

SEGMENT_SEPARATOR = "\n\n"
MAX_SOURCE_CHARS = 20_000
MAX_QUESTIONS = 12
MAX_SKILLS = 10
QUESTION_DUPLICATE_SIMILARITY = 82
ID_REUSE_SIMILARITY = 90

_IMPORTANCE_RANK = {Importance.CRITICAL: 0, Importance.STANDARD: 1, Importance.MINOR: 2}
_DEFAULT_IMPACT = {Importance.CRITICAL: (2, 2, 2), Importance.STANDARD: (1, 1, 1), Importance.MINOR: (0, 0, 1)}
_KIND_TO_CATEGORY = {
    "urgency": RequirementCategory.TIMELINE,
    "timeline": RequirementCategory.TIMELINE,
    "budget": RequirementCategory.BUDGET,
    "performance": RequirementCategory.FUNCTIONAL_TECHNICAL,
    "scale": RequirementCategory.FUNCTIONAL_TECHNICAL,
    "usability": RequirementCategory.FUNCTIONAL_TECHNICAL,
}


def _threshold() -> float:
    try:
        return float(os.getenv("BRIEFREADY_FUZZY_THRESHOLD", FUZZY_THRESHOLD))
    except ValueError:
        return FUZZY_THRESHOLD


# --------------------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------------------
def analyze_request(text: str, *, gemini: Optional[GeminiClient] = None) -> BriefOutput:
    """Turn a raw client request into an audited brief."""
    _validate_text(text)
    segments = [SourceSegment(index=0, kind="request", start_char=0, end_char=len(text))]
    return _analyze(text, segments, gemini or get_default_client(), previous=None)


def update_with_reply(
    brief: Union[BriefOutput, dict],
    reply_text: str,
    *,
    gemini: Optional[GeminiClient] = None,
) -> BriefOutput:
    """Append the client's reply to the source text and re-analyse the whole conversation.

    The source text is append-only, so every offset in the previous brief stays valid. The returned
    brief carries ``changes`` (resolved / new / regressed item ids and the score delta).
    """
    prev = brief if isinstance(brief, BriefOutput) else BriefOutput.model_validate(brief)
    if not reply_text or not reply_text.strip():
        return prev
    new_text = prev.source_text + SEGMENT_SEPARATOR + reply_text
    _validate_text(new_text)

    segments = list(prev.source_segments) or [
        SourceSegment(index=0, kind="request", start_char=0, end_char=len(prev.source_text))
    ]
    segments.append(SourceSegment(
        index=len(segments), kind="reply",
        start_char=len(prev.source_text) + len(SEGMENT_SEPARATOR), end_char=len(new_text),
    ))
    return _analyze(new_text, segments, gemini or get_default_client(), previous=prev)


def detect_scope_change(
    brief: Union[BriefOutput, dict],
    messages: Sequence[Union[ChatMessage, dict]],
    *,
    gemini: Optional[GeminiClient] = None,
    new_message_start: int = 0,
) -> ScopeDetectionResult:
    """Check chat messages (from ``new_message_start`` on) against the agreed brief and open items."""
    b = brief if isinstance(brief, BriefOutput) else BriefOutput.model_validate(brief)
    msgs = [m if isinstance(m, ChatMessage) else ChatMessage.model_validate(m) for m in messages]
    return detect_scope_changes(
        b.confirmed, [*b.unclear, *b.missing], msgs,
        gemini=gemini or get_default_client(), new_message_start=new_message_start, threshold=_threshold(),
    )


def draft_proposal(
    brief: Union[BriefOutput, dict],
    *,
    title: str = "",
    budget_min: Optional[float] = None,
    budget_max: Optional[float] = None,
    freelancer_headline: str = "",
    freelancer_skills: Sequence[str] = (),
    gemini: Optional[GeminiClient] = None,
) -> ProposalDraftOutput:
    """Draft a scope-protected proposal quoting ONLY confirmed items and listing TBC items as assumptions."""
    confirmed_lines: list[str] = []
    tbc_lines: list[str] = []
    summary = ""

    if isinstance(brief, BriefOutput):
        title = title or brief.title
        summary = brief.summary
        confirmed_lines = [f"{i.label}: {i.description}".strip(": ") for i in brief.confirmed]
        tbc_lines = [f"{i.label}: {i.reason or i.description}".strip(": ") for i in [*brief.unclear, *brief.missing]]
    else:
        title = title or str(brief.get("title") or "Project")
        summary = str(brief.get("summary") or "")
        if "confirmed" in brief or "unclear" in brief or "missing" in brief:
            for i in brief.get("confirmed", []):
                confirmed_lines.append(str(i.get("label") or i.get("text") or i.get("title") or "").strip())
            for i in [*brief.get("unclear", []), *brief.get("missing", [])]:
                tbc_lines.append(str(i.get("label") or i.get("text") or i.get("title") or "").strip())
        for i in brief.get("items", []):
            st = str(i.get("status") or "tbc").lower()
            txt = str(i.get("text") or i.get("title") or i.get("label") or "").strip()
            if not txt:
                continue
            if st in ("confirmed", "change_request"):
                confirmed_lines.append(txt)
            else:
                tbc_lines.append(txt)

    confirmed_lines = [x for x in confirmed_lines if x]
    tbc_lines = [x for x in tbc_lines if x]
    total = len(confirmed_lines) + len(tbc_lines)
    tbc_factor = round(len(tbc_lines) / total, 3) if total > 0 else 0.0

    lo = float(budget_min) if budget_min and budget_min > 0 else 15000.0
    hi = float(budget_max) if budget_max and budget_max >= lo else max(lo, 30000.0)
    # Quote proportionally to confirmed scope within the client's budget band
    confirmed_share = (len(confirmed_lines) / total) if total > 0 else 0.7
    base_price = max(1000.0, round((lo + (hi - lo) * max(0.25, confirmed_share)) / 500.0) * 500.0)
    base_days = max(7, min(180, 7 + len(confirmed_lines) * 4))

    g = gemini or get_default_client()
    try:
        draft = g.draft_proposal(
            title=title or "Project",
            summary=summary,
            confirmed_lines=confirmed_lines,
            tbc_lines=tbc_lines,
            budget_min=budget_min,
            budget_max=budget_max,
            freelancer_headline=freelancer_headline,
            freelancer_skills=freelancer_skills,
        )
        price = max(1.0, float(draft.suggested_price or base_price))
        days = max(1, min(730, int(draft.suggested_timeline_days or base_days)))
        return ProposalDraftOutput(
            suggested_price=price,
            suggested_timeline_days=days,
            proposal_note=draft.proposal_note.strip(),
            confirmed_scope_summary=[s for s in draft.confirmed_scope_summary if s.strip()] or confirmed_lines,
            assumptions=[a for a in draft.assumptions if a.strip()] or [f"Excluded until confirmed: {t}" for t in tbc_lines],
            tbc_items=tbc_lines,
            tbc_factor=tbc_factor,
            degraded=False,
        )
    except GeminiError as exc:
        logger.warning("Proposal copilot degraded to deterministic draft: %s", exc)
        assumptions = [f"TBC (excluded from base quote until confirmed): {t}" for t in tbc_lines]
        conf_bullets = "\n".join(f"- {c}" for c in confirmed_lines) or "- Confirmed core deliverables in the brief"
        assump_bullets = "\n".join(f"- {a}" for a in assumptions) or "- None; all items are confirmed."
        note = (
            f"Quote covers the {len(confirmed_lines)} confirmed requirement(s) for {title}:\n"
            f"{conf_bullets}\n\n"
            f"Assumptions & TBC items (priced/scoped separately once confirmed):\n"
            f"{assump_bullets}"
        )
        return ProposalDraftOutput(
            suggested_price=base_price,
            suggested_timeline_days=base_days,
            proposal_note=note,
            confirmed_scope_summary=confirmed_lines,
            assumptions=assumptions,
            tbc_items=tbc_lines,
            tbc_factor=tbc_factor,
            degraded=True,
        )


# --------------------------------------------------------------------------------------
# Core
# --------------------------------------------------------------------------------------
def _validate_text(text: str) -> None:
    if not text or not text.strip():
        raise ValueError("The client request text is empty.")
    if len(text) > MAX_SOURCE_CHARS:
        raise ValueError(f"Source text is {len(text)} characters; the limit is {MAX_SOURCE_CHARS}.")


def _analyze(
    text: str,
    segments: list[SourceSegment],
    gemini: GeminiClient,
    previous: Optional[BriefOutput],
) -> BriefOutput:
    pre = preprocess(text)
    warnings: list[str] = []
    flags: list[AuditFlag] = []

    archetype, confidence = guess_archetype(text)
    archetype_source = "deterministic"
    if previous is not None and previous.archetype_source == "gemini":
        archetype = previous.archetype
        archetype_source = "gemini"
    extraction: Optional[GeminiExtraction] = None

    try:
        # Skip the extra Gemini classification call when we already have a confident
        # deterministic match or a previous Gemini-classified archetype.
        if archetype_source != "gemini" and confidence < 0.5:
            cls = gemini.classify_archetype(text)
            archetype, archetype_source = cls.archetype, "gemini"
        extraction = gemini.extract_requirements(text, archetype, get_checklist(archetype), pre, previous)
    except GeminiError as exc:
        logger.warning("Gemini unavailable, degrading to deterministic output: %s", exc)
        warnings.append(f"AI extraction unavailable ({exc}). Showing deterministic results only.")
        flags.append(AuditFlag(type=AuditFlagType.LLM_UNAVAILABLE, message=str(exc)))

    degraded = extraction is None
    if extraction is not None:
        wire_items = list(extraction.requirements)
    else:
        wire_items = _deterministic_items(pre)
        if previous is not None:
            preserved = [
                GeminiRequirement(
                    label=item.label,
                    description=item.description,
                    category=item.category,
                    status=RequirementStatus.CONFIRMED,
                    evidence_quote=item.evidence_quote or "",
                    checklist_key=item.checklist_key or "",
                    reason="",
                )
                for item in previous.confirmed
            ]
            wire_items = [*preserved, *wire_items]

    fw = run_firewall(text, wire_items, archetype, pre, threshold=_threshold())
    flags = [*flags, *fw.audit_flags]

    if previous is not None:
        _stabilize_ids(fw, previous)

    questions = _build_questions(extraction, fw, archetype)
    all_items = [*fw.confirmed, *fw.unclear, *fw.missing]
    readiness = compute_readiness(all_items)

    title = (extraction.title.strip() if extraction and extraction.title.strip() else _fallback_title(text))
    brief = BriefOutput(
        source_text=text, source_segments=segments, title=title,
        summary=(extraction.summary.strip() if extraction else ""),
        archetype=archetype, archetype_source=archetype_source,
        skills=_clean_skills(extraction.skills if extraction else []),
        confirmed=fw.confirmed, unclear=fw.unclear, missing=fw.missing,
        clarification_questions=questions, audit_flags=flags, readiness=readiness,
        vague_flags=pre.vague_flags, entities=pre.entities,
        degraded=degraded, warnings=warnings,
    )
    if previous is not None:
        brief.changes = _diff(previous, brief)
    return brief


# --------------------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------------------
def _fallback_title(text: str) -> str:
    first = text.strip().splitlines()[0] if text.strip() else "Untitled project"
    words = first.split()[:8]
    return " ".join(words).rstrip(".,;:") or "Untitled project"


def _clean_skills(skills: Sequence[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for s in skills:
        s = " ".join((s or "").split())
        if not s or len(s) > 40 or s.lower() in seen:
            continue
        seen.add(s.lower())
        out.append(s)
    return out[:MAX_SKILLS]


def _deterministic_items(pre: PreprocessedText, limit: int = 10) -> list[GeminiRequirement]:
    """Degraded-mode fallback: one 'unclear' item per sentence that contains vague wording."""
    items: list[GeminiRequirement] = []
    by_sentence: dict[int, list] = {}
    for v in pre.vague_flags:
        by_sentence.setdefault(v.sentence_index, []).append(v)
    for idx, vs in sorted(by_sentence.items()):
        sentence = pre.sentences[idx].text
        first = vs[0]
        terms = ", ".join(sorted({v.matched_text.lower() for v in vs}))
        items.append(GeminiRequirement(
            label=f"Vague wording: {first.term}",
            description=f"The request uses vague wording ({terms}) that needs a concrete definition.",
            category=_KIND_TO_CATEGORY.get(first.kind, RequirementCategory.CORE_SCOPE),
            status=RequirementStatus.UNCLEAR,
            evidence_quote=sentence, checklist_key="", reason=first.reason,
        ))
        if len(items) >= limit:
            break
    return items


def _stabilize_ids(fw: FirewallResult, previous: BriefOutput) -> None:
    """Re-use a previous item id when the same requirement comes back under a slightly different label."""
    prev_items = previous.all_items()
    prev_ids = {i.id for i in prev_items}
    used = {i.id for i in [*fw.confirmed, *fw.unclear, *fw.missing] if i.id in prev_ids}
    for item in [*fw.confirmed, *fw.unclear, *fw.missing]:
        if item.id in prev_ids:
            continue
        for old in prev_items:
            if old.id in used:
                continue
            if tm.token_set_ratio(item.label, old.label) >= ID_REUSE_SIMILARITY:
                item.id = old.id
                used.add(old.id)
                break


def _diff(previous: BriefOutput, current: BriefOutput) -> BriefChanges:
    prev_by_id = {i.id: i for i in previous.all_items()}
    cur_by_id = {i.id: i for i in current.all_items()}
    resolved = [
        i.id for i in current.confirmed
        if i.id in prev_by_id and prev_by_id[i.id].status != RequirementStatus.CONFIRMED
    ]
    new = [i.id for i in current.all_items() if i.id not in prev_by_id and i.origin == ItemOrigin.GEMINI]
    regressed = [
        i.id for i in previous.confirmed
        if i.id not in cur_by_id or cur_by_id[i.id].status != RequirementStatus.CONFIRMED
    ]
    return BriefChanges(
        resolved_item_ids=resolved, new_item_ids=new, regressed_item_ids=regressed,
        score_before=previous.readiness.total_score, score_after=current.readiness.total_score,
    )


def _clamp_impact(v: int) -> int:
    try:
        return max(0, min(3, int(v)))
    except (TypeError, ValueError):
        return 0


def _build_questions(
    extraction: Optional[GeminiExtraction],
    fw: FirewallResult,
    archetype: ProjectArchetype,
) -> list[ClarificationQuestion]:
    """Merge Gemini's questions with deterministic ones, de-duplicate, then rank by cost + timeline + scope impact."""
    all_items = [*fw.confirmed, *fw.unclear, *fw.missing]
    by_id = {i.id: i for i in all_items}
    checklist = checklist_by_key(archetype)

    # (question, related_id, cost, timeline, scope, origin, dedupe_by_item)
    candidates: list[tuple[str, Optional[str], int, int, int, ItemOrigin, bool]] = []

    if extraction is not None:
        for q in extraction.clarification_questions:
            text = " ".join((q.question or "").split())
            if not text:
                continue
            related = None
            if (q.related_label or "").strip():
                best = max(all_items, key=lambda i: tm.token_set_ratio(q.related_label, i.label), default=None)
                if best is not None and tm.token_set_ratio(q.related_label, best.label) >= 80:
                    related = best.id
            candidates.append((text, related, _clamp_impact(q.impact_cost), _clamp_impact(q.impact_timeline),
                               _clamp_impact(q.impact_scope), ItemOrigin.GEMINI, False))

    for item in fw.missing:
        ci = checklist.get(item.checklist_key or "")
        if item.origin == ItemOrigin.ARCHETYPE and ci is not None:
            candidates.append((ci.question, item.id, ci.impact_cost, ci.impact_timeline, ci.impact_scope, ItemOrigin.ARCHETYPE, True))

    blocked_ids = {i.id for i in fw.unclear if i.assumption_blocked} | {i.id for i in fw.missing if i.assumption_blocked}
    for item in [*fw.unclear, *fw.missing]:
        if item.assumption_blocked:
            text = f"You didn't state this explicitly - should the project include: {item.label}? ({item.description})"
        elif item.status == RequirementStatus.UNCLEAR:
            text = f"Could you clarify \"{item.label}\"? {item.reason or ''}".strip()
        else:
            continue
        c, t, s = _DEFAULT_IMPACT[item.importance]
        candidates.append((text, item.id, c, t, s, ItemOrigin.ARCHETYPE, True))

    accepted: list[tuple[str, Optional[str], int, int, int, ItemOrigin]] = []
    covered_items: set[str] = set()
    for text, related, c, t, s, origin, one_per_item in candidates:
        if one_per_item and related in covered_items:
            continue
        if any(tm.token_set_ratio(text, a[0]) >= QUESTION_DUPLICATE_SIMILARITY for a in accepted):
            continue
        accepted.append((text, related, c, t, s, origin))
        if related:
            covered_items.add(related)

    def sort_key(a):
        text, related, c, t, s, origin = a
        imp = by_id[related].importance if related in by_id else Importance.STANDARD
        return (-(c + t + s), _IMPORTANCE_RANK[imp], 0 if origin == ItemOrigin.GEMINI else 1, text)

    accepted.sort(key=sort_key)

    # A blocked AI assumption must always reach the client as a question: it is exactly the thing the
    # Assumption Firewall exists to surface. Pin those, then fill the remaining slots by impact.
    pinned = [a for a in accepted if a[1] in blocked_ids]
    rest = [a for a in accepted if a[1] not in blocked_ids]
    chosen = [*pinned, *rest[: max(0, MAX_QUESTIONS - len(pinned))]]
    chosen.sort(key=sort_key)
    return [
        ClarificationQuestion(
            rank=n, question=text, related_item_id=related, impact_cost=c, impact_timeline=t,
            impact_scope=s, impact_score=c + t + s, origin=origin,
        )
        for n, (text, related, c, t, s, origin) in enumerate(chosen, start=1)
    ]
