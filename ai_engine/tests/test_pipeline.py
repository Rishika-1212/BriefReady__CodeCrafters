"""End-to-end orchestration with a fake Gemini: the firewall must sit between the LLM and the brief."""

import pytest
from helpers import BUDGET, CONFIRMED, CORE, FUNC, MISSING, TIME, UNCLEAR, FakeGemini, extraction, finding, question, wire

from briefready_ai import analyze_request, detect_scope_change, update_with_reply
from briefready_ai.firewall import item_id_for
from briefready_ai.schemas import (
    AuditFlagType,
    BriefOutput,
    ChatMessage,
    ProjectArchetype,
    RequirementStatus,
    ScopeChangeType,
    ScopeFindingKind as K,
)

REQUEST = (
    "We are a small bakery and want a modern online store to sell cakes. "
    "Customers should pay with Razorpay. We also want a loyalty program."
)


def gemini_ok():
    return FakeGemini(extractions=[extraction(
        requirements=[
            wire("Online cake store", CONFIRMED, "online store to sell cakes", CORE),
            wire("Razorpay payments", CONFIRMED, "pay with Razorpay", FUNC, key="payment_gateway"),
            wire("Loyalty program", CONFIRMED, "a loyalty program", CORE),
            # hallucination: the client never mentioned Instagram
            wire("Instagram shopping integration", CONFIRMED, "sync the catalogue to Instagram Shop", FUNC),
            wire("Visual style", UNCLEAR, "modern", CORE, reason="'modern' is subjective"),
        ],
        questions=[
            question("What visual references do you like?", "Visual style", cost=1, timeline=0, scope=1),
            question("How many products will you launch with?", "", cost=3, timeline=2, scope=3),
        ],
    )])


def test_full_pipeline_blocks_the_hallucination_and_adds_gaps():
    brief = analyze_request(REQUEST, gemini=gemini_ok())

    assert brief.archetype == ProjectArchetype.ECOMMERCE and brief.archetype_source == "deterministic"
    assert not brief.degraded
    assert {i.label for i in brief.confirmed} == {"Online cake store", "Razorpay payments", "Loyalty program"}

    blocked = [i for i in brief.unclear if i.assumption_blocked]
    assert [i.label for i in blocked] == ["Instagram shopping integration"]
    flags = [f for f in brief.audit_flags if f.type == AuditFlagType.ASSUMPTION_BLOCKED]
    assert len(flags) == 1 and flags[0].claimed_quote == "sync the catalogue to Instagram Shop"

    missing_ids = {i.id for i in brief.missing}
    assert {"gap_inventory", "gap_budget", "gap_deadline"} <= missing_ids

    for item in brief.confirmed:
        assert REQUEST[item.evidence_span.start_char:item.evidence_span.end_char] == item.evidence_quote


def test_vague_term_in_evidence_is_attached_and_lowers_the_score():
    brief = analyze_request(REQUEST, gemini=gemini_ok())
    style = next(i for i in brief.unclear if i.label == "Visual style")
    assert style.vague_terms == ["modern"]
    assert 0 < brief.readiness.total_score < 60
    assert brief.readiness.critical_gaps  # budget, deadline, inventory ...


def test_questions_are_ranked_by_impact_and_deduplicated():
    brief = analyze_request(REQUEST, gemini=gemini_ok())
    qs = brief.clarification_questions
    assert [q.rank for q in qs] == list(range(1, len(qs) + 1))
    scores = [q.impact_score for q in qs]
    assert scores == sorted(scores, reverse=True)
    assert qs[0].impact_score == 8  # "How many products..." (3+2+3) outranks the rest
    assert len({q.question for q in qs}) == len(qs)
    # the blocked assumption became a "you didn't state this" question
    assert any("Instagram" in q.question for q in qs)
    # budget is asked about exactly once even though both archetype + checklist could ask
    assert sum("budget" in q.question.lower() for q in qs) == 1


