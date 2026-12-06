from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, status

from app.core.auth import CurrentUser
from app.modules.milestones import service
from app.modules.milestones.schemas import (
    MilestoneCreate, MilestoneOut, ReviewMilestoneRequest, SubmitMilestoneRequest,
)

router = APIRouter(tags=["milestones"])


@router.post("/servers/{server_id}/milestones", response_model=MilestoneOut, status_code=status.HTTP_201_CREATED)
async def create_milestone(server_id: UUID, body: MilestoneCreate, user: CurrentUser) -> MilestoneOut:
    return await service.create_milestone(server_id, user.id, body)


@router.get("/servers/{server_id}/milestones", response_model=list[MilestoneOut])
async def list_milestones(server_id: UUID, user: CurrentUser) -> list[MilestoneOut]:
    return await service.list_milestones(server_id, user.id)


@router.post("/milestones/{milestone_id}/start", response_model=MilestoneOut, summary="Freelancer: pending -> in_progress")
async def start_milestone(milestone_id: UUID, user: CurrentUser) -> MilestoneOut:
    return await service.start_milestone(milestone_id, user.id)


@router.post("/milestones/{milestone_id}/submit", response_model=MilestoneOut, summary="Freelancer: submit work (starts 7-day auto-accept timer)")
async def submit_milestone(milestone_id: UUID, body: SubmitMilestoneRequest, user: CurrentUser) -> MilestoneOut:
    return await service.submit_milestone(milestone_id, user.id, body)


@router.post("/milestones/{milestone_id}/review", response_model=MilestoneOut, summary="Owner: accept or request revision (capped at max_revisions)")
async def review_milestone(milestone_id: UUID, body: ReviewMilestoneRequest, user: CurrentUser) -> MilestoneOut:
    return await service.review_milestone(milestone_id, user.id, body)
