from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


class WarningCreate(BaseModel):
    """Issue a warning. The sender is always the authenticated admin; the recipient is validated against the report."""
    report_id: UUID | None = None
    dispute_id: UUID | None = None
    user_id: UUID = Field(description="Must be the reported user of the selected report / dispute")
    title: str = Field(max_length=300)
    message: str = Field(max_length=5000)
    admin_note: str | None = Field(default=None, max_length=5000)

    @model_validator(mode="after")
    def _check(self) -> "WarningCreate":
        if (self.report_id is None) == (self.dispute_id is None):
            raise ValueError("Select exactly one report or dispute")
        self.title = self.title.strip()
        self.message = self.message.strip()
        self.admin_note = (self.admin_note or "").strip() or None
        if not 3 <= len(self.title) <= 120:
            raise ValueError("The title must be 3 to 120 characters")
        if not 20 <= len(self.message) <= 2000:
            raise ValueError("The message must be 20 to 2000 characters")
        if self.admin_note and len(self.admin_note) > 2000:
            raise ValueError("The internal note must be at most 2000 characters")
        return self


class WarningOut(BaseModel):
    """What the RECIPIENT sees. Never the internal admin note, the issuing admin or the reporter."""
    id: UUID
    title: str
    message: str
    is_read: bool
    created_at: datetime
    read_at: datetime | None = None
    reference: str | None = Field(default=None, description="Short reference of the related report / dispute")
    ticket_id: UUID | None = None
    ticket_title: str | None = None


class AdminWarningOut(BaseModel):
    id: UUID
    user_id: UUID
    user_name: str | None = None
    user_role: str | None = None
    report_id: UUID | None = None
    dispute_id: UUID | None = None
    source_kind: str | None = Field(default=None, description="'general' report, 'project' dispute or None if it was deleted")
    ticket_id: UUID | None = None
    ticket_title: str | None = None
    issued_by: UUID | None = None
    issued_by_name: str | None = None
    title: str
    message: str
    admin_note: str | None = None
    is_read: bool
    created_at: datetime
    read_at: datetime | None = None
