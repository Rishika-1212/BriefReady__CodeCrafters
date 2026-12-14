"""Response models for the admin platform directory. Read-only; never exposes auth secrets."""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Generic, TypeVar
from uuid import UUID

from pydantic import BaseModel, Field

from app.modules.warnings.schemas import AdminWarningOut

T = TypeVar("T")


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


class PersonBase(BaseModel):
    id: UUID
    name: str
    email: str | None = None
    avatar_url: str | None = None
    created_at: datetime


# ----------------------------------------------------------------------------- clients
class ClientSummary(PersonBase):
    tickets_posted: int = 0          # tickets that left draft
    projects_total: int = 0          # servers (accepted client-freelancer relationships)
    projects_completed: int = 0
    projects_active: int = 0
    disputes_count: int = 0


class ClientTicket(BaseModel):
    id: UUID
    title: str
    status: str
    created_at: datetime
    published_at: datetime | None = None
    completed_at: datetime | None = None
    budget_min: Decimal
    budget_max: Decimal
    agreed_price: Decimal | None = None
    proposals_count: int = 0
    server_id: UUID | None = None
    server_status: str | None = None
    freelancer_id: UUID | None = None
    freelancer_name: str | None = None
    client_name: str | None = None
    # Dispute info for this project (None when it was never disputed); `disputes_total` counts every dispute record.
    is_disputed: bool = False        # an open dispute exists, or the ticket/server is currently in 'disputed'
    dispute_id: UUID | None = None
    dispute_status: str | None = None    # status of the most relevant dispute (open first, else latest)
    dispute_reason: str | None = None
    dispute_resolution: str | None = None
    dispute_raised_at: datetime | None = None
    disputes_total: int = 0


class Collaborator(BaseModel):
    """The other party across `servers` rows (accepted projects only)."""
    id: UUID
    name: str
    avatar_url: str | None = None
    projects_count: int
    completed_count: int
    last_project_at: datetime


class DisputeRef(BaseModel):
    id: UUID
    ticket_id: UUID
    ticket_title: str
    status: str
    resolution: str | None = None
    reason: str
    created_at: datetime
    resolved_at: datetime | None = None
    # Who raised it, and whether the viewed user raised it or it was raised against them.
    raised_by: UUID | None = None
    raised_by_name: str | None = None
    raised_by_role: str | None = None
    other_party_name: str | None = None
    direction: str = "against_user"      # 'raised_by_user' | 'against_user'


class UserReportRef(BaseModel):
    """A general report (`general_disputes`) the user submitted or received. Never counted as a disputed project."""
    id: UUID
    direction: str                       # 'received' | 'submitted'
    category: str                        # 'Report about a user' | 'Report to the admin team'
    status: str
    reason: str
    created_at: datetime
    reporter_name: str | None = None
    reporter_role: str | None = None
    reported_name: str | None = None
    reported_role: str | None = None
    ticket_id: UUID | None = None        # association only; not a project dispute
    ticket_title: str | None = None


class ClientStats(BaseModel):
    tickets_total: int = 0
    tickets_posted: int = 0
    tickets_draft: int = 0
    tickets_open: int = 0
    tickets_cancelled: int = 0
    projects_total: int = 0
    projects_active: int = 0
    projects_completed: int = 0
    projects_disputed: int = 0       # DISTINCT projects with any dispute (open or resolved) or currently disputed
    disputes_count: int = 0          # same value as projects_disputed (kept for older clients of the API)
    disputes_open: int = 0           # distinct projects with an open dispute / currently disputed
    disputes_resolved: int = 0       # distinct projects whose disputes are all resolved
    reports_received: int = 0        # general reports about this user (not project disputes)
    reports_submitted: int = 0


class ClientDetail(PersonBase):
    stats: ClientStats
    tickets: list[ClientTicket]
    freelancers: list[Collaborator]
    disputes: list[DisputeRef]
    reports: list[UserReportRef] = Field(default_factory=list)
    warnings: list[AdminWarningOut] = Field(default_factory=list)


# ----------------------------------------------------------------------------- freelancers
class FreelancerSummary(PersonBase):
    headline: str | None = None
    skills: list[str] = Field(default_factory=list)
    proposals_count: int = 0
    projects_completed: int = 0
    projects_active: int = 0
    rating: float | None = None      # mean of ranking-eligible reviews (freelancer_stats); None when unreviewed
    review_count: int = 0


class FreelancerProject(BaseModel):
    server_id: UUID
    ticket_id: UUID
    title: str
    server_status: str
    ticket_status: str
    agreed_price: Decimal
    client_id: UUID
    client_name: str
    freelancer_id: UUID | None = None
    freelancer_name: str | None = None
    created_at: datetime
    completed_at: datetime | None = None
    is_disputed: bool = False
    dispute_id: UUID | None = None
    dispute_status: str | None = None
    dispute_reason: str | None = None
    dispute_resolution: str | None = None
    dispute_raised_at: datetime | None = None
    disputes_total: int = 0


class FreelancerProposal(BaseModel):
    id: UUID
    ticket_id: UUID
    ticket_title: str
    ticket_status: str
    client_name: str
    price: Decimal
    timeline_days: int
    status: str
    created_at: datetime


class PastProject(BaseModel):
    id: UUID
    title: str
    brief_summary: str
    completed_at: date | None = None


class FreelancerStats(BaseModel):
    proposals_total: int = 0
    proposals_pending: int = 0
    proposals_accepted: int = 0
    proposals_rejected: int = 0
    proposals_withdrawn: int = 0
    projects_total: int = 0
    projects_active: int = 0
    projects_completed: int = 0
    projects_disputed: int = 0       # DISTINCT projects with any dispute (open or resolved) or currently disputed
    disputes_open: int = 0
    disputes_resolved: int = 0
    reports_received: int = 0
    reports_submitted: int = 0
    rating: float | None = None
    review_count: int = 0


class FreelancerDetail(PersonBase):
    has_freelancer_profile: bool
    headline: str | None = None
    bio: str | None = None
    skills: list[str] = Field(default_factory=list)
    location: str | None = None
    availability: str | None = None
    portfolio_url: str | None = None
    github_url: str | None = None
    min_project_budget: Decimal | None = None
    max_project_budget: Decimal | None = None
    last_active_at: datetime | None = None
    stats: FreelancerStats
    projects: list[FreelancerProject]
    proposals: list[FreelancerProposal]
    clients: list[Collaborator]
    past_projects: list[PastProject]
    disputes: list[DisputeRef] = Field(default_factory=list)
    reports: list[UserReportRef] = Field(default_factory=list)
    warnings: list[AdminWarningOut] = Field(default_factory=list)
