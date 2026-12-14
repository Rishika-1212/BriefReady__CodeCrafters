from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, status

from app.core.auth import AdminUser, CurrentUser
from app.core.idempotency import Idempotent
from app.core.rate_limit import rate_limited
from app.modules.warnings import service
from app.modules.warnings.schemas import AdminWarningOut, WarningCreate, WarningOut

router = APIRouter(tags=["warnings"])
WarningGuard = Idempotent("warning_issue")


@router.post("/admin/warnings", response_model=AdminWarningOut, status_code=status.HTTP_201_CREATED,
             summary="Admin: issue an official warning to the reported user of a report / dispute")
@rate_limited("dispute")
async def issue_warning(body: WarningCreate, admin: AdminUser, guard: WarningGuard) -> AdminWarningOut:
    # The issuer is taken from the verified session, never from the request.
    return await guard.run(lambda: service.issue_warning(admin.id, body), AdminWarningOut)


@router.get("/admin/warnings", response_model=list[AdminWarningOut], summary="Admin: issued warnings, newest first")
async def list_warnings(admin: AdminUser, user_id: UUID | None = None,
                        limit: Annotated[int, Query(ge=1, le=500)] = 200) -> list[AdminWarningOut]:
    return await service.list_admin_warnings(user_id, limit)


@router.get("/admin/warnings/{warning_id}", response_model=AdminWarningOut, summary="Admin: one warning in full")
async def get_warning(warning_id: UUID, admin: AdminUser) -> AdminWarningOut:
    return await service.get_admin_warning(warning_id)


@router.get("/warnings/mine", response_model=list[WarningOut], summary="Warnings you have received")
async def my_warnings(user: CurrentUser) -> list[WarningOut]:
    return await service.list_mine(user.id)


@router.patch("/warnings/{warning_id}/read", response_model=WarningOut, summary="Mark one of your warnings as read")
async def read_warning(warning_id: UUID, user: CurrentUser) -> WarningOut:
    return await service.mark_read(user.id, warning_id)
