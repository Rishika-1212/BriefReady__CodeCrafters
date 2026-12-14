from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, status

from app.core.auth import AdminUser, CurrentUser
from app.core.idempotency import Idempotent
from app.core.rate_limit import rate_limited
from app.modules.reports import service
from app.modules.reports.schemas import (
    AdminDisputeItem, PersonOption, ProjectOption, ReportCreate, ReportOut, ReportReview,
)

router = APIRouter(tags=["reports"])
ReportGuard = Idempotent("report_create")


@router.get("/reports/people", response_model=list[PersonOption],
            summary="Search registered users of the opposite role (name or email) to report")
@rate_limited("search")
async def search_people(user: CurrentUser, q: Annotated[str | None, Query(max_length=100)] = None) -> list[PersonOption]:
    return await service.search_people(user.id, q)


@router.get("/reports/projects", response_model=list[ProjectOption],
            summary="Your own projects, optionally only those shared with the person you're reporting")
async def my_projects(user: CurrentUser, with_user: UUID | None = None) -> list[ProjectOption]:
    return await service.list_projects(user.id, with_user)


@router.post("/reports", response_model=ReportOut, status_code=status.HTTP_201_CREATED,
             summary="Report a dispute about a user or to the admin team (project optional)")
@rate_limited("dispute")
async def create_report(body: ReportCreate, user: CurrentUser, guard: ReportGuard) -> ReportOut:
    return await guard.run(lambda: service.create_report(user.id, body), ReportOut)


@router.get("/reports/mine", response_model=list[ReportOut], summary="Reports you submitted")
async def my_reports(user: CurrentUser) -> list[ReportOut]:
    return await service.list_own_reports(user.id)


@router.patch("/admin/reports/{report_id}", response_model=AdminDisputeItem,
              summary="Admin: set a general report to under review / resolved / dismissed and add internal notes")
async def review_report(report_id: UUID, body: ReportReview, admin: AdminUser) -> AdminDisputeItem:
    return await service.review_report(report_id, admin.id, body)
