"""Keep brief metadata out of milestone-ready deliverables."""
from __future__ import annotations

import re
from typing import Any


_NON_DELIVERABLE_KEYS = {
    "budget",
    "deadline",
    "milestones",
    "must_vs_nice",
    "target_audience",
    "tech_constraints",
    "success_criteria",
    "decision_maker",
    "post_launch_support",
    "product_content",
    "platform_choice",
    "regions_currency",
}
_METADATA_TITLE = re.compile(
    r"^(?:budget|deadline|timeline|tech stack|platform(?: /| )stack|technology constraints|"
    r"product content(?: ownership)?|target audience|acceptance criteria|approver / decision maker|"
    r"milestones?(?: /| )phases?|clothing business|project context|business context)$",
    re.IGNORECASE,
)


def is_milestone_deliverable(item: dict[str, Any]) -> bool:
    """Return false for confirmed facts/constraints that are not project outputs."""
    key = str(item.get("checklist_key") or item.get("key") or "").strip().lower()
    category = str(item.get("category") or "").strip().lower()
    title = str(item.get("title") or item.get("text") or item.get("label") or "").strip()
    if key in _NON_DELIVERABLE_KEYS or category in {"budget", "timeline"}:
        return False
    return not _METADATA_TITLE.fullmatch(title)


def clean_deliverables(
    items: list[dict[str, Any]], deliverables: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Drop auto-generated milestones backed only by metadata items; preserve manual entries."""
    by_id = {str(item.get("id")): item for item in items if item.get("id") is not None}
    kept: list[dict[str, Any]] = []
    for deliverable in deliverables:
        source_id = deliverable.get("source_item_id")
        source = by_id.get(str(source_id)) if source_id is not None else None
        if source is not None and not deliverable.get("is_change_request") and not is_milestone_deliverable(source):
            continue
        kept.append(deliverable)
    return kept
