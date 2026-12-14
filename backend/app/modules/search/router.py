from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from app.core.auth import CurrentUser
from app.core.rate_limit import rate_limited
from app.core.types import PositiveMoney
from app.modules.search import service
from app.modules.search.schemas import SearchRequest, SearchResponse

router = APIRouter(prefix="/search", tags=["search"])


@router.post("/freelancers", response_model=SearchResponse, summary="Explainable two-stage freelancer ranking")
@rate_limited("search")
async def search_freelancers(body: SearchRequest, user: CurrentUser) -> SearchResponse:
    return await service.search_freelancers(body, user.id)


@router.get("/freelancers", response_model=SearchResponse, summary="Explainable two-stage freelancer ranking (GET)")
@rate_limited("search")
async def search_freelancers_get(
    user: CurrentUser,
    ticket_id: UUID | None = None,
    q: str | None = None,
    skills: Annotated[list[str] | None, Query()] = None,
    max_budget: PositiveMoney | None = None,
    availability: Literal["available", "part_time", "busy", "any"] | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> SearchResponse:
    flat_skills = [p.strip() for chunk in (skills or []) for p in chunk.split(",") if p.strip()]
    req = SearchRequest(
        ticket_id=ticket_id, query=q, required_skills=flat_skills,
        budget_max=max_budget, availability=availability, limit=limit,
    )
    return await service.search_freelancers(req, user.id)
