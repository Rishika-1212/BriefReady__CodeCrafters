"""The Assumption Firewall must catch hallucinated claims and report exact character offsets."""

import pytest
from helpers import BUDGET, CONFIRMED, CORE, FUNC, MISSING, TIME, UNCLEAR, wire

from briefready_ai import _textmatch
from briefready_ai.firewall import (
    FUZZY_THRESHOLD,
    audit_extraction,
    clean_quote,
    item_id_for,
    run_firewall,
    verify_quote,
)
from briefready_ai.preprocessor import preprocess
from briefready_ai.schemas import (
    AuditFlagType,
    BlockReason,
    MatchType,
    ProjectArchetype,
    RequirementStatus,
)

BRIEF = (
    "Hi! We are a small bakery and we need an online store where customers can order cakes. "
    "We want to take payments through Razorpay at checkout. "
    "The design should be modern and clean. "
    "Our budget is Rs 50,000 and we need it live within 3 weeks.\n"
    "Please do not add a blog."
)


@pytest.fixture(params=["pure_python", "rapidfuzz"])
def fuzzy_backend(request, monkeypatch):
    """Run fuzzy tests against both matching backends (rapidfuzz skipped when not installed)."""
    if request.param == "rapidfuzz":
        if _textmatch._rf_fuzz is None:
            pytest.skip("rapidfuzz not installed")
        monkeypatch.setattr(_textmatch, "_FORCE_FALLBACK", False)
    else:
        monkeypatch.setattr(_textmatch, "_FORCE_FALLBACK", True)
    return request.param


# --------------------------------------------------------------------------------------
# verify_quote: coordinates
# --------------------------------------------------------------------------------------
def test_threshold_is_the_specified_88():
    assert FUZZY_THRESHOLD == 88


def test_exact_match_returns_exact_character_offsets():
    quote = "take payments through Razorpay at checkout"
    v = verify_quote(BRIEF, quote)
    assert v.ok and v.span is not None
    assert v.span.match_type == MatchType.EXACT
    assert v.span.start_char == BRIEF.index(quote)
    assert v.span.end_char == v.span.start_char + len(quote)
    assert BRIEF[v.span.start_char:v.span.end_char] == quote == v.span.matched_text
    assert v.span.score == 100


def test_offsets_are_correct_across_a_newline():
    quote = "Please do not add a blog."
    v = verify_quote(BRIEF, quote)
    assert v.ok
    assert BRIEF[v.span.start_char:v.span.end_char] == quote
    assert v.span.start_char > BRIEF.index("\n")


def test_repeated_quote_resolves_to_first_occurrence():
    text = "Need a login page. Also need a login page for admins."
    v = verify_quote(text, "need a login page")
    assert v.span.start_char == text.index("need a login page")


def test_wrapping_quote_marks_and_ellipses_are_stripped():
    assert clean_quote('  "modern and clean"  ') == "modern and clean"
    assert clean_quote("“modern and clean”...") == "modern and clean"
    v = verify_quote(BRIEF, '"modern and clean"')
    assert v.ok and v.span.matched_text == "modern and clean"


def test_normalized_match_survives_case_whitespace_and_smart_quotes():
    source = "Customers can  PAY with ‘UPI’ and\n cards. Thanks"
    v = verify_quote(source, "customers can pay with 'upi' and cards")
    assert v.ok and v.span.match_type == MatchType.NORMALIZED
    assert v.span.start_char == 0
    assert source[v.span.start_char:v.span.end_char].endswith("cards")
    assert v.span.matched_text == source[v.span.start_char:v.span.end_char]


def test_utf16_offsets_account_for_emoji():
    source = "Hello \U0001F600 we need a login page"
    v = verify_quote(source, "login page")
    assert v.ok
    # the emoji is one code point but two UTF-16 code units (what a JS highlighter indexes by)
    assert v.span.start_utf16 == v.span.start_char + 1
    assert v.span.end_utf16 == v.span.end_char + 1


# --------------------------------------------------------------------------------------
# verify_quote: rejection
# --------------------------------------------------------------------------------------
def test_fuzzy_match_accepts_a_small_typo_with_correct_window(fuzzy_backend):
    quote = "an online store where customer can order cake"  # dropped two plural 's'
    v = verify_quote(BRIEF, quote)
    assert v.ok, (fuzzy_backend, v)
    assert v.span.match_type == MatchType.FUZZY
    assert v.span.score >= FUZZY_THRESHOLD
    assert v.span.matched_text == BRIEF[v.span.start_char:v.span.end_char]
    assert "online store" in v.span.matched_text and "customers" in v.span.matched_text
    assert abs(v.span.start_char - BRIEF.index("an online store")) <= 3


def test_hallucinated_quote_is_rejected(fuzzy_backend):
    v = verify_quote(BRIEF, "integrate Stripe subscriptions with automatic refunds and webhooks")
    assert not v.ok
    assert v.reason == BlockReason.QUOTE_NOT_FOUND
    assert v.best_score < FUZZY_THRESHOLD
    assert v.span is None