def test_gemini_failure_degrades_to_a_deterministic_brief():
    brief = analyze_request(REQUEST, gemini=FakeGemini(error="503 unavailable"))
    assert brief.degraded and brief.archetype_source == "deterministic"
    assert brief.archetype == ProjectArchetype.ECOMMERCE
    assert brief.confirmed == []  # nothing is ever confirmed without the LLM + firewall
    assert any(f.type == AuditFlagType.LLM_UNAVAILABLE for f in brief.audit_flags)
    assert any("unavailable" in w.lower() for w in brief.warnings)
    assert {"gap_inventory", "gap_budget"} <= {i.id for i in brief.missing}
    assert any(i.label.startswith("Vague wording") for i in brief.unclear)  # "modern"
    assert brief.clarification_questions


def test_empty_and_oversized_input_are_rejected():
    with pytest.raises(ValueError):
        analyze_request("   ", gemini=gemini_ok())
    with pytest.raises(ValueError):
        analyze_request("x" * 20_001, gemini=gemini_ok())


def test_output_round_trips_through_json_and_dict():
    brief = analyze_request(REQUEST, gemini=gemini_ok())
    again = BriefOutput.model_validate_json(brief.model_dump_json())
    assert again == brief
    assert BriefOutput.model_validate(brief.model_dump()) == brief


# --------------------------------------------------------------------------------------
# update_with_reply
# --------------------------------------------------------------------------------------
def test_reply_resolves_items_and_keeps_old_offsets_valid():
    first = analyze_request(REQUEST, gemini=gemini_ok())
    reply = "Budget is Rs 50,000 and we need it live within 3 weeks."
    second_gemini = FakeGemini(extractions=[extraction(
        requirements=[
            wire("Online cake store", CONFIRMED, "online store to sell cakes", CORE),
            wire("Razorpay payments", CONFIRMED, "pay with Razorpay", FUNC, key="payment_gateway"),
            wire("Loyalty program", CONFIRMED, "a loyalty program", CORE),
            wire("Budget", CONFIRMED, "Budget is Rs 50,000", BUDGET, key="budget"),
            wire("Deadline", CONFIRMED, "live within 3 weeks", TIME, key="deadline"),
        ],
    )])
    second = update_with_reply(first, reply, gemini=second_gemini)

    assert second.source_text == REQUEST + "\n\n" + reply
    assert second.source_text.startswith(first.source_text)
    assert [s.kind for s in second.source_segments] == ["request", "reply"]
    assert second.source_segments[1].start_char == len(REQUEST) + 2

    for item in first.confirmed:  # old receipts still slice correctly in the longer text
        s, e = item.evidence_span.start_char, item.evidence_span.end_char
        assert second.source_text[s:e] == item.evidence_quote

    budget = next(i for i in second.confirmed if i.label == "Budget")
    assert second.source_text[budget.evidence_span.start_char:budget.evidence_span.end_char] == "Budget is Rs 50,000"
    assert budget.evidence_span.start_char >= second.source_segments[1].start_char

    assert "gap_budget" not in {i.id for i in second.missing}
    assert "gap_deadline" not in {i.id for i in second.missing}
    assert second.changes.score_after > second.changes.score_before == first.readiness.total_score
    # the Instagram assumption was not re-asserted, so it is gone
    assert not [i for i in second.unclear if i.assumption_blocked]
    # the LLM was told what was already agreed
    assert second_gemini.extract_calls[0]["previous"] is not None


def test_reply_that_answers_an_unclear_item_marks_it_resolved():
    first = analyze_request(REQUEST, gemini=gemini_ok())
    style_id = item_id_for("Visual style")
    assert style_id in {i.id for i in first.unclear}
    reply = "For the look, think pastel colours like https://example.com/bakery."
    second = update_with_reply(first, reply, gemini=FakeGemini(extractions=[extraction(
        requirements=[wire("Visual style", CONFIRMED, "think pastel colours", CORE)])]))
    assert style_id in second.changes.resolved_item_ids
    assert style_id in {i.id for i in second.confirmed}


def test_regressions_are_reported():
    first = analyze_request(REQUEST, gemini=gemini_ok())
    second = update_with_reply(first, "Never mind, we are not sure about anything now.", gemini=FakeGemini(
        extractions=[extraction(requirements=[wire("Online cake store", CONFIRMED, "online store to sell cakes", CORE)])]))
    assert item_id_for("Razorpay payments") in second.changes.regressed_item_ids


