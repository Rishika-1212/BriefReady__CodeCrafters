"""Shared test doubles. No network, no Gemini, no spaCy required."""

from briefready_ai.gemini_client import GeminiError
from briefready_ai.schemas import (
    GeminiArchetypeResult,
    GeminiExtraction,
    GeminiProposalDraft,
    GeminiQuestion,
    GeminiRequirement,
    GeminiScopeAnalysis,
    GeminiScopeFinding,
    ProjectArchetype,
    RequirementCategory,
    RequirementStatus,
    ScopeFindingKind,
)

CORE = RequirementCategory.CORE_SCOPE
FUNC = RequirementCategory.FUNCTIONAL_TECHNICAL
TIME = RequirementCategory.TIMELINE
BUDGET = RequirementCategory.BUDGET
CONTENT = RequirementCategory.CONTENT_ACCEPTANCE

CONFIRMED = RequirementStatus.CONFIRMED
UNCLEAR = RequirementStatus.UNCLEAR
MISSING = RequirementStatus.MISSING


def wire(label, status, quote="", category=CORE, key="", reason="", description=None) -> GeminiRequirement:
    return GeminiRequirement(
        label=label, description=description or f"{label}.", category=category, status=status,
        evidence_quote=quote, checklist_key=key, reason=reason,
    )


def question(text, related="", cost=0, timeline=0, scope=0) -> GeminiQuestion:
    return GeminiQuestion(question=text, related_label=related, impact_cost=cost, impact_timeline=timeline, impact_scope=scope)


def extraction(requirements, questions=(), title="Cake shop", skills=("Shopify", "Figma")) -> GeminiExtraction:
    return GeminiExtraction(
        title=title, summary="A bakery wants an online store.", skills=list(skills),
        requirements=list(requirements), clarification_questions=list(questions),
    )


def finding(kind, quote, target="", confidence=0.9, summary="s") -> GeminiScopeFinding:
    return GeminiScopeFinding(kind=kind, summary=summary, trigger_quote=quote, target_item_id=target,
                              confidence=confidence, reasoning="r")


class FakeGemini:
    """Duck-typed stand-in for GeminiClient."""

    def __init__(self, archetype=ProjectArchetype.ECOMMERCE, extractions=None, scope_findings=None, error=None):
        self.archetype = archetype
        self.extractions = list(extractions or [])
        self.scope_findings = list(scope_findings or [])
        self.error = error
        self.extract_calls = []

    def classify_archetype(self, text):
        if self.error:
            raise GeminiError(self.error)
        return GeminiArchetypeResult(archetype=self.archetype, confidence=0.9, rationale="test")

    def extract_requirements(self, text, archetype, checklist, pre, previous=None):
        if self.error:
            raise GeminiError(self.error)
        self.extract_calls.append({"text": text, "previous": previous})
        if len(self.extractions) > 1:
            return self.extractions.pop(0)
        return self.extractions[0]

    def analyze_scope(self, confirmed, open_items, messages, new_message_start=0):
        if self.error:
            raise GeminiError(self.error)
        return GeminiScopeAnalysis(findings=self.scope_findings)

    def draft_proposal(self, title, summary, confirmed_lines, tbc_lines, budget_min=None, budget_max=None, freelancer_headline="", freelancer_skills=()):
        if self.error:
            raise GeminiError(self.error)
        return GeminiProposalDraft(
            suggested_price=25000.0,
            suggested_timeline_days=14,
            proposal_note="Draft proposal",
            confirmed_scope_summary=list(confirmed_lines),
            assumptions=[f"Excluded: {t}" for t in tbc_lines],
        )
