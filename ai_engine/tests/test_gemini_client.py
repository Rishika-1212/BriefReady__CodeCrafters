"""Gemini wrapper (with a fake SDK) and the ticket-embedding text builder."""

import json
from types import SimpleNamespace

import pytest
from helpers import CONFIRMED, CORE, FUNC, MISSING, UNCLEAR, wire

from briefready_ai.archetypes import get_checklist
from briefready_ai.gemini_client import (
    GeminiClient,
    GeminiError,
    GeminiSettings,
    build_extraction_prompt,
    build_scope_prompt,
    build_ticket_embedding_text,
)
from briefready_ai.preprocessor import preprocess
from briefready_ai.schemas import (
    BriefOutput,
    ChatMessage,
    GeminiArchetypeResult,
    GeminiExtraction,
    GeminiScopeAnalysis,
    Importance,
    ProjectArchetype,
    ReadinessBand,
    ReadinessBreakdown,
    RequirementCategory,
    RequirementItem,
    RequirementStatus,
)


class FakeModels:
    def __init__(self, behaviours):
        self.behaviours = list(behaviours)
        self.calls = []

    def _next(self, kind, kwargs):
        self.calls.append((kind, kwargs))
        b = self.behaviours.pop(0)
        if isinstance(b, Exception):
            raise b
        return b

    def generate_content(self, **kwargs):
        return self._next("generate", kwargs)

    def embed_content(self, **kwargs):
        return self._next("embed", kwargs)


def sdk(*behaviours):
    return SimpleNamespace(models=FakeModels(behaviours))


def client(sdk_client, **kw):
    return GeminiClient(GeminiSettings(api_key="k", retry_delay=0, **kw), sdk_client=sdk_client)


# --------------------------------------------------------------------------------------
def test_structured_generation_enforces_the_pydantic_schema():
    parsed = GeminiArchetypeResult(archetype=ProjectArchetype.MOBILE_APP, confidence=0.8, rationale="r")
    s = sdk(SimpleNamespace(parsed=parsed, text=None))
    out = client(s).classify_archetype("a ride-hailing app")
    assert out.archetype == ProjectArchetype.MOBILE_APP
    kind, kwargs = s.models.calls[0]
    assert kwargs["model"] == "gemini-3.5-flash-lite"
    assert kwargs["config"]["response_schema"] is GeminiArchetypeResult
    assert kwargs["config"]["response_mime_type"] == "application/json"
    assert kwargs["config"]["temperature"] == 0.0
    assert "<client_request>" in kwargs["contents"]


def test_falls_back_to_parsing_response_text_and_dict_parsed():
    payload = {"archetype": "ecommerce", "confidence": 0.5, "rationale": "r"}
    assert client(sdk(SimpleNamespace(parsed=None, text=json.dumps(payload)))).classify_archetype("x").archetype == ProjectArchetype.ECOMMERCE
    assert client(sdk(SimpleNamespace(parsed=payload, text=None))).classify_archetype("x").archetype == ProjectArchetype.ECOMMERCE


def test_retries_then_succeeds():
    good = SimpleNamespace(parsed=GeminiScopeAnalysis(findings=[]), text=None)
    s = sdk(RuntimeError("429"), SimpleNamespace(parsed=None, text="not json"), good)
    out = client(s, max_retries=3).analyze_scope([], [], [ChatMessage(sender="client", text="hi")])
    assert out.findings == [] and len(s.models.calls) == 3


def test_gives_up_with_gemini_error():
    s = sdk(RuntimeError("a"), RuntimeError("b"))
    with pytest.raises(GeminiError):
        client(s, max_retries=2).classify_archetype("x")


def test_missing_api_key_raises_gemini_error_not_a_crash():
    c = GeminiClient(GeminiSettings(api_key=None))
    with pytest.raises(GeminiError, match="GEMINI_API_KEY"):
        c.classify_archetype("x")


def test_embed_text_returns_floats_and_uses_the_embedding_model():
    resp = SimpleNamespace(embeddings=[SimpleNamespace(values=[3.0, 4.0, 0])])
    s = sdk(resp)
    vec = client(s).embed_text("hello")
    assert vec == pytest.approx([0.6, 0.8, 0.0]) and all(isinstance(v, float) for v in vec)
    _, kwargs = s.models.calls[0]
    assert kwargs["model"] == "gemini-embedding-2" and kwargs["contents"] == "hello"
    assert kwargs["config"]["output_dimensionality"] == 768


