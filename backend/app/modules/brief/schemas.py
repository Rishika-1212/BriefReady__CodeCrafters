from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ItemStatus = Literal["confirmed", "tbc", "change_request"]
_TBC_ALIASES = {"tbc", "unclear", "open", "missing", "to_be_confirmed", "to be confirmed", "pending"}
_CONFIRMED_ALIASES = {"confirmed", "clear", "explicit", "agreed"}


class BriefItem(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str = ""
    text: str = Field(min_length=1, max_length=2000)
    status: ItemStatus = "tbc"
    category: str | None = None
    source_quote: str | None = None

    @field_validator("status", mode="before")
    @classmethod
    def _coerce_status(cls, v: Any) -> Any:
        s = str(v or "tbc").strip().lower()
        if s in _TBC_ALIASES:
            return "tbc"
        if s in _CONFIRMED_ALIASES:
            return "confirmed"
        return s


class BriefDocument(BaseModel):
    """The structured brief. Extra keys from the AI engine are preserved."""
    model_config = ConfigDict(extra="allow")
    title: str = Field(default="Untitled project", max_length=200)
    summary: str = Field(default="", max_length=4000)
    items: list[BriefItem] = Field(default_factory=list, max_length=200)
    deliverables: list[dict[str, Any]] = Field(default_factory=list)
    questions: list[str] = Field(default_factory=list, max_length=100)
    skills: list[str] = Field(default_factory=list, max_length=50)
    budget_min: float | None = None
    budget_max: float | None = None
    deadline: str | None = None
    readiness_score: int = Field(default=0, ge=0, le=100)


class BriefAnalyzeRequest(BaseModel):
    raw_request: str | None = Field(default=None, min_length=10, max_length=10000)
    text: str | None = Field(default=None, min_length=10, max_length=10000)
    client_reply: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def _resolve_text(self) -> "BriefAnalyzeRequest":
        val = self.raw_request or self.text
        if not val or len(val.strip()) < 10:
            raise ValueError("Provide raw_request or text (at least 10 characters)")
        self.raw_request = val.strip()
        return self


class BriefUpdateReplyRequest(BaseModel):
    raw_request: str = Field(min_length=10, max_length=10000)
    client_reply: str = Field(min_length=1, max_length=10000)
    previous_brief: BriefDocument | None = Field(default=None)


class BriefReplyInput(BaseModel):
    text: str = Field(min_length=1, max_length=10000)


class BriefPatchRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    deliverables: list[dict[str, Any]] | None = None


class BriefResponse(BaseModel):
    brief: BriefDocument
    cached: bool = Field(description="True when served from the SHA-256 cache (no AI call made)")
    input_hash: str


class BriefOut(BaseModel):
    """Persisted brief record aligned with the frontend `Brief` interface."""
    id: UUID
    owner_id: UUID
    title: str
    original_text: str
    replies: list[dict[str, Any]] = Field(default_factory=list)
    items: list[dict[str, Any]] = Field(default_factory=list)
    deliverables: list[dict[str, Any]] = Field(default_factory=list)
    change_requests: list[dict[str, Any]] = Field(default_factory=list)
    questions: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    summary: str = ""
    budget_min: float | None = None
    budget_max: float | None = None
    deadline: str | None = None
    readiness_score: int = 0
    tbc_count: int = 0
    tbc_factor: float = 0.0
    status: str = "analysed"
    ticket_id: UUID | None = None
    vague_flags: list[dict[str, Any]] = Field(default_factory=list)
    audit_flags: list[dict[str, Any]] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