def test_fuzzy_match_never_accepts_a_changed_number(fuzzy_backend):
    # ~98% similar as raw text, but Rs 5,000 != Rs 50,000.
    v = verify_quote(BRIEF, "Our budget is Rs 5,000 and we need it live within 3 weeks")
    assert not v.ok
    assert v.reason == BlockReason.NUMBER_MISMATCH


def test_fuzzy_match_never_accepts_a_flipped_negation(fuzzy_backend):
    source = "The checkout page should not require customers to create an account before paying."
    v = verify_quote(source, "The checkout page should require customers to create an account before paying.")
    assert not v.ok
    assert v.reason == BlockReason.NEGATION_MISMATCH


def test_short_quotes_must_match_exactly():
    v = verify_quote(BRIEF, "blogs")  # 5 chars: fuzzy would "prove" anything
    assert not v.ok


def test_empty_and_overbroad_quotes_are_rejected():
    assert verify_quote(BRIEF, "   ").reason == BlockReason.QUOTE_MISSING
    long_source = "We need a website. " * 40
    v = verify_quote(long_source, long_source.strip()[:450])
    assert v.reason == BlockReason.EVIDENCE_TOO_BROAD


# --------------------------------------------------------------------------------------
# audit_extraction: the Firewall in action
# --------------------------------------------------------------------------------------
def test_hallucinated_confirmed_item_is_downgraded_and_logged():
    pre = preprocess(BRIEF)
    genuine_quote = "take payments through Razorpay at checkout"
    items = [
        wire("Razorpay checkout", CONFIRMED, genuine_quote, FUNC),
        wire("Stripe subscription billing", CONFIRMED, "recurring subscription billing via Stripe", FUNC),
    ]
    res = audit_extraction(BRIEF, items, pre, archetype=ProjectArchetype.ECOMMERCE)

    assert [i.label for i in res.confirmed] == ["Razorpay checkout"]
    ok = res.confirmed[0]
    assert ok.evidence_span.start_char == BRIEF.index(genuine_quote)
    assert BRIEF[ok.evidence_span.start_char:ok.evidence_span.end_char] == genuine_quote
    assert ok.display_status == "Confirmed"

    assert [i.label for i in res.unclear] == ["Stripe subscription billing"]
    blocked = res.unclear[0]
    assert blocked.status == RequirementStatus.UNCLEAR
    assert blocked.display_status == "To be confirmed"
    assert blocked.assumption_blocked is True
    assert blocked.evidence_span is None and blocked.evidence_quote is None  # fabricated quote never surfaces

    [flag] = [f for f in res.flags if f.type == AuditFlagType.ASSUMPTION_BLOCKED]
    assert flag.item_id == blocked.id == item_id_for("Stripe subscription billing")
    assert flag.claimed_quote == "recurring subscription billing via Stripe"
    assert flag.original_status == "confirmed"
    assert flag.reason == BlockReason.QUOTE_NOT_FOUND


def test_confirmed_item_with_no_quote_is_demoted_to_missing():
    pre = preprocess(BRIEF)
    res = audit_extraction(BRIEF, [wire("Admin dashboard", CONFIRMED, "", FUNC)], pre)
    assert not res.confirmed and not res.unclear
    [item] = res.missing
    assert item.assumption_blocked and item.display_status == "To be confirmed"
    [flag] = res.flags
    assert flag.type == AuditFlagType.ASSUMPTION_BLOCKED and flag.reason == BlockReason.QUOTE_MISSING


def test_blocked_assumption_cannot_slip_through_with_the_whole_brief_as_evidence():
    text = "We want a shop. " + "Filler sentence about nothing. " * 20
    res = audit_extraction(text, [wire("Loyalty program", CONFIRMED, text.strip(), CORE)], preprocess(text))
    assert not res.confirmed
    assert res.flags[0].reason == BlockReason.EVIDENCE_TOO_BROAD


def test_budget_and_timeline_need_real_figures_to_be_confirmed():
    text = "We have a reasonable budget and need it ASAP. Later we may spend Rs 40,000 and launch within 3 weeks."
    pre = preprocess(text)
    items = [
        wire("Budget (vague)", CONFIRMED, "a reasonable budget", BUDGET),
        wire("Deadline (vague)", CONFIRMED, "need it ASAP", TIME),
        wire("Budget (real)", CONFIRMED, "we may spend Rs 40,000", BUDGET),
        wire("Deadline (real)", CONFIRMED, "launch within 3 weeks", TIME),
    ]
    res = audit_extraction(text, items, pre)

    assert {i.label for i in res.confirmed} == {"Budget (real)", "Deadline (real)"}
    assert {i.label for i in res.unclear} == {"Budget (vague)", "Deadline (vague)"}
    reasons = {f.reason for f in res.flags if f.type == AuditFlagType.SPECIFICITY_DOWNGRADE}
    assert reasons == {BlockReason.NO_BUDGET_FIGURE, BlockReason.NO_DATE_OR_DURATION}
    vague = next(i for i in res.unclear if i.label == "Deadline (vague)")
    assert vague.evidence_span is not None  # the client did say something - keep the receipt


