from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

ReportStatus = Literal["open", "under_review", "resolved", "dismissed"]


class PersonOption(BaseModel):
    id: UUID
    name: str
    role: Literal["client", "freelancer"]
    email_hint: str | None = Field(default=None, description="Masked email, e.g. p***@example.com")


class ProjectOption(BaseModel):
    id: UUID
    title: str
    status: str
    counterpart_id: UUID | None = None
    counterpart_name: str | None = None


class ReportCreate(BaseModel):
    target_type: Literal["user", "admin"]
    reported_user_id: UUID | None = None
    ticket_id: UUID | None = None
    reason: str = Field(max_length=4000)

    @model_validator(mode="after")
    def _check(self) -> "ReportCreate":
        self.reason = self.reason.strip()
        if not 20 <= len(self.reason) <= 2000:
            raise ValueError("Describe the issue in 20 to 2000 characters")
        if self.target_type == "user" and self.reported_user_id is None:
            raise ValueError("Select the person you are reporting")
        if self.target_type == "admin" and self.reported_user_id is not None:
            raise ValueError("A report to the admin team can't name a user")
        return self


class ReportOut(BaseModel):
    """What the reporter sees about their own report (never admin_notes)."""
    id: UUID
    reported_target: Literal["user", "admin"]
    reported_user_id: UUID | None = None
    reported_name: str | None = None
    reported_role: str | None = None
    ticket_id: UUID | None = None
    ticket_title: str | None = None
    reason: str
    status: ReportStatus
    created_at: datetime


class AdminDisputeItem(BaseModel):
    """One row of the admin dispute queue: a project dispute (`kind='project'`) or a general report (`kind='general'`).

    The first block mirrors the existing `DisputeOut`, so the original admin UI keeps working unchanged.
    """
    id: UUID
    kind: Literal["project", "general"] = "project"
    ticket_id: UUID | None = None
    server_id: UUID | None = None
    ticket_title: str | None = None
    raised_by: UUID | None = None
    reason: str
    status: ReportStatus
    resolution: Literal["resume", "complete", "cancel"] | None = None
    resolution_note: str | None = None
    resolved_by: UUID | None = None
    resolved_at: datetime | None = None
    created_at: datetime
    # who / whom (filled for both kinds; `reported_*` is None for reports addressed to the admin team)
    reporter_name: str | None = None
    reporter_role: str | None = None
    reported_target: Literal["user", "admin"] | None = None
    reported_user_id: UUID | None = None
    reported_name: str | None = None
    reported_role: str | None = None
    admin_notes: str | None = None


class ReportReview(BaseModel):
    status: Literal["under_review", "resolved", "dismissed"] | None = None
    admin_notes: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def _something(self) -> "ReportReview":
        if self.status is None and self.admin_notes is None:
            raise ValueError("Provide a status and/or admin notes")
        return self
