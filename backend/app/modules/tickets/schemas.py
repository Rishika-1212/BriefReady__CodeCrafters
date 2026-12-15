from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from app.core.types import Money, NonNegativeMoney, PositiveMoney, Skills
from app.modules.brief.schemas import BriefDocument
from app.modules.search.schemas import RankedFreelancer


class TicketStatus(StrEnum):
    DRAFT = "draft"
    OPEN = "open"
    ASSIGNED = "assigned"
    IN_PROGRESS = "in_progress"
    DELIVERED = "delivered"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    DISPUTED = "disputed"


class TicketCreate(BaseModel):
    brief_id: UUID | None = None
    title: str | None = Field(default=None, min_length=3, max_length=200)
    brief: BriefDocument | None = Field(default=None, description="Verified brief (if brief_id is not passed)")
    readiness_score: int | None = Field(default=None, ge=0, le=100)
    skills: Skills
    budget_min: NonNegativeMoney
    budget_max: PositiveMoney
    deadline: date | None = None
    publish: bool = False

    @field_validator("title")
    @classmethod
    def _strip(cls, v: str | None) -> str | None:
        return v.strip() if v is not None else None

    @model_validator(mode="after")
    def _validate(self) -> "TicketCreate":
        if not self.skills:
            raise ValueError("At least one skill is required")
        if self.budget_max < self.budget_min:
            raise ValueError("budget_max must be >= budget_min")
        if self.brief_id is None:
            if not self.title or not self.brief or self.readiness_score is None:
                raise ValueError("Provide either `brief_id` or (`title`, `brief`, `readiness_score`)")
            if not self.brief.items:
                raise ValueError("The verified brief must contain at least one item")
        if self.deadline and self.deadline < date.today():
            raise ValueError("deadline cannot be in the past")
        return self


class ItemCountsOut(BaseModel):
    confirmed: int = 0
    unclear: int = 0
    missing: int = 0


class TicketOut(BaseModel):
    id: UUID
    owner_id: UUID
    brief_id: UUID | None = None
    title: str
    brief: dict[str, Any]
    readiness_score: int
    tbc_count: int = 0
    tbc_factor: float = 0.0
    counts: ItemCountsOut = Field(default_factory=ItemCountsOut)
    skills: list[str]
    budget_min: Money
    budget_max: Money
    deadline: date | None
    status: TicketStatus
    assigned_freelancer_id: UUID | None = None
    agreed_price: Money | None = None
    client_name: str | None = None
    server_id: UUID | None = None
    published_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    proposal_count: int | None = None
    my_proposal: ProposalOut | None = None


class PendingConfirmationProposalSummary(BaseModel):
    id: UUID
    ticket_id: UUID
    freelancer_id: UUID
    freelancer_name: str | None = None
    price: Money
    timeline_days: int
    status: str
    confirmation_expires_at: datetime | None = None


class TicketSummary(BaseModel):
    id: UUID
    owner_id: UUID
    brief_id: UUID | None = None
    title: str
    summary: str = ""
    readiness_score: int
    tbc_count: int = 0
    tbc_factor: float = 0.0
    counts: ItemCountsOut = Field(default_factory=ItemCountsOut)
    skills: list[str]
    budget_min: Money
    budget_max: Money
    deadline: date | None
    status: TicketStatus
    client_name: str | None = None
    server_id: UUID | None = None
    proposal_count: int = 0
    pending_confirmation_proposal: PendingConfirmationProposalSummary | None = None
    published_at: datetime | None = None
    created_at: datetime


class TicketListResponse(BaseModel):
    items: list[TicketSummary]
    total: int
    limit: int
    offset: int


class TicketTransitionRequest(BaseModel):
    to: TicketStatus
    reason: str | None = Field(default=None, max_length=1000)


class TicketMatchesResponse(BaseModel):
    ticket: TicketOut
    matches: list[RankedFreelancer]
    candidates_considered: int
    hard_match_count: int
    fallback_used: bool


class InviteFreelancerRequest(BaseModel):
    freelancer_id: UUID


# ----------------------------------------------------------------------------- proposals & copilot
class ProposalDraftResponse(BaseModel):
    suggested_price: Money
    suggested_timeline_days: int
    proposal_note: str
    confirmed_scope_summary: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    tbc_items: list[str] = Field(default_factory=list)
    tbc_factor: float = 0.0
    degraded: bool = False


class ProposalCreate(BaseModel):
    price: PositiveMoney
    timeline_days: int = Field(ge=1, le=730)
    note: str = Field(default="", max_length=5000)
    assumptions: list[str] = Field(default_factory=list, max_length=50)


class ProposalOut(BaseModel):
    id: UUID
    ticket_id: UUID
    freelancer_id: UUID
    price: Money
    timeline_days: int
    note: str
    assumptions: list[str] = Field(default_factory=list)
    status: str
    created_at: datetime
    decided_at: datetime | None = None
    freelancer_name: str | None = None
    freelancer_headline: str | None = None
    freelancer_skills: list[str] | None = None
    rating_avg: float | None = None
    review_count: int | None = None
    completion_rate: float | None = None


class WithdrawProposalResponse(BaseModel):
    proposal_id: UUID
    ticket_id: UUID
    ticket_status: TicketStatus
    archived_server_id: UUID | None = None


class ChannelRef(BaseModel):
    id: UUID
    name: str
    kind: str


class AcceptProposalResponse(BaseModel):
    server_id: UUID | None = None
    ticket_id: UUID
    proposal_id: UUID
    status: str = "accepted_pending_confirmation"
    accepted_at: datetime | None = None
    confirmation_expires_at: datetime | None = None
    channels: list[ChannelRef] = []


class DeclineProposalResponse(BaseModel):
    proposal_id: UUID
    status: str = "rejected"


# ----------------------------------------------------------------------------- disputes
class DisputeCreateRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=2000)


class DisputeOut(BaseModel):
    id: UUID
    ticket_id: UUID
    server_id: UUID | None = None
    ticket_title: str | None = None
    raised_by: UUID
    reason: str
    status: Literal["open", "resolved"]
    resolution: Literal["resume", "complete", "cancel"] | None = None
    resolution_note: str | None = None
    resolved_by: UUID | None = None
    resolved_at: datetime | None = None
    created_at: datetime


class AdminDisputeResolveRequest(BaseModel):
    resolution: Literal["resume", "complete", "cancel"]
    note: str = Field(default="", max_length=2000)
