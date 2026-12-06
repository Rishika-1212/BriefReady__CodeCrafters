from uuid import uuid4

from app.modules.servers.service import append_change_request
from app.worker.jobs.scope_check import quote_is_verbatim, split_brief_items, verify_findings

MSGS = {
    "m1": "Also could you add a mobile app version with\npush notifications?",
    "m2": "Let's use Stripe for payments, that settles the open question.",
    "m3": "Looks good, thanks!",
}


def f(**kw):
    base = {"message_id": "m1", "quote": "add a mobile app version with push notifications", "reason": "new platform",
            "proposed_item": "Mobile app with push notifications", "resolves_tbc_item_id": None, "adds_new_scope": True}
    return {**base, **kw}


def test_quote_must_be_verbatim():
    assert quote_is_verbatim("add a mobile app version", MSGS["m1"])
    assert quote_is_verbatim("add a mobile app version with push notifications", MSGS["m1"])   # newline/whitespace tolerant
    assert not quote_is_verbatim("add an iOS app", MSGS["m1"])
    assert not quote_is_verbatim("ADD A MOBILE APP VERSION", MSGS["m1"])                          # case-sensitive: must be exact
    assert not quote_is_verbatim("ok", "ok thanks")                                              # too short to be evidence
    assert not quote_is_verbatim(None, MSGS["m1"]) and not quote_is_verbatim(123, MSGS["m1"])


def test_valid_finding_is_kept_and_normalised():
    out = verify_findings([f()], MSGS, set(), set())
    assert len(out) == 1 and out[0]["message_id"] == "m1"
    assert out[0]["quote"] == "add a mobile app version with push notifications"


def test_fabricated_quote_is_dropped():
    assert verify_findings([f(quote="build me an Android app")], MSGS, set(), set()) == []


def test_unknown_message_and_malformed_findings_dropped():
    assert verify_findings([f(message_id="zzz"), "junk", None, 5, {}], MSGS, set(), set()) == []


def test_tbc_resolution_without_new_scope_is_ignored():
    finding = f(message_id="m2", quote="use Stripe for payments", proposed_item="Stripe payments", resolves_tbc_item_id="i2", adds_new_scope=False)
    assert verify_findings([finding], MSGS, {"i2"}, set()) == []


def test_tbc_resolution_that_also_adds_new_scope_is_kept():
    finding = f(message_id="m2", quote="use Stripe for payments", proposed_item="Stripe payments plus invoicing", resolves_tbc_item_id="i2", adds_new_scope=True)
    out = verify_findings([finding], MSGS, {"i2"}, set())
    assert len(out) == 1 and out[0]["resolves_tbc_item_id"] == "i2"


def test_missing_adds_new_scope_defaults_by_resolution():
    only_resolves = f(message_id="m2", quote="use Stripe for payments", resolves_tbc_item_id="i2")
    only_resolves.pop("adds_new_scope")
    assert verify_findings([only_resolves], MSGS, {"i2"}, set()) == []
    plain = f(); plain.pop("adds_new_scope")
    assert len(verify_findings([plain], MSGS, set(), set())) == 1


def test_explicit_not_new_scope_is_ignored():
    assert verify_findings([f(adds_new_scope=False)], MSGS, set(), set()) == []


def test_unknown_tbc_reference_is_unlinked_not_trusted():
    out = verify_findings([f(resolves_tbc_item_id="nope")], MSGS, {"i2"}, set())
    assert out[0]["resolves_tbc_item_id"] is None


def test_already_flagged_messages_and_duplicates_skipped():
    assert verify_findings([f()], MSGS, set(), {"m1"}) == []
    assert len(verify_findings([f(), f(proposed_item="dup")], MSGS, set(), set())) == 1


def test_empty_proposal_dropped_and_flag_cap():
    assert verify_findings([f(proposed_item="   ")], MSGS, set(), set()) == []
    many = {f"m{i}": f"please also add feature number {i} to the product" for i in range(10)}
    fs = [f(message_id=k, quote=f"add feature number {k[1:]}") for k in many]
    assert len(verify_findings(fs, many, set(), set(), max_flags=3)) == 3


def test_split_brief_items_treats_change_requests_as_confirmed():
    brief = {"items": [{"id": "i1", "text": "A", "status": "confirmed"}, {"id": "i2", "text": "B", "status": "tbc"},
                       {"id": "cr1", "text": "C", "status": "change_request"}]}
    confirmed, tbc = split_brief_items(brief)
    assert [i["id"] for i in confirmed] == ["i1", "cr1"] and [i["id"] for i in tbc] == ["i2"]


def test_append_change_request_assigns_unique_ids_in_place():
    brief = {"items": [{"id": "i1", "text": "A", "status": "confirmed"}, {"id": "cr1", "text": "X", "status": "change_request"}]}
    flag_id, user = uuid4(), uuid4()
    item = append_change_request(brief, "Mobile app", {"quote": "q", "source_message_id": "m1"}, flag_id, user)
    assert item["id"] == "cr2" and item["status"] == "change_request" and brief["items"][-1] is item
    assert item["scope_flag_id"] == str(flag_id) and item["source_quote"] == "q"
    assert append_change_request(brief, "Another", {}, flag_id, user)["id"] == "cr3"
