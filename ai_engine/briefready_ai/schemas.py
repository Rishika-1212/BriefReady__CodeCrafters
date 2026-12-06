"""Pydantic v2 data contracts for the BriefReady requirement-intelligence engine.

Three families of models live here:

* **Wire models** (``Gemini*``): the exact JSON shapes Gemini is forced to return via
  ``response_schema``. They are deliberately flat: every field is required, there are no
  defaults, no ``Optional`` and no numeric constraints, because the Gemini structured-output
  schema dialect is a subset of JSON Schema. "Not applicable" is the empty string.
* **Preprocessing models**: deterministic spaCy / regex output (sentences, vague flags,
  entities), all expressed in exact character offsets into the original text.
* **Domain models**: what the rest of BriefReady consumes (``BriefOutput``,
  ``RequirementItem``, ``ScopeFlag``, ``ReadinessBreakdown`` ...). Nothing in here is
  produced by the LLM without first passing through ``firewall.py``.

All offsets are Python ``str`` indices (Unicode code points). ``SourceSpan`` additionally
carries UTF-16 offsets because JavaScript string indices are UTF-16 code units, which differ
as soon as the text contains an emoji.
"""

from enum import Enum
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, computed_field

SCHEMA_VERSION = "1.0"


# --------------------------------------------------------------------------------------
# Enums
# --------------------------------------------------------------------------------------
class ProjectArchetype(str, Enum):
    ECOMMERCE = "ecommerce"
    WEB_APP = "web_app"
    MOBILE_APP = "mobile_app"
    UI_UX_DESIGN = "ui_ux_design"
    INFORMATIONAL_WEBSITE = "informational_website"
    OTHER = "other"


class RequirementStatus(str, Enum):
    CONFIRMED = "confirmed"
    UNCLEAR = "unclear"
    MISSING = "missing"


class RequirementCategory(str, Enum):
    """The five readiness buckets (see ``readiness.py`` for weights)."""

    CORE_SCOPE = "core_scope"
    FUNCTIONAL_TECHNICAL = "functional_technical"
    TIMELINE = "timeline"
    BUDGET = "budget"
    CONTENT_ACCEPTANCE = "content_acceptance"


class Importance(str, Enum):
    CRITICAL = "critical"
    STANDARD = "standard"
    MINOR = "minor"


class ItemOrigin(str, Enum):
    GEMINI = "gemini"
    ARCHETYPE = "archetype"


class MatchType(str, Enum):
    EXACT = "exact"
    NORMALIZED = "normalized"  # equal after case / whitespace / smart-quote normalisation
    FUZZY = "fuzzy"  # rapidfuzz partial_ratio >= threshold (plus number/negation guards)


class BlockReason(str, Enum):
    QUOTE_MISSING = "quote_missing"
    QUOTE_NOT_FOUND = "quote_not_found"
    EVIDENCE_TOO_BROAD = "evidence_too_broad"
    NUMBER_MISMATCH = "number_mismatch"
    NEGATION_MISMATCH = "negation_mismatch"
    NO_BUDGET_FIGURE = "no_budget_figure"
    NO_DATE_OR_DURATION = "no_date_or_duration"
    UNKNOWN_TARGET = "unknown_target"
    LOW_CONFIDENCE = "low_confidence"
    CROSSES_MESSAGE_BOUNDARY = "crosses_message_boundary"
    STALE_MESSAGE = "stale_message"


class AuditFlagType(str, Enum):
    ASSUMPTION_BLOCKED = "assumption_blocked"
    UNVERIFIED_EVIDENCE_REMOVED = "unverified_evidence_removed"
    SPECIFICITY_DOWNGRADE = "specificity_downgrade"
    ARCHETYPE_GAP_ADDED = "archetype_gap_added"
    SCOPE_FLAG_DISCARDED = "scope_flag_discarded"
    LLM_UNAVAILABLE = "llm_unavailable"


class ScopeChangeType(str, Enum):
    ADDITION = "addition"
    MODIFICATION = "modification"
    REMOVAL = "removal"


