"""Scope detector: findings are only kept if their chat quote survives the firewall verifier."""

import pytest
from helpers import FakeGemini, finding

from briefready_ai.scope_detector import build_chat_log, detect_scope_changes
from briefready_ai.schemas import (
    AuditFlagType,
    BlockReason,
    ChatMessage,
    Importance,
    RequirementCategory,
    RequirementItem,
    RequirementStatus,
    ScopeChangeType,
    ScopeFindingKind as K,
)


def req(id_, label, status):
    return RequirementItem(
        id=id_, label=label, description=label, category=RequirementCategory.CORE_SCOPE,
        status=status, importance=Importance.STANDARD,
    )


CONFIRMED = [req("req_checkout", "Razorpay checkout", RequirementStatus.CONFIRMED),
             req("req_blog", "Blog section", RequirementStatus.CONFIRMED)]
OPEN = [req("req_inventory", "Inventory management", RequirementStatus.UNCLEAR)]

MESSAGES = [
    ChatMessage(sender="freelancer", text="Great, starting on the store this week."),
    ChatMessage(sender="client", text="Thanks! Also, can you add a loyalty points system for repeat buyers?"),
    ChatMessage(sender="client", text="And yes, we will track stock for about 40 products."),
    ChatMessage(sender="client", text="Actually let's drop the blog, we don't need it."),
]


def run(findings, messages=MESSAGES, new_start=1, **kw):
    return detect_scope_changes(CONFIRMED, OPEN, messages, gemini=FakeGemini(scope_findings=findings),
                                new_message_start=new_start, **kw)


def test_chat_log_spans_index_each_message_exactly():
    log, spans = build_chat_log(MESSAGES)
    for m, (s, e) in zip(MESSAGES, spans):
        assert log[s:e] == m.text


def test_verified_addition_gets_exact_offsets_in_the_chat_log():
    quote = "add a loyalty points system for repeat buyers"
    res = run([finding(K.NEW_SCOPE, quote)])
    [flag] = res.scope_flags
    assert flag.change_type == ScopeChangeType.ADDITION
    assert flag.related_item_id is None
    assert res.chat_log_text[flag.trigger_span.start_char:flag.trigger_span.end_char] == quote
    assert flag.message_index == 1 and flag.sender == "client"
    assert not res.audit_flags


def test_hallucinated_trigger_is_discarded_and_logged():
    res = run([finding(K.NEW_SCOPE, "please add a mobile app for iOS and Android")])
    assert res.scope_flags == []
    [a] = res.audit_flags
    assert a.type == AuditFlagType.SCOPE_FLAG_DISCARDED and a.reason == BlockReason.QUOTE_NOT_FOUND
    assert a.claimed_quote == "please add a mobile app for iOS and Android"


def test_resolving_an_open_item_is_not_a_scope_change():
    res = run([finding(K.RESOLVES_TBC, "we will track stock for about 40 products", target="req_inventory")])
    assert res.scope_flags == []
    [r] = res.resolutions
    assert r.item_id == "req_inventory" and r.message_index == 2
    assert res.chat_log_text[r.quote_span.start_char:r.quote_span.end_char] == r.quote


def test_removal_and_modification_must_target_an_agreed_item():
    res = run([
        finding(K.REMOVES_AGREED_SCOPE, "let's drop the blog", target="req_blog"),
        finding(K.MODIFIES_AGREED_SCOPE, "we will track stock", target="req_checkout"),
    ])
    assert {f.change_type for f in res.scope_flags} == {ScopeChangeType.REMOVAL, ScopeChangeType.MODIFICATION}
    removal = next(f for f in res.scope_flags if f.change_type == ScopeChangeType.REMOVAL)
    assert removal.related_item_id == "req_blog" and removal.message_index == 3


def test_unknown_target_is_discarded():
    res = run([
        finding(K.REMOVES_AGREED_SCOPE, "let's drop the blog", target="req_does_not_exist"),
        finding(K.RESOLVES_TBC, "we will track stock", target="req_checkout"),  # confirmed, not open
    ])
    assert res.scope_flags == [] and res.resolutions == []
    assert [a.reason for a in res.audit_flags] == [BlockReason.UNKNOWN_TARGET] * 2


def test_new_scope_ignores_any_target_the_model_supplies():
    res = run([finding(K.NEW_SCOPE, "add a loyalty points system", target="req_blog")])
    assert res.scope_flags[0].related_item_id is None


def test_old_context_messages_are_never_flagged():
    res = run([finding(K.NEW_SCOPE, "starting on the store this week")], new_start=1)
    assert res.scope_flags == []
    assert res.audit_flags[0].reason == BlockReason.STALE_MESSAGE


def test_quote_spanning_two_messages_is_discarded():
    quote = "repeat buyers?\nAnd yes, we will track"
    res = run([finding(K.NEW_SCOPE, quote)])
    assert res.scope_flags == []
    assert res.audit_flags[0].reason == BlockReason.CROSSES_MESSAGE_BOUNDARY


def test_low_confidence_is_discarded():
    res = run([finding(K.NEW_SCOPE, "add a loyalty points system", confidence=0.3)])
    assert res.scope_flags == [] and res.audit_flags[0].reason == BlockReason.LOW_CONFIDENCE


def test_fuzzy_quote_still_verified_with_real_offsets():
    res = run([finding(K.NEW_SCOPE, "can you add a loyalty point system for repeat buyer")])
    [flag] = res.scope_flags
    assert flag.trigger_span.match_type.value in {"fuzzy", "normalized"}
    assert res.chat_log_text[flag.trigger_span.start_char:flag.trigger_span.end_char] == flag.trigger_quote


def test_overlapping_flags_in_one_message_are_deduplicated():
    res = run([
        finding(K.NEW_SCOPE, "add a loyalty points system", confidence=0.7),
        finding(K.NEW_SCOPE, "add a loyalty points system for repeat buyers", confidence=0.95),
    ])
    assert len(res.scope_flags) == 1 and res.scope_flags[0].confidence == 0.95


def test_gemini_failure_degrades_without_raising():
    res = detect_scope_changes(CONFIRMED, OPEN, MESSAGES, gemini=FakeGemini(error="quota exceeded"), new_message_start=1)
    assert res.degraded and res.scope_flags == []
    assert res.audit_flags[0].type == AuditFlagType.LLM_UNAVAILABLE


def test_no_new_messages_skips_the_llm_entirely():
    class Boom(FakeGemini):
        def analyze_scope(self, *a, **k):  # pragma: no cover - must not be called
            raise AssertionError("should not be called")

    res = detect_scope_changes(CONFIRMED, OPEN, MESSAGES, gemini=Boom(), new_message_start=len(MESSAGES))
    assert res.scope_flags == [] and not res.degraded