def test_embedding_dimensions_can_be_overridden_or_unset():
    s = sdk(SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0])]))
    client(s, embedding_dimensions=None).embed_text("hello")
    assert "output_dimensionality" not in s.models.calls[0][1]["config"]
    s2 = sdk(SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0])]))
    client(s2, embedding_dimensions=512).embed_text("hello")
    assert s2.models.calls[0][1]["config"]["output_dimensionality"] == 512


def test_embed_text_rejects_empty_and_truncates_long_input():
    c = client(sdk(SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0])])))
    with pytest.raises(ValueError):
        c.embed_text("   ")
    s = sdk(SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0])]))
    client(s).embed_text("a" * 50_000)
    assert len(s.models.calls[0][1]["contents"]) == 8000


def test_settings_read_the_environment(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "abc")
    monkeypatch.setenv("BRIEFREADY_EXTRACTION_MODEL", "gemini-x")
    monkeypatch.setenv("BRIEFREADY_GEMINI_MAX_RETRIES", "5")
    monkeypatch.setenv("BRIEFREADY_EMBEDDING_DIMENSIONS", "768")
    monkeypatch.delenv("BRIEFREADY_EMBEDDING_MODEL", raising=False)
    st = GeminiSettings.from_env()
    assert (st.api_key, st.extraction_model, st.max_retries) == ("abc", "gemini-x", 5)
    assert st.embedding_model == "gemini-embedding-2" and st.embedding_dimensions == 768


# --------------------------------------------------------------------------------------
# prompts
# --------------------------------------------------------------------------------------
def test_extraction_prompt_contains_rules_hints_and_checklist():
    text = "We want a modern shop. Budget Rs 50,000."
    p = build_extraction_prompt(text, ProjectArchetype.ECOMMERCE, get_checklist(ProjectArchetype.ECOMMERCE), preprocess(text))
    assert "payment_gateway" in p and "'modern'" in p and "Rs 50,000" in p
    assert "verbatim" in p and p.rstrip().endswith("</client_request>")


def test_scope_prompt_marks_new_messages_and_lists_ids():
    it = RequirementItem(id="req_1", label="Blog", description="d", category=RequirementCategory.CORE_SCOPE,
                         status=RequirementStatus.CONFIRMED)
    msgs = [ChatMessage(sender="client", text="old"), ChatMessage(sender="client", text="new one")]
    p = build_scope_prompt([it], [], msgs, new_message_start=1)
    assert "[req_1]" in p and "[#1 client | NEW] new one" in p and "[#0 client] old" in p


# --------------------------------------------------------------------------------------
# ticket embedding text
# --------------------------------------------------------------------------------------
def _brief(items):
    conf = [i for i in items if i.status == RequirementStatus.CONFIRMED]
    return BriefOutput(
        source_text="x", title="Cake shop", skills=["Shopify", "Figma"],
        archetype=ProjectArchetype.ECOMMERCE, confirmed=conf,
        unclear=[i for i in items if i.status == RequirementStatus.UNCLEAR],
        missing=[i for i in items if i.status == RequirementStatus.MISSING],
        readiness=ReadinessBreakdown(total_score=0, band=ReadinessBand.NOT_READY, categories=[]),
    )


def test_ticket_embedding_text_contains_only_title_skills_and_confirmed():
    def it(id_, label, status):
        return RequirementItem(id=id_, label=label, description=f"{label} desc", category=RequirementCategory.CORE_SCOPE, status=status)

    text = build_ticket_embedding_text(_brief([
        it("a", "Razorpay checkout", RequirementStatus.CONFIRMED),
        it("b", "Modern look", RequirementStatus.UNCLEAR),
        it("c", "Inventory management", RequirementStatus.MISSING),
    ]))
    assert "Title: Cake shop" in text and "Skills: Shopify, Figma" in text
    assert "Razorpay checkout" in text
    assert "Modern look" not in text and "Inventory" not in text
    assert "To be confirmed" not in text and "TBC" not in text


def test_ticket_embedding_text_with_nothing_confirmed_is_still_valid():
    text = build_ticket_embedding_text(_brief([]))
    assert text.startswith("Title: Cake shop") and "Confirmed requirements" not in text
