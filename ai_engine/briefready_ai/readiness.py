"""Deterministic, explainable Clarification Readiness Score (0-100).

No LLM involved. The score is a pure function of the *post-firewall* requirement items:

    category_score = 100 * sum(credit_i * weight_i) / sum(weight_i)          (per category)
    total          = sum(category_weight * category_score)

* ``credit``: confirmed = 1.0, unclear = 0.4, missing = 0.0. A confirmed item whose evidence
  still contains vague wording ("modern", "fast" ...) earns 0.8 instead of 1.0.
* ``weight``: critical = 3, standard = 2, minor = 1 (taken from the archetype checklist).
* Category weights: Core Scope & Deliverables 35 %, Functional & Technical 25 %,
  Timeline 15 %, Budget 15 %, Content / Acceptance 10 %.

A category with no items at all scores 0: "nothing is known" must not look like "ready".
Every category carries a human-readable explanation and the list of gaps dragging it down.
"""

from __future__ import annotations

from typing import Iterable

from .schemas import (
    CategoryScore,
    Importance,
    ReadinessBand,
    ReadinessBreakdown,
    RequirementCategory,
    RequirementItem,
    RequirementStatus,
)

CATEGORY_WEIGHTS: dict[RequirementCategory, float] = {
    RequirementCategory.CORE_SCOPE: 0.35,
    RequirementCategory.FUNCTIONAL_TECHNICAL: 0.25,
    RequirementCategory.TIMELINE: 0.15,
    RequirementCategory.BUDGET: 0.15,
    RequirementCategory.CONTENT_ACCEPTANCE: 0.10,
}
CATEGORY_LABELS: dict[RequirementCategory, str] = {
    RequirementCategory.CORE_SCOPE: "Core Scope & Deliverables",
    RequirementCategory.FUNCTIONAL_TECHNICAL: "Functional & Technical Specs",
    RequirementCategory.TIMELINE: "Timeline & Deadlines",
    RequirementCategory.BUDGET: "Budget",
    RequirementCategory.CONTENT_ACCEPTANCE: "Content & Acceptance Criteria",
}
STATUS_CREDIT: dict[RequirementStatus, float] = {
    RequirementStatus.CONFIRMED: 1.0,
    RequirementStatus.UNCLEAR: 0.4,
    RequirementStatus.MISSING: 0.0,
}
IMPORTANCE_WEIGHT: dict[Importance, int] = {Importance.CRITICAL: 3, Importance.STANDARD: 2, Importance.MINOR: 1}
VAGUE_CONFIRMED_FACTOR = 0.8

assert abs(sum(CATEGORY_WEIGHTS.values()) - 1.0) < 1e-9, "category weights must sum to 1.0"


def band_for(score: float) -> ReadinessBand:
    if score >= 90:
        return ReadinessBand.READY
    if score >= 70:
        return ReadinessBand.ALMOST_READY
    if score >= 40:
        return ReadinessBand.NEEDS_CLARIFICATION
    return ReadinessBand.NOT_READY


def _credit(item: RequirementItem) -> float:
    credit = STATUS_CREDIT[item.status]
    if item.status == RequirementStatus.CONFIRMED and item.vague_terms:
        credit *= VAGUE_CONFIRMED_FACTOR
    return credit


def compute_readiness(items: Iterable[RequirementItem]) -> ReadinessBreakdown:
    """Score the brief. ``items`` is confirmed + unclear + missing, after the firewall and gap merge."""
    items = list(items)
    categories: list[CategoryScore] = []
    total = 0.0

    for category, weight in CATEGORY_WEIGHTS.items():
        bucket = [i for i in items if i.category == category]
        denom = sum(IMPORTANCE_WEIGHT[i.importance] for i in bucket)
        earned = sum(IMPORTANCE_WEIGHT[i.importance] * _credit(i) for i in bucket)
        score = round(100.0 * earned / denom, 1) if denom else 0.0

        counts = {s: sum(1 for i in bucket if i.status == s) for s in RequirementStatus}
        gaps = [
            i.label
            for i in sorted(
                (i for i in bucket if i.status != RequirementStatus.CONFIRMED),
                key=lambda i: (-IMPORTANCE_WEIGHT[i.importance], i.status == RequirementStatus.UNCLEAR),
            )
        ]
        vague_n = sum(1 for i in bucket if i.status == RequirementStatus.CONFIRMED and i.vague_terms)

        if not bucket:
            explanation = "Nothing captured for this category yet."
        else:
            explanation = (
                f"{counts[RequirementStatus.CONFIRMED]} confirmed, {counts[RequirementStatus.UNCLEAR]} unclear, "
                f"{counts[RequirementStatus.MISSING]} missing. Confirmed = full credit, unclear = 40%, missing = 0%; "
                "critical items count 3x, standard 2x, minor 1x."
            )
            if vague_n:
                explanation += f" {vague_n} confirmed item(s) still use vague wording (20% credit withheld)."

        points = round(weight * score, 2)
        total += weight * score
        categories.append(CategoryScore(
            category=category, label=CATEGORY_LABELS[category], weight=weight, score=score, points=points,
            confirmed_count=counts[RequirementStatus.CONFIRMED], unclear_count=counts[RequirementStatus.UNCLEAR],
            missing_count=counts[RequirementStatus.MISSING], explanation=explanation, gaps=gaps,
        ))

    total = round(total, 1)
    critical_gaps = [
        i.label for i in items if i.importance == Importance.CRITICAL and i.status != RequirementStatus.CONFIRMED
    ]
    return ReadinessBreakdown(total_score=total, band=band_for(total), categories=categories, critical_gaps=critical_gaps)
