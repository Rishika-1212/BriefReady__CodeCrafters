"""Pure planner logic for the freelancer workflow (no database or network)."""
from datetime import date

from app.modules.plans import planner

BRIEF = {
    "items": [
        {"id": "i1", "title": "User login", "status": "confirmed", "effort": 2},
        {"id": "i2", "title": "Product catalogue", "status": "confirmed", "effort": 3},
        {"id": "i3", "title": "Payments", "status": "tbc", "ui_status": "unclear", "question": "Which gateway?"},
        {"id": "i4", "title": "Hosting", "status": "tbc", "ui_status": "missing"},
    ],
    "deliverables": [
        {"id": "d1", "title": "Login and accounts", "source_item_id": "i1"},
        {"id": "d2", "title": "Catalogue and search", "source_item_id": "i2"},
    ],
    "original_text": "Build a shop with React and Node. Payments by Razorpay, email receipts.",
}
START = date(2026, 1, 1)


def test_summary_counts_items_by_status():
    s = planner.build_summary(BRIEF, "Shop")
    assert (len(s["confirmed"]), len(s["unclear"]), len(s["missing"]), len(s["deliverables"])) == (2, 1, 1, 2)
    assert planner.unresolved_count(s) == 2


def test_plan_has_month_dates_milestones_and_cost():
    plan = planner.generate_plan(BRIEF, start=START)
    months = plan["months"]
    assert months[0]["start_date"] == "2026-01-01" and months[0]["end_date"] == "2026-01-30"
    titles = [t["title"] for m in months for t in m["tasks"]]
    assert "Login and accounts" in titles and any(t.startswith("QA") for t in titles)
    assert any(x["title"] == "Final handover" for x in months[-1]["milestones"])
    for m in months:
        for ms in m["milestones"]:
            assert m["start_date"] <= ms["due_date"] <= m["end_date"]
    assert plan["cost"]["total"] > 0 and plan["cost"]["total"] % 500 == 0


def test_timeline_sets_month_count():
    assert len(planner.generate_plan(BRIEF, timeline_days=60, start=START)["months"]) == 2
    assert len(planner.generate_plan(BRIEF, timeline_days=1000, start=START)["months"]) <= planner.MAX_MONTHS


def test_cost_adds_buffer_for_unresolved_items_capped_at_25_percent():
    months = planner.generate_plan(BRIEF, start=START)["months"]
    base = planner.estimate_cost(months, 0)
    assert base["contingency"] == 0
    two = planner.estimate_cost(months, 2)
    assert two["contingency_pct"] == 10 and two["total"] >= base["total"]
    assert planner.estimate_cost(months, 99)["contingency_pct"] == 25


def test_editing_a_task_is_detected_and_reestimated():
    gen = planner.generate_plan(BRIEF, start=START)
    baseline = {"months": planner.baseline_of(gen["months"])}
    assert not planner.plan_differs(gen["months"], baseline)
    gen["months"][0]["tasks"][0]["hours"] += 10
    assert planner.plan_differs(gen["months"], baseline)
    assert planner.estimate_cost(gen["months"], 0)["hours"] == gen["cost"]["hours"] + 10


def test_normalize_reflows_dates_after_removing_a_month():
    months = planner.generate_plan(BRIEF, timeline_days=90, start=START)["months"]
    assert len(months) >= 2
    out = planner.normalize_months(months[1:])
    assert [m["month"] for m in out] == list(range(1, len(out) + 1))
    assert out[0]["start_date"] == months[1]["start_date"]


def test_assets_have_two_diagrams_prompt_and_prototype():
    months = planner.generate_plan(BRIEF, start=START)["months"]
    assets = planner.build_assets(BRIEF, "Shop", months)
    assert [d["id"] for d in assets["diagrams"]] == ["architecture", "roadmap"]
    labels = {n["label"] for n in assets["diagrams"][0]["nodes"]}
    assert {"React", "Node.js", "Payment gateway", "Email service"} <= labels
    for d in assets["diagrams"]:
        ids = {n["id"] for n in d["nodes"]}
        assert all(e["from"] in ids and e["to"] in ids for e in d["edges"])
    assert "User login" in assets["prompt"]["text"] and "Payments" in assets["prompt"]["text"]
    assert assets["prototype"]["screens"]


def test_prompt_improver_fixes_typos_and_weak_prompts():
    base = "BASE CONTEXT"
    res = planner.improve_prompt("make a  dashbord with ligin and paymnet", base)
    assert "dashboard" in res["text"] and "login" in res["text"] and "payment" in res["text"]
    assert "BASE CONTEXT" in res["text"]  # short prompt gets the plan context
    assert any("spelling" in c for c in res["changes"])


def test_prompt_improver_leaves_a_good_prompt_alone():
    good = "Act as a senior engineer. " + "Build the requirements and deliverables carefully. " * 6 + "Output: tested code."
    res = planner.improve_prompt(good, "BASE")
    assert "BASE" not in res["text"]
    assert res["changes"] == ["Prompt was already clear. No changes needed"]
