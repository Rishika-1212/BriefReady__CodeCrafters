from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, status

from app.core.auth import CurrentUser
from app.modules.reviews import service
from app.modules.reviews.schemas import ReviewCreate, ReviewOut

router = APIRouter(tags=["reviews"])


@router.post("/servers/{server_id}/reviews", response_model=ReviewOut, status_code=status.HTTP_201_CREATED,
             summary="Review the other party (project completed + all milestones released; one per user)")
async def create_review(server_id: UUID, body: ReviewCreate, user: CurrentUser) -> ReviewOut:
    return await service.create_review(server_id, user.id, body)


@router.get("/servers/{server_id}/reviews", response_model=list[ReviewOut])
async def list_reviews(server_id: UUID, user: CurrentUser) -> list[ReviewOut]:
    return await service.list_reviews(server_id, user.id)
