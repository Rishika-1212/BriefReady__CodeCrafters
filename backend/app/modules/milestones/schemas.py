from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, HttpUrl

MilestoneStatus = Literal["pending", "in_progress", "submitted", "accepted", "revision_requested"]


class MilestoneCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    due_date: date | None = None


class MilestoneOut(BaseModel):
    id: UUID
    server_id: UUID
    brief_item_id: str | None = None
    title: str
    description: str = ""
    position: int
    status: MilestoneStatus
    due_date: date | None = None
    submission_note: str | None = None
    submission_url: str | None = None
    revision_note: str | None = None
    revision_count: int = 0
    max_revisions: int = 2
    is_change_request: bool = False
    started_at: datetime | None = None
    submitted_at: datetime | None = None
    auto_accept_at: datetime | None = None
    accepted_at: datetime | None = None
    auto_accepted: bool = False
    created_at: datetime


class SubmitMilestoneRequest(BaseModel):
    note: str = Field(min_length=1, max_length=5000, description="What was delivered")
    url: HttpUrl | None = None


class ReviewMilestoneRequest(BaseModel):
    action: Literal["accept", "request_revision"]
    note: str | None = Field(default=None, max_length=2000)