class ScopeFindingKind(str, Enum):
    """What Gemini says a chat message does. ``resolves_tbc`` is NOT a scope change."""

    NEW_SCOPE = "new_scope"
    MODIFIES_AGREED_SCOPE = "modifies_agreed_scope"
    REMOVES_AGREED_SCOPE = "removes_agreed_scope"
    RESOLVES_TBC = "resolves_tbc"


class ReadinessBand(str, Enum):
    NOT_READY = "not_ready"  # < 40
    NEEDS_CLARIFICATION = "needs_clarification"  # 40 - 69.9
    ALMOST_READY = "almost_ready"  # 70 - 89.9
    READY = "ready"  # >= 90


# --------------------------------------------------------------------------------------
# Base classes
# --------------------------------------------------------------------------------------
class DomainModel(BaseModel):
    # ``ignore`` (not ``forbid``) so a stored ``model_dump()`` -- which includes computed
    # fields such as ``display_status`` -- can be re-validated by the backend unchanged.
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=False)


# --------------------------------------------------------------------------------------
# Source spans & preprocessing
# --------------------------------------------------------------------------------------
class SourceSpan(DomainModel):
    """A verified location of evidence inside the raw source text."""

    start_char: int = Field(ge=0)
    end_char: int = Field(ge=0)
    start_utf16: int = Field(ge=0, description="Same offset in UTF-16 code units (JS string index).")
    end_utf16: int = Field(ge=0)
    matched_text: str = Field(description="Always equals source_text[start_char:end_char].")
    match_type: MatchType
    score: float = Field(ge=0, le=100, description="100 for exact/normalized, partial_ratio for fuzzy.")


class SentenceSpan(DomainModel):
    index: int
    start_char: int
    end_char: int
    text: str


class VagueFlag(DomainModel):
    term: str = Field(description="Canonical lexicon term, e.g. 'modern'.")
    matched_text: str
    start_char: int
    end_char: int
    sentence_index: int
    kind: str = Field(description="aesthetic | usability | performance | urgency | timeline | quality | scale | scope | quantity | budget | comparative")
    reason: str
    via: str = Field(description="'lexicon' or 'pos'")


class EntitySpan(DomainModel):
    label: str = Field(description="MONEY | DATE | TIME | CARDINAL")
    text: str
    start_char: int
    end_char: int
    sentence_index: int
    source: str = Field(description="'spacy' or 'regex'")


class PreprocessedText(DomainModel):
    text: str = Field(description="The exact original string; every offset refers to it.")
    sentences: list[SentenceSpan] = Field(default_factory=list)
    vague_flags: list[VagueFlag] = Field(default_factory=list)
    entities: list[EntitySpan] = Field(default_factory=list)
    used_spacy: bool = False

    def entities_in(self, start: int, end: int, labels: Optional[set[str]] = None) -> list[EntitySpan]:
        return [
            e
            for e in self.entities
            if e.start_char < end and e.end_char > start and (labels is None or e.label in labels)
        ]

    def vague_in(self, start: int, end: int) -> list[VagueFlag]:
        return [v for v in self.vague_flags if v.start_char < end and v.end_char > start]


# --------------------------------------------------------------------------------------
# Requirements, questions, audit trail
# --------------------------------------------------------------------------------------
class RequirementItem(DomainModel):
    id: str
    label: str
    description: str
    category: RequirementCategory
    status: RequirementStatus
    importance: Importance = Importance.STANDARD
    origin: ItemOrigin = ItemOrigin.GEMINI
    checklist_key: Optional[str] = None
    evidence_quote: Optional[str] = Field(default=None, description="Verbatim text from the client; only set when verified.")
    evidence_span: Optional[SourceSpan] = None
    reason: Optional[str] = Field(default=None, description="Why this is unclear / missing.")
    vague_terms: list[str] = Field(default_factory=list)
    assumption_blocked: bool = Field(
        default=False,
        description="True when the Assumption Firewall demoted this item from 'confirmed'.",
    )

    @computed_field  # type: ignore[prop-decorator]
    @property
    def display_status(self) -> str:
        return "Confirmed" if self.status == RequirementStatus.CONFIRMED else "To be confirmed"


