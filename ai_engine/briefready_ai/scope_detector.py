"""In-chat scope-change detector with evidence verification.

Given the agreed brief (confirmed items), the still-open "To be confirmed" items and recent chat
messages, Gemini proposes findings of four kinds:

* ``new_scope`` / ``modifies_agreed_scope`` / ``removes_agreed_scope``  -> :class:`ScopeFlag`
* ``resolves_tbc``  -> :class:`TBCResolution` (an answer to an open item, *not* a scope change)

Every finding must carry a verbatim ``trigger_quote``. It goes through the **same**
``firewall.verify_quote`` used for requirement evidence; if the quote cannot be located in
the chat log (or straddles two messages, or sits in an already-processed message) the finding
is discarded and an ``scope_flag_discarded`` audit flag is recorded. Findings that point at an
item id that does not exist are discarded too - the model cannot "modify" scope that was never
agreed.
"""

from __future__ import annotations

import logging
from typing import Optional, Sequence

from .firewall import FUZZY_THRESHOLD, verify_quote
from .gemini_client import GeminiClient, GeminiError
from .schemas import (
    AuditFlag,
    AuditFlagType,
    BlockReason,
    ChatMessage,
    GeminiScopeFinding,
    RequirementItem,
    ScopeChangeType,
    ScopeDetectionResult,
    ScopeFindingKind,
    ScopeFlag,
    SourceSpan,
    TBCResolution,
)

logger = logging.getLogger(__name__)

MIN_CONFIDENCE = 0.5
_KIND_TO_CHANGE = {
    ScopeFindingKind.NEW_SCOPE: ScopeChangeType.ADDITION,
    ScopeFindingKind.MODIFIES_AGREED_SCOPE: ScopeChangeType.MODIFICATION,
    ScopeFindingKind.REMOVES_AGREED_SCOPE: ScopeChangeType.REMOVAL,
}


def build_chat_log(messages: Sequence[ChatMessage]) -> tuple[str, list[tuple[int, int]]]:
    """Join message texts with ``\\n`` and return ``(log_text, [(start, end) per message])``."""
    parts: list[str] = []
    spans: list[tuple[int, int]] = []
    pos = 0
    for m in messages:
        spans.append((pos, pos + len(m.text)))
        parts.append(m.text)
        pos += len(m.text) + 1  # the joining newline
    return "\n".join(parts), spans


def _message_index(spans: list[tuple[int, int]], span: SourceSpan) -> Optional[int]:
    """Index of the single message that fully contains ``span``; ``None`` if it straddles two."""
    for idx, (s, e) in enumerate(spans):
        if s <= span.start_char and span.end_char <= e:
            return idx
    return None


def _clamp(x: float) -> float:
    try:
        return max(0.0, min(1.0, float(x)))
    except (TypeError, ValueError):
        return 0.0


def _discard(finding: GeminiScopeFinding, reason: BlockReason, detail: str, best_score: float = 0.0) -> AuditFlag:
    return AuditFlag(
        type=AuditFlagType.SCOPE_FLAG_DISCARDED,
        message=f"Discarded {finding.kind.value} finding ({detail}).",
        item_id=finding.target_item_id or None,
        claimed_quote=finding.trigger_quote or None,
        reason=reason,
        best_score=round(best_score, 2) if best_score else None,
    )


def detect_scope_changes(
    confirmed: Sequence[RequirementItem],
    open_items: Sequence[RequirementItem],
    messages: Sequence[ChatMessage],
    *,
    gemini: Optional[GeminiClient] = None,
    new_message_start: int = 0,
    threshold: float = FUZZY_THRESHOLD,
    min_confidence: float = MIN_CONFIDENCE,
) -> ScopeDetectionResult:
    """Analyse ``messages[new_message_start:]``; earlier messages are context and never flagged."""
    chat_text, spans = build_chat_log(messages)
    result = ScopeDetectionResult(chat_log_text=chat_text)

    new_messages = messages[new_message_start:]
    if not any(m.text.strip() for m in new_messages):
        return result

    gemini = gemini or GeminiClient()
    try:
        analysis = gemini.analyze_scope(confirmed, open_items, messages, new_message_start)
    except GeminiError as exc:
        logger.warning("Scope detection degraded: %s", exc)
        result.degraded = True
        result.warnings.append(f"Scope detection unavailable: {exc}")
        result.audit_flags.append(AuditFlag(type=AuditFlagType.LLM_UNAVAILABLE, message=str(exc)))
        return result

    confirmed_ids = {i.id for i in confirmed}
    open_ids = {i.id for i in open_items}
    flags: list[ScopeFlag] = []
    resolutions: dict[str, TBCResolution] = {}

    for f in analysis.findings:
        confidence = _clamp(f.confidence)
        v = verify_quote(chat_text, f.trigger_quote, threshold=threshold)
        if not v.ok:
            result.audit_flags.append(_discard(f, v.reason or BlockReason.QUOTE_NOT_FOUND, "trigger quote not found in chat", v.best_score))
            continue
        msg_idx = _message_index(spans, v.span)
        if msg_idx is None:
            result.audit_flags.append(_discard(f, BlockReason.CROSSES_MESSAGE_BOUNDARY, "quote straddles two messages"))
            continue
        if msg_idx < new_message_start:
            result.audit_flags.append(_discard(f, BlockReason.STALE_MESSAGE, "trigger is in an already-processed message"))
            continue
        if confidence < min_confidence:
            result.audit_flags.append(_discard(f, BlockReason.LOW_CONFIDENCE, f"confidence {confidence:.2f} < {min_confidence}"))
            continue

        sender = messages[msg_idx].sender
        target = (f.target_item_id or "").strip() or None

        if f.kind == ScopeFindingKind.RESOLVES_TBC:
            if target not in open_ids:
                result.audit_flags.append(_discard(f, BlockReason.UNKNOWN_TARGET, "resolves an open item that does not exist"))
                continue
            prior = resolutions.get(target)
            if prior is None or confidence > prior.confidence:
                resolutions[target] = TBCResolution(
                    item_id=target, answer_summary=f.summary.strip(), quote=v.span.matched_text, quote_span=v.span,
                    message_index=msg_idx, sender=sender, confidence=confidence,
                )
            continue

        if f.kind in (ScopeFindingKind.MODIFIES_AGREED_SCOPE, ScopeFindingKind.REMOVES_AGREED_SCOPE):
            if target not in confirmed_ids:
                result.audit_flags.append(_discard(f, BlockReason.UNKNOWN_TARGET, "target is not an agreed requirement"))
                continue
        else:  # NEW_SCOPE never has a target
            target = None

        flags.append(ScopeFlag(
            change_type=_KIND_TO_CHANGE[f.kind], summary=f.summary.strip(), trigger_quote=v.span.matched_text,
            trigger_span=v.span, message_index=msg_idx, sender=sender, related_item_id=target,
            confidence=confidence, reasoning=(f.reasoning or "").strip(),
        ))

    # De-duplicate overlapping triggers in the same message, keeping the most confident.
    flags.sort(key=lambda s: -s.confidence)
    kept: list[ScopeFlag] = []
    for s in flags:
        if not any(
            k.message_index == s.message_index
            and k.trigger_span.start_char < s.trigger_span.end_char
            and k.trigger_span.end_char > s.trigger_span.start_char
            for k in kept
        ):
            kept.append(s)
    kept.sort(key=lambda s: s.trigger_span.start_char)

    result.scope_flags = kept
    result.resolutions = sorted(resolutions.values(), key=lambda r: r.quote_span.start_char)
    return result
