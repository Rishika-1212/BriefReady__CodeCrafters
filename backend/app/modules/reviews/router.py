from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, status

from app.core.auth import CurrentUser
from app.core.idempotency import Idempotent
from app.core.rate_limit import rate_limited
from app.modules.reviews import service
from app.modules.reviews.schemas import ReviewCreate, ReviewOut

router = APIRouter(tags=["reviews"])
ReviewCreateGuard = Idempotent("review_create")


@router.post("/servers/{server_id}/reviews", response_model=ReviewOut, status_code=status.HTTP_201_CREATED,
             summary="Review the other party (project completed + all milestones released; one per user)")
@rate_limited("review")
async def create_review(server_id: UUID, body: ReviewCreate, user: CurrentUser, guard: ReviewCreateGuard) -> ReviewOut:
    return await guard.run(lambda: service.create_review(server_id, user.id, body), ReviewOut)


@router.get("/servers/{server_id}/reviews", response_model=list[ReviewOut])
async def list_reviews(server_id: UUID, user: CurrentUser) -> list[ReviewOut]:
    return await service.list_reviews(server_id, user.id)
