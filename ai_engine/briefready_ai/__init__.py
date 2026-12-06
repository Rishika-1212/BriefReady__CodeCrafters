"""BriefReady v2 - AI & NLP Requirement Intelligence Engine.

Deterministic-first hybrid pipeline: spaCy + rapidfuzz + rules for the facts, Gemini structured
output for the semantics, and the Assumption Firewall to audit the LLM against the source text.

Typical use from the FastAPI backend::

    from briefready_ai import analyze_request, update_with_reply, detect_scope_change, embed_text

    brief = analyze_request(client_text)
    brief = update_with_reply(brief, client_reply)
    result = detect_scope_change(brief, chat_messages, new_message_start=len(old_messages))
    vector = embed_text(build_ticket_embedding_text(brief))
"""

from .firewall import FUZZY_THRESHOLD, QuoteVerification, verify_quote
from .gemini_client import GeminiClient, GeminiError, GeminiSettings, build_ticket_embedding_text, embed_text
from .pipeline import analyze_request, detect_scope_change, draft_proposal, update_with_reply
from .preprocessor import preprocess, warm_up
from .readiness import compute_readiness
from .schemas import (
    AuditFlag,
    BriefOutput,
    ChatMessage,
    ProposalDraftOutput,
    ReadinessBreakdown,
    RequirementItem,
    ScopeDetectionResult,
    ScopeFlag,
)

__all__ = [
    "analyze_request",
    "update_with_reply",
    "detect_scope_change",
    "draft_proposal",
    "embed_text",
    "build_ticket_embedding_text",
    "verify_quote",
    "QuoteVerification",
    "FUZZY_THRESHOLD",
    "preprocess",
    "warm_up",
    "compute_readiness",
    "GeminiClient",
    "GeminiSettings",
    "GeminiError",
    "BriefOutput",
    "ProposalDraftOutput",
    "RequirementItem",
    "ScopeFlag",
    "ScopeDetectionResult",
    "ReadinessBreakdown",
    "ChatMessage",
    "AuditFlag",
]