def test_unclear_item_with_unverifiable_quote_keeps_status_but_loses_evidence():
    pre = preprocess(BRIEF)
    res = audit_extraction(BRIEF, [wire("Brand colours", UNCLEAR, "we love teal and gold", CORE)], pre)
    [item] = res.unclear
    assert item.evidence_span is None
    assert [f.type for f in res.flags] == [AuditFlagType.UNVERIFIED_EVIDENCE_REMOVED]


def test_vague_terms_are_attached_to_items_whose_evidence_contains_them():
    pre = preprocess(BRIEF)
    res = audit_extraction(BRIEF, [wire("Visual style", UNCLEAR, "modern and clean", CORE)], pre)
    assert {t.lower() for t in res.unclear[0].vague_terms} == {"modern", "clean"}


def test_duplicate_labels_keep_the_best_verified_status():
    pre = preprocess(BRIEF)
    items = [
        wire("Payments", MISSING, "", FUNC),
        wire("Payments", CONFIRMED, "take payments through Razorpay at checkout", FUNC),
    ]
    res = audit_extraction(BRIEF, items, pre)
    assert [i.status for i in res.confirmed + res.unclear + res.missing] == [RequirementStatus.CONFIRMED]


# --------------------------------------------------------------------------------------
# Archetype gap merge
# --------------------------------------------------------------------------------------
def test_ecommerce_gaps_are_injected_even_if_gemini_noticed_nothing():
    res = run_firewall(BRIEF, [], ProjectArchetype.ECOMMERCE, preprocess(BRIEF))
    ids = {i.id for i in res.missing}
    assert "gap_inventory" in ids and "gap_product_catalog" in ids
    # the client already named Razorpay, a budget figure and a duration -> not gaps
    assert "gap_payment_gateway" not in ids
    assert "gap_budget" not in ids
    assert "gap_deadline" not in ids
    assert any(f.type == AuditFlagType.ARCHETYPE_GAP_ADDED and f.item_id == "gap_inventory" for f in res.audit_flags)
    assert all(i.status == RequirementStatus.MISSING and i.display_status == "To be confirmed" for i in res.missing)


def test_payment_gateway_gap_when_client_only_says_payments():
    text = "I want an online shop where people can buy shoes and pay online."
    res = run_firewall(text, [], ProjectArchetype.ECOMMERCE, preprocess(text))
    assert "gap_payment_gateway" in {i.id for i in res.missing}


def test_critical_gaps_sort_first():
    res = run_firewall("I want an online shop.", [], ProjectArchetype.ECOMMERCE, preprocess("I want an online shop."))
    ranks = [i.importance.value for i in res.missing]
    assert ranks == sorted(ranks, key=["critical", "standard", "minor"].index)


def test_website_gaps_cover_page_count_and_content_ownership():
    text = "I need a portfolio website for my photography."
    res = run_firewall(text, [], ProjectArchetype.INFORMATIONAL_WEBSITE, preprocess(text))
    ids = {i.id for i in res.missing}
    assert {"gap_page_count_sitemap", "gap_content_ownership", "gap_budget", "gap_deadline"} <= ids


def test_gap_is_not_duplicated_when_gemini_already_raised_it():
    text = "I want an online shop."
    items = [wire("Inventory tracking", MISSING, "", FUNC, key="inventory", reason="not mentioned")]
    res = run_firewall(text, items, ProjectArchetype.ECOMMERCE, preprocess(text))
    inventory = [i for i in res.missing if i.checklist_key == "inventory"]
    assert len(inventory) == 1 and inventory[0].label == "Inventory tracking"


def test_gap_is_not_duplicated_when_gemini_used_a_similar_label_without_a_key():
    text = "I want an online shop."
    items = [wire("Payment gateway selection", MISSING, "", FUNC)]
    res = run_firewall(text, items, ProjectArchetype.ECOMMERCE, preprocess(text))
    assert "gap_payment_gateway" not in {i.id for i in res.missing}


def test_every_confirmed_span_slices_back_to_its_quote():
    pre = preprocess(BRIEF)
    items = [
        wire("Cake store", CONFIRMED, "online store where customers can order cakes", CORE),
        wire("Razorpay", CONFIRMED, "Razorpay", FUNC),
        wire("Budget", CONFIRMED, "Our budget is Rs 50,000", BUDGET),
        wire("Deadline", CONFIRMED, "within 3 weeks", TIME),
        wire("No blog", CONFIRMED, "Please do not add a blog.", CORE),
    ]
    res = run_firewall(BRIEF, items, ProjectArchetype.ECOMMERCE, pre)
    assert len(res.confirmed) == 5
    for item in res.confirmed:
        s, e = item.evidence_span.start_char, item.evidence_span.end_char
        assert BRIEF[s:e] == item.evidence_quote == item.evidence_span.matched_text
