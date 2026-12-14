from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from app.core.auth import AdminUser
from app.modules.admin import service
from app.modules.admin.schemas import ClientDetail, ClientSummary, FreelancerDetail, FreelancerSummary, Page

# Every endpoint depends on `AdminUser` (profiles.role = 'admin').
router = APIRouter(prefix="/admin", tags=["admin"])

SearchQ = Annotated[str | None, Query(max_length=200, description="Case-insensitive match on name or email")]
PageNo = Annotated[int, Query(ge=1, le=10_000)]
PageSize = Annotated[int, Query(ge=1, le=100)]


@router.get("/clients", response_model=Page[ClientSummary], summary="Admin: list registered clients")
async def list_clients(admin: AdminUser, q: SearchQ = None, page: PageNo = 1, page_size: PageSize = 24) -> Page[ClientSummary]:
    return await service.list_clients(q, page, page_size)


@router.get("/clients/{client_id}", response_model=ClientDetail, summary="Admin: client profile, tickets & relationships")
async def get_client(client_id: UUID, admin: AdminUser) -> ClientDetail:
    return await service.get_client(client_id)


@router.get("/freelancers", response_model=Page[FreelancerSummary], summary="Admin: list registered freelancers")
async def list_freelancers(admin: AdminUser, q: SearchQ = None, page: PageNo = 1, page_size: PageSize = 24) -> Page[FreelancerSummary]:
    return await service.list_freelancers(q, page, page_size)


@router.get("/freelancers/{freelancer_id}", response_model=FreelancerDetail, summary="Admin: freelancer profile, projects & proposals")
async def get_freelancer(freelancer_id: UUID, admin: AdminUser) -> FreelancerDetail:
    return await service.get_freelancer(freelancer_id)



@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT, response_class=Response,
               summary="Admin: permanently delete a client or freelancer account")
async def delete_user(user_id: UUID, admin: AdminUser) -> Response:
    await service.delete_user(admin.id, user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
