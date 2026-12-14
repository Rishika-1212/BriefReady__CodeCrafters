from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from app.core.auth import AdminUser, CurrentUser, VerifiedUser
from app.core.types import NonNegativeMoney
from app.modules.tickets import service
from app.modules.tickets.schemas import (
    AcceptProposalResponse, AdminDisputeResolveRequest, DeclineProposalResponse, DisputeCreateRequest, DisputeOut,
    InviteFreelancerRequest, ProposalCreate, ProposalDraftResponse, ProposalOut, TicketCreate,
    TicketListResponse, TicketMatchesResponse, TicketOut, TicketStatus, TicketTransitionRequest,
    WithdrawProposalResponse,
)

router = APIRouter(tags=["tickets"])


@router.post("/tickets", response_model=TicketOut, status_code=status.HTTP_201_CREATED, summary="Create a ticket from a verified brief")
async def create_ticket(body: TicketCreate, user: CurrentUser) -> TicketOut:
    return await service.create_ticket(user, body)


@router.get("/tickets", response_model=TicketListResponse, summary="Browse open tickets (or mine=true for own tickets)")
async def list_tickets(
    user: CurrentUser,
    mine: bool = False,
    q: str | None = None,
    skill: str | None = None,
    skills: Annotated[list[str] | None, Query(description="Repeat or comma-separate: ?skills=react,fastapi")] = None,
    budget_min: Annotated[NonNegativeMoney | None, Query()] = None,
    budget_max: Annotated[NonNegativeMoney | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> TicketListResponse:
    if mine:
        return await service.list_my_tickets(user.id, None, limit, offset)
    merged_skills = list(skills or [])
    if skill:
        merged_skills.append(skill)
    return await service.list_open_tickets(merged_skills or None, budget_min, budget_max, limit, offset, q=q)


@router.get("/tickets/mine", response_model=TicketListResponse, summary="My tickets (all statuses, incl. drafts)")
async def my_tickets(
    user: CurrentUser,
    status_: Annotated[TicketStatus | None, Query(alias="status")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> TicketListResponse:
    return await service.list_my_tickets(user.id, status_, limit, offset)


@router.get("/tickets/{ticket_id}", response_model=TicketOut)
async def get_ticket(ticket_id: UUID, user: CurrentUser) -> TicketOut:
    return await service.get_ticket(ticket_id, user.id)


@router.get("/tickets/{ticket_id}/matches", response_model=TicketMatchesResponse, summary="Ticket + top ranked freelancers (owner only)")
async def ticket_matches(ticket_id: UUID, user: CurrentUser, limit: Annotated[int, Query(ge=1, le=50)] = 10) -> TicketMatchesResponse:
    return await service.get_matches(ticket_id, user.id, limit)


@router.post("/tickets/{ticket_id}/invites", status_code=status.HTTP_204_NO_CONTENT, response_class=Response, summary="Owner invites a freelancer to bid")
async def invite_freelancer(ticket_id: UUID, body: InviteFreelancerRequest, user: CurrentUser) -> Response:
    await service.invite_freelancer(ticket_id, user.id, body.freelancer_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/tickets/{ticket_id}/publish", response_model=TicketOut, summary="draft -> open (verified owner, max 5 open)")
async def publish_ticket(ticket_id: UUID, user: VerifiedUser) -> TicketOut:
    return await service.publish_ticket(ticket_id, user.id)


@router.post("/tickets/{ticket_id}/transition", response_model=TicketOut, summary="Manual transitions: start work, cancel, dispute")
async def transition_ticket(ticket_id: UUID, body: TicketTransitionRequest, user: CurrentUser) -> TicketOut:
    return await service.transition_ticket(ticket_id, user.id, body.to, body.reason)


@router.post("/tickets/{ticket_id}/proposals/draft", response_model=ProposalDraftResponse,
             summary="AI Proposal Copilot: quotes only Confirmed items and lists TBC items as assumptions")
async def draft_proposal(ticket_id: UUID, user: VerifiedUser) -> ProposalDraftResponse:
    return await service.draft_proposal(ticket_id, user.id)


@router.post("/tickets/{ticket_id}/proposals", response_model=ProposalOut, status_code=status.HTTP_201_CREATED,
             summary="Verified freelancer submits a proposal (max 10/day, 1 per ticket)")
async def submit_proposal(ticket_id: UUID, body: ProposalCreate, user: VerifiedUser) -> ProposalOut:
    return await service.submit_proposal(ticket_id, user.id, body)


@router.get("/tickets/{ticket_id}/proposals", response_model=list[ProposalOut], summary="Owner: all proposals. Freelancer: own proposal")
async def list_proposals(ticket_id: UUID, user: CurrentUser) -> list[ProposalOut]:
    return await service.list_proposals(ticket_id, user.id)


@router.post("/proposals/{proposal_id}/accept", response_model=AcceptProposalResponse,
             summary="Client accepts a proposal, moving it to accepted_pending_confirmation")
async def accept_proposal(proposal_id: UUID, user: CurrentUser) -> AcceptProposalResponse:
    return await service.accept_proposal(proposal_id, user.id)


@router.post("/proposals/{proposal_id}/confirm", response_model=AcceptProposalResponse,
             summary="Freelancer confirms an accepted proposal, atomically creating the project server")
async def confirm_proposal(proposal_id: UUID, user: CurrentUser) -> AcceptProposalResponse:
    return await service.confirm_proposal(proposal_id, user.id)


@router.post("/proposals/{proposal_id}/decline", response_model=DeclineProposalResponse,
             summary="Freelancer declines an accepted_pending_confirmation proposal")
async def decline_proposal(proposal_id: UUID, user: CurrentUser) -> DeclineProposalResponse:
    return await service.decline_proposal(proposal_id, user.id)


@router.post("/proposals/{proposal_id}/withdraw", response_model=WithdrawProposalResponse,
             summary="Freelancer withdraws pending proposal or withdraws from assigned ticket (assigned -> open, archiving server)")
async def withdraw_proposal(proposal_id: UUID, user: CurrentUser) -> WithdrawProposalResponse:
    return await service.withdraw_proposal(proposal_id, user.id)


@router.post("/tickets/{ticket_id}/dispute", response_model=DisputeOut, status_code=status.HTTP_201_CREATED,
             summary="Raise a dispute on an active/delivered ticket")
async def raise_dispute(ticket_id: UUID, body: DisputeCreateRequest, user: CurrentUser) -> DisputeOut:
    return await service.raise_dispute(ticket_id, user.id, body)


@router.get("/admin/disputes", response_model=list[DisputeOut], summary="Admin: list disputes")
async def list_disputes(admin: AdminUser, status_: Annotated[str | None, Query(alias="status")] = None) -> list[DisputeOut]:
    return await service.list_disputes(status_)


@router.post("/admin/disputes/{dispute_id}/resolve", response_model=DisputeOut, summary="Admin: resolve a disputed ticket")
async def resolve_dispute(dispute_id: UUID, body: AdminDisputeResolveRequest, admin: AdminUser) -> DisputeOut:
    return await service.resolve_dispute(dispute_id, admin.id, body)
