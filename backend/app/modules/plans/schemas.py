from __future__ import annotations

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.core.types import PositiveMoney


class PlanTaskIn(BaseModel):
    id: str = ""
    title: str = Field(min_length=1, max_length=200)
    hours: int = Field(ge=1, le=2000)


class PlanMilestoneIn(BaseModel):
    id: str = ""
    title: str = Field(min_length=1, max_length=200)
    due_date: date
    deliverable_id: str | None = None


class PlanMonthIn(BaseModel):
    month: int = Field(ge=1, le=12)
    title: str = Field(min_length=1, max_length=120)
    focus: str = Field(default="", max_length=200)
    start_date: str = ""
    end_date: str = ""
    tasks: list[PlanTaskIn] = Field(min_length=1, max_length=40)
    milestones: list[PlanMilestoneIn] = Field(default_factory=list, max_length=40)


class PlanSaveRequest(BaseModel):
    months: list[PlanMonthIn] = Field(min_length=1, max_length=12)
    final_cost: PositiveMoney | None = None
    plan_note: str = Field(default="", max_length=3000)
    cost_note: str = Field(default="", max_length=3000)


class PlanRespondRequest(BaseModel):
    action: Literal["accept", "request_changes"]
    feedback: str = Field(default="", max_length=3000)


class PromptImproveRequest(BaseModel):
    text: str = Field(min_length=3, max_length=20000)


class CollaboratorAdd(BaseModel):
    freelancer_id: UUID
