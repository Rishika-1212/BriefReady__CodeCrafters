from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Response, status
from pydantic import BaseModel, ConfigDict

from app.core.auth import CurrentUser
from app.core.idempotency import Idempotent
from app.core.rate_limit import rate_limited
from app.modules.plans import service
from app.modules.plans.schemas import CollaboratorAdd, PlanRespondRequest, PlanSaveRequest, PromptImproveRequest

router = APIRouter(tags=["freelancer-workflow"])


class _Doc(BaseModel):
    """Free-form JSON object, so dict-returning service calls can go through the idempotency guard."""

    model_config = ConfigDict(extra="allow")


PlanSubmitGuard = Idempotent("plan_submit")
PlanRespondGuard = Idempotent("plan_respond")
PlanGenerateGuard = Idempotent("plan_generate")
CollaboratorGuard = Idempotent("collaborator_add")


async def _doc(coro: Any) -> _Doc:
    return _Doc.model_validate(await coro)


@router.get("/freelancer/jobs", summary="Tickets I applied to (pending, accepted, not selected) with applicant counts")
async def my_jobs(user: CurrentUser) -> list[dict[str, Any]]:
    return await service.list_my_jobs(user.id)


@router.post("/servers/{server_id}/plan/channels", status_code=status.HTTP_204_NO_CONTENT, response_class=Response,
             summary="Create #progress on servers that predate it (idempotent)")
async def ensure_channels(server_id: UUID, user: CurrentUser) -> Response:
    await service.ensure_channels(server_id, user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/servers/{server_id}/plan", summary="Current plan (clients never see drafts)")
async def get_plan(server_id: UUID, user: CurrentUser) -> dict[str, Any] | None:
    return await service.get_plan(server_id, user.id)


@router.post("/servers/{server_id}/plan/generate", summary="Freelancer: generate summary, month-wise plan and cost estimate")
@rate_limited("plan_ai")
async def generate_plan(server_id: UUID, user: CurrentUser, guard: PlanGenerateGuard) -> _Doc:
    return await guard.run(lambda: _doc(service.generate_plan(server_id, user.id)), _Doc)


@router.put("/servers/{server_id}/plan", summary="Freelancer: save plan edits (cost is re-estimated)")
@rate_limited("plan")
async def save_plan(server_id: UUID, body: PlanSaveRequest, user: CurrentUser) -> dict[str, Any]:
    return await service.save_plan(server_id, user.id, body)


@router.post("/servers/{server_id}/plan/submit", summary="Freelancer: send plan and price to the client (explanations required if changed)")
@rate_limited("plan")
async def submit_plan(server_id: UUID, body: PlanSaveRequest, user: CurrentUser, guard: PlanSubmitGuard) -> _Doc:
    return await guard.run(lambda: _doc(service.submit_plan(server_id, user.id, body)), _Doc)


@router.post("/servers/{server_id}/plan/respond", summary="Client: accept the plan and price, or request changes")
@rate_limited("plan")
async def respond_to_plan(server_id: UUID, body: PlanRespondRequest, user: CurrentUser, guard: PlanRespondGuard) -> _Doc:
    return await guard.run(lambda: _doc(service.respond_to_plan(server_id, user.id, body)), _Doc)


@router.post("/servers/{server_id}/plan/assets", summary="Freelancer: diagrams, build prompt and prototype idea (after acceptance)")
@rate_limited("plan_ai")
async def generate_assets(server_id: UUID, user: CurrentUser) -> dict[str, Any]:
    return await service.generate_assets(server_id, user.id)


@router.post("/servers/{server_id}/plan/prompt", summary="Freelancer: save an edited prompt, improved automatically")
@rate_limited("plan_ai")
async def improve_prompt(server_id: UUID, body: PromptImproveRequest, user: CurrentUser) -> dict[str, Any]:
    return await service.improve_prompt(server_id, user.id, body.text)


@router.post("/servers/{server_id}/collaborators", status_code=status.HTTP_201_CREATED, summary="Client: add another freelancer to the server")
@rate_limited("plan")
async def add_collaborator(server_id: UUID, body: CollaboratorAdd, user: CurrentUser, guard: CollaboratorGuard) -> _Doc:
    return await guard.run(lambda: _doc(service.add_collaborator(server_id, user.id, body.freelancer_id)), _Doc)