class ClarificationQuestion(DomainModel):
    rank: int = Field(ge=1, description="1 = ask first.")
    question: str
    related_item_id: Optional[str] = None
    impact_cost: int = Field(ge=0, le=3)
    impact_timeline: int = Field(ge=0, le=3)
    impact_scope: int = Field(ge=0, le=3)
    impact_score: int = Field(ge=0, le=9, description="cost + timeline + scope; used for ranking.")
    origin: ItemOrigin = ItemOrigin.GEMINI


class AuditFlag(DomainModel):
    type: AuditFlagType
    message: str
    item_id: Optional[str] = None
    item_label: Optional[str] = None
    original_status: Optional[str] = None
    claimed_quote: Optional[str] = Field(default=None, description="The quote Gemini supplied (for blocked claims).")
    reason: Optional[BlockReason] = None
    best_score: Optional[float] = None


class CategoryScore(DomainModel):
    category: RequirementCategory
    label: str
    weight: float = Field(description="Share of the total, e.g. 0.35.")
    score: float = Field(ge=0, le=100, description="0-100 within this category.")
    points: float = Field(ge=0, description="weight * score = contribution to the 0-100 total.")
    confirmed_count: int
    unclear_count: int
    missing_count: int
    explanation: str
    gaps: list[str] = Field(default_factory=list, description="Labels of the unclear / missing items dragging this score down.")


class ReadinessBreakdown(DomainModel):
    total_score: float = Field(ge=0, le=100)
    band: ReadinessBand
    categories: list[CategoryScore]
    critical_gaps: list[str] = Field(default_factory=list)


class SourceSegment(DomainModel):
    index: int
    kind: str = Field(description="'request' for the first message, 'reply' for each follow-up.")
    start_char: int
    end_char: int


class BriefChanges(DomainModel):
    """What changed between two analyses of the same conversation (set by update_with_reply)."""

    resolved_item_ids: list[str] = Field(default_factory=list)
    new_item_ids: list[str] = Field(default_factory=list)
    regressed_item_ids: list[str] = Field(default_factory=list, description="Were confirmed; now not confirmed or absent.")
    score_before: Optional[float] = None
    score_after: Optional[float] = None


class BriefOutput(DomainModel):
    schema_version: str = SCHEMA_VERSION
    source_text: str = Field(description="Accumulated client text. Append-only, so earlier offsets stay valid.")
    source_segments: list[SourceSegment] = Field(default_factory=list)
    title: str
    summary: str = ""
    archetype: ProjectArchetype
    archetype_source: str = Field(default="gemini", description="'gemini' or 'deterministic'.")
    skills: list[str] = Field(default_factory=list)
    confirmed: list[RequirementItem] = Field(default_factory=list)
    unclear: list[RequirementItem] = Field(default_factory=list)
    missing: list[RequirementItem] = Field(default_factory=list)
    clarification_questions: list[ClarificationQuestion] = Field(default_factory=list)
    audit_flags: list[AuditFlag] = Field(default_factory=list)
    readiness: ReadinessBreakdown
    vague_flags: list[VagueFlag] = Field(default_factory=list)
    entities: list[EntitySpan] = Field(default_factory=list)
    degraded: bool = Field(default=False, description="True when Gemini was unavailable and only deterministic output exists.")
    warnings: list[str] = Field(default_factory=list)
    changes: Optional[BriefChanges] = None

    def all_items(self) -> list[RequirementItem]:
        return [*self.confirmed, *self.unclear, *self.missing]


# --------------------------------------------------------------------------------------
# Scope detection (domain side)
# --------------------------------------------------------------------------------------
class ChatMessage(DomainModel):
    sender: str = Field(description="e.g. 'client' or 'freelancer'.")
    text: str


class ScopeFlag(DomainModel):
    change_type: ScopeChangeType
    summary: str
    trigger_quote: str
    trigger_span: SourceSpan = Field(description="Offsets within the joined chat log (see ScopeDetectionResult.chat_log_text).")
    message_index: int
    sender: str
    related_item_id: Optional[str] = Field(default=None, description="Agreed item being modified / removed.")
    confidence: float = Field(ge=0, le=1)
    reasoning: str = ""


