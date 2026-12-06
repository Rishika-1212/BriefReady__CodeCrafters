"""Readiness score: deterministic, weighted 35/25/15/15/10, explainable."""

import pytest

from briefready_ai.readiness import CATEGORY_WEIGHTS, band_for, compute_readiness
from briefready_ai.schemas import (
    Importance,
    ReadinessBand,
    RequirementCategory,
    RequirementItem,
    RequirementStatus,
)

CATS = list(RequirementCategory)


def item(cat, status, importance=Importance.STANDARD, label=None, vague=()):
    return RequirementItem(
        id=f"{cat.value}-{status.value}-{label}", label=label or f"{cat.value} {status.value}",
        description="d", category=cat, status=status, importance=importance, vague_terms=list(vague),
    )


def test_weights_are_as_specified():
    assert CATEGORY_WEIGHTS == {
        RequirementCategory.CORE_SCOPE: 0.35,
        RequirementCategory.FUNCTIONAL_TECHNICAL: 0.25,
        RequirementCategory.TIMELINE: 0.15,
        RequirementCategory.BUDGET: 0.15,
        RequirementCategory.CONTENT_ACCEPTANCE: 0.10,
    }
    assert sum(CATEGORY_WEIGHTS.values()) == pytest.approx(1.0)


def test_everything_confirmed_scores_100():
    r = compute_readiness([item(c, RequirementStatus.CONFIRMED) for c in CATS])
    assert r.total_score == 100 and r.band == ReadinessBand.READY
    assert all(c.score == 100 for c in r.categories)


def test_everything_missing_scores_0():
    r = compute_readiness([item(c, RequirementStatus.MISSING) for c in CATS])
    assert r.total_score == 0 and r.band == ReadinessBand.NOT_READY


def test_no_items_scores_0_not_100():
    r = compute_readiness([])
    assert r.total_score == 0
    assert all("Nothing captured" in c.explanation for c in r.categories)


def test_each_category_contributes_exactly_its_weight():
    for cat, weight in CATEGORY_WEIGHTS.items():
        items = [item(c, RequirementStatus.CONFIRMED if c == cat else RequirementStatus.MISSING) for c in CATS]
        r = compute_readiness(items)
        assert r.total_score == pytest.approx(weight * 100, abs=0.1), cat


def test_unclear_is_worth_forty_percent():
    r = compute_readiness([item(RequirementCategory.BUDGET, RequirementStatus.UNCLEAR)])
    budget = next(c for c in r.categories if c.category == RequirementCategory.BUDGET)
    assert budget.score == 40 and budget.points == pytest.approx(6.0)
    assert r.total_score == 6.0


def test_importance_weighting_inside_a_category():
    # critical (3) confirmed + standard (2) missing => 3/5 = 60
    items = [
        item(RequirementCategory.CORE_SCOPE, RequirementStatus.CONFIRMED, Importance.CRITICAL, "a"),
        item(RequirementCategory.CORE_SCOPE, RequirementStatus.MISSING, Importance.STANDARD, "b"),
    ]
    core = next(c for c in compute_readiness(items).categories if c.category == RequirementCategory.CORE_SCOPE)
    assert core.score == 60 and (core.confirmed_count, core.missing_count) == (1, 1)
    assert core.gaps == ["b"]


def test_confirmed_but_vague_loses_twenty_percent():
    clean = compute_readiness([item(RequirementCategory.CORE_SCOPE, RequirementStatus.CONFIRMED)])
    vague = compute_readiness([item(RequirementCategory.CORE_SCOPE, RequirementStatus.CONFIRMED, vague=["modern"])])
    c = next(c for c in vague.categories if c.category == RequirementCategory.CORE_SCOPE)
    assert clean.total_score == 35 and c.score == 80 and vague.total_score == 28
    assert "vague wording" in c.explanation


def test_critical_gaps_are_listed():
    items = [
        item(RequirementCategory.FUNCTIONAL_TECHNICAL, RequirementStatus.MISSING, Importance.CRITICAL, "Payment gateway"),
        item(RequirementCategory.FUNCTIONAL_TECHNICAL, RequirementStatus.MISSING, Importance.MINOR, "Returns"),
        item(RequirementCategory.BUDGET, RequirementStatus.UNCLEAR, Importance.CRITICAL, "Budget"),
        item(RequirementCategory.TIMELINE, RequirementStatus.CONFIRMED, Importance.CRITICAL, "Deadline"),
    ]
    assert set(compute_readiness(items).critical_gaps) == {"Payment gateway", "Budget"}


def test_score_is_monotonic_when_an_item_is_resolved():
    base = [item(c, RequirementStatus.MISSING, label=f"i{n}") for n, c in enumerate(CATS)]
    before = compute_readiness(base).total_score
    base[2] = item(CATS[2], RequirementStatus.UNCLEAR, label="i2")
    mid = compute_readiness(base).total_score
    base[2] = item(CATS[2], RequirementStatus.CONFIRMED, label="i2")
    after = compute_readiness(base).total_score
    assert before < mid < after


def test_is_deterministic_and_order_independent():
    items = [item(c, s, label=f"{c.value}{s.value}") for c in CATS for s in RequirementStatus]
    a = compute_readiness(items).model_dump()
    b = compute_readiness(list(reversed(items))).model_dump()
    assert a == b


@pytest.mark.parametrize("score,band", [
    (0, ReadinessBand.NOT_READY), (39.9, ReadinessBand.NOT_READY),
    (40, ReadinessBand.NEEDS_CLARIFICATION), (69.9, ReadinessBand.NEEDS_CLARIFICATION),
    (70, ReadinessBand.ALMOST_READY), (89.9, ReadinessBand.ALMOST_READY),
    (90, ReadinessBand.READY), (100, ReadinessBand.READY),
])
def test_bands(score, band):
    assert band_for(score) == band


def test_breakdown_points_sum_to_total():
    items = [item(c, s, label=f"{c.value}{s.value}") for c in CATS for s in (RequirementStatus.CONFIRMED, RequirementStatus.UNCLEAR)]
    r = compute_readiness(items)
    assert sum(c.points for c in r.categories) == pytest.approx(r.total_score, abs=0.1)