def test_ids_are_reused_when_the_label_drifts_slightly():
    first = analyze_request(REQUEST, gemini=gemini_ok())
    old_id = item_id_for("Razorpay payments")
    second = update_with_reply(first, "Thanks!", gemini=FakeGemini(extractions=[extraction(
        requirements=[wire("Razorpay payment", CONFIRMED, "pay with Razorpay", FUNC, key="payment_gateway")])]))
    assert old_id in {i.id for i in second.confirmed}


def test_blank_reply_returns_the_brief_unchanged_without_calling_gemini():
    first = analyze_request(REQUEST, gemini=gemini_ok())
    assert update_with_reply(first, "  \n", gemini=FakeGemini(error="must not be called")) is first


def test_update_accepts_a_stored_dict():
    first = analyze_request(REQUEST, gemini=gemini_ok())
    second = update_with_reply(first.model_dump(), "We have around 40 products.", gemini=gemini_ok())
    assert isinstance(second, BriefOutput) and second.source_text.endswith("around 40 products.")


# --------------------------------------------------------------------------------------
# detect_scope_change
# --------------------------------------------------------------------------------------
def test_detect_scope_change_uses_the_brief_and_the_shared_verifier():
    brief = analyze_request(REQUEST, gemini=gemini_ok())
    msgs = [{"sender": "client", "text": "Can you also build a mobile app for our regulars?"}]
    loyalty_id = item_id_for("Loyalty program")
    res = detect_scope_change(brief, msgs, gemini=FakeGemini(scope_findings=[
        finding(K.NEW_SCOPE, "build a mobile app for our regulars"),
        finding(K.REMOVES_AGREED_SCOPE, "drop the loyalty program", target=loyalty_id),  # not in chat
    ]))
    assert [f.change_type for f in res.scope_flags] == [ScopeChangeType.ADDITION]
    assert len(res.audit_flags) == 1 and res.audit_flags[0].type == AuditFlagType.SCOPE_FLAG_DISCARDED
    assert isinstance(ChatMessage.model_validate(msgs[0]), ChatMessage)


# --------------------------------------------------------------------------------------
# draft_proposal (Proposal Copilot)
# --------------------------------------------------------------------------------------
def test_draft_proposal_quotes_confirmed_only_and_lists_tbc_assumptions():
    from briefready_ai import draft_proposal
    from briefready_ai.schemas import GeminiProposalDraft

    brief = analyze_request(REQUEST, gemini=gemini_ok())
    draft_resp = GeminiProposalDraft(
        suggested_price=42000,
        suggested_timeline_days=21,
        proposal_note="Covers confirmed storefront, Razorpay, and loyalty program.",
        confirmed_scope_summary=["Online cake store", "Razorpay payments", "Loyalty program"],
        assumptions=["Visual style references to be confirmed before design starts", "Inventory size TBD"],
    )

    class CopilotGemini(FakeGemini):
        def draft_proposal(self, **kwargs):
            self.draft_kwargs = kwargs
            return draft_resp

    g = CopilotGemini()
    out = draft_proposal(brief, budget_min=30000, budget_max=60000, gemini=g)
    assert out.suggested_price == 42000
    assert out.suggested_timeline_days == 21
    assert len(out.confirmed_scope_summary) == 3
    assert len(out.assumptions) == 2
    assert 0.0 < out.tbc_factor < 1.0
    assert not out.degraded
    assert len(g.draft_kwargs["confirmed_lines"]) == 3
    assert len(g.draft_kwargs["tbc_lines"]) >= 3


def test_draft_proposal_degrades_gracefully_when_gemini_unavailable():
    from briefready_ai import draft_proposal

    out = draft_proposal(
        {
            "title": "Bakery Store",
            "summary": "Cake store",
            "items": [
                {"id": "i1", "text": "Product catalog", "status": "confirmed"},
                {"id": "i2", "text": "Payment gateway", "status": "tbc"},
            ],
        },
        budget_min=20000,
        budget_max=40000,
        gemini=FakeGemini(error="offline"),
    )
    assert out.degraded is True
    assert out.tbc_factor == 0.5
    assert out.confirmed_scope_summary == ["Product catalog"]
    assert len(out.assumptions) == 1 and "Payment gateway" in out.assumptions[0]
    assert "Product catalog" in out.proposal_note and "Payment gateway" in out.proposal_note