class TBCResolution(DomainModel):
    """A chat message that answers an existing open item. Not a scope change."""

    item_id: str
    answer_summary: str
    quote: str
    quote_span: SourceSpan
    message_index: int
    sender: str
    confidence: float = Field(ge=0, le=1)


class ScopeDetectionResult(DomainModel):
    chat_log_text: str = Field(description="Messages joined with '\\n'; trigger spans index into this string.")
    scope_flags: list[ScopeFlag] = Field(default_factory=list)
    resolutions: list[TBCResolution] = Field(default_factory=list)
    audit_flags: list[AuditFlag] = Field(default_factory=list)
    degraded: bool = False
    warnings: list[str] = Field(default_factory=list)


# --------------------------------------------------------------------------------------
# Gemini wire models  (flat, all-required, no defaults)
# --------------------------------------------------------------------------------------
class GeminiArchetypeResult(BaseModel):
    archetype: ProjectArchetype = Field(description="Best-fit project archetype.")
    confidence: float = Field(description="0.0 to 1.0.")
    rationale: str = Field(description="One short sentence.")


class GeminiRequirement(BaseModel):
    label: str = Field(description="Short noun phrase, max 6 words, e.g. 'Payment gateway'.")
    description: str = Field(description="One sentence restating the requirement or the open question.")
    category: RequirementCategory
    status: RequirementStatus
    evidence_quote: str = Field(
        description="EXACT verbatim substring of the client text for confirmed and unclear items. Empty string for missing items."
    )
    checklist_key: str = Field(description="Key from the provided checklist this item addresses, or empty string.")
    reason: str = Field(description="For unclear / missing: what is vague or absent. Empty string for confirmed.")


class GeminiQuestion(BaseModel):
    question: str = Field(description="One concrete question the client can answer in a sentence.")
    related_label: str = Field(description="Label of the requirement this resolves, or empty string.")
    impact_cost: int = Field(description="0-3: how much the answer changes the price.")
    impact_timeline: int = Field(description="0-3: how much the answer changes the schedule.")
    impact_scope: int = Field(description="0-3: how much the answer changes what gets built.")


class GeminiExtraction(BaseModel):
    title: str = Field(description="Project title, max 8 words.")
    summary: str = Field(description="One sentence summary.")
    skills: list[str] = Field(description="Up to 10 concrete skills or technologies a freelancer needs.")
    requirements: list[GeminiRequirement]
    clarification_questions: list[GeminiQuestion]


class GeminiScopeFinding(BaseModel):
    kind: ScopeFindingKind
    summary: str = Field(description="One sentence: what is being added / changed / removed / answered.")
    trigger_quote: str = Field(description="EXACT verbatim substring of ONE chat message's text (no sender label).")
    target_item_id: str = Field(
        description="Id of the confirmed item (modifies/removes) or open item (resolves_tbc). Empty string for new_scope."
    )
    confidence: float = Field(description="0.0 to 1.0.")
    reasoning: str = Field(description="One short sentence.")


class GeminiScopeAnalysis(BaseModel):
    findings: list[GeminiScopeFinding]


# --------------------------------------------------------------------------------------
# Proposal Copilot (Confirmed-only quoting + TBC assumptions)
# --------------------------------------------------------------------------------------
class GeminiProposalDraft(BaseModel):
    suggested_price: float = Field(description="Suggested quote in INR covering ONLY confirmed items.")
    suggested_timeline_days: int = Field(description="Estimated calendar days for confirmed scope (1-730).")
    proposal_note: str = Field(description="Client-facing proposal covering confirmed deliverables and listing TBC assumptions.")
    confirmed_scope_summary: list[str] = Field(description="Bullet points of confirmed requirements included in the quote.")
    assumptions: list[str] = Field(description="Explicit assumptions and exclusions for every TBC (unclear/missing) item.")


class ProposalDraftOutput(DomainModel):
    suggested_price: float = Field(gt=0)
    suggested_timeline_days: int = Field(ge=1, le=730)
    proposal_note: str
    confirmed_scope_summary: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    tbc_items: list[str] = Field(default_factory=list)
    tbc_factor: float = Field(ge=0.0, le=1.0, description="Fraction of requirements still TBC (0.0 = fully confirmed).")
    degraded: bool = False
