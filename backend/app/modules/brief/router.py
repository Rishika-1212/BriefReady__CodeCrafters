from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, HTTPException

from app.core.ai_client import AIEngineError, AIEngineUnavailable
from app.core.auth import CurrentUser
from app.core.rate_limit import rate_limited
from app.modules.brief import service
from app.modules.brief.schemas import (
    BriefAnalyzeRequest, BriefOut, BriefPatchRequest, BriefReplyInput, BriefResponse, BriefUpdateReplyRequest,
)

router = APIRouter(tags=["briefs"])


def _engine_http_error(exc: AIEngineError) -> HTTPException:
    if isinstance(exc, AIEngineUnavailable):
        return HTTPException(503, str(exc))
    return HTTPException(502, f"AI engine error: {exc}")


# ---- Persisted v2 Briefs API (used by Frontend) ----
@router.get("/briefs", response_model=list[BriefOut], summary="List my persisted briefs")
async def list_briefs(user: CurrentUser) -> list[BriefOut]:
    return await service.list_briefs(user.id)


@router.get("/briefs/{brief_id}", response_model=BriefOut, summary="Get a persisted brief (owner only)")
async def get_brief(brief_id: UUID, user: CurrentUser) -> BriefOut:
    return await service.get_brief(brief_id, user.id)


@router.post("/briefs/analyze", response_model=BriefOut, summary="Analyze a client request and persist the brief")
@rate_limited("ai_brief")
async def analyze_and_save(body: BriefAnalyzeRequest, user: CurrentUser) -> BriefOut:
    try:
        return await service.create_and_analyze_brief(user.id, body.raw_request or "", body.client_reply)
    except AIEngineError as exc:
        raise _engine_http_error(exc) from exc


@router.post("/briefs/{brief_id}/replies", response_model=BriefOut, summary="Append a client reply and re-analyze")
@rate_limited("ai_brief")
async def reply_brief(brief_id: UUID, body: BriefReplyInput, user: CurrentUser) -> BriefOut:
    try:
        return await service.add_reply_to_brief(brief_id, user.id, body.text)
    except AIEngineError as exc:
        raise _engine_http_error(exc) from exc


@router.patch("/briefs/{brief_id}", response_model=BriefOut, summary="Update brief title or deliverables")
async def patch_brief(brief_id: UUID, body: BriefPatchRequest, user: CurrentUser) -> BriefOut:
    return await service.patch_brief(brief_id, user.id, title=body.title, deliverables=body.deliverables)


@router.delete("/briefs/{brief_id}", status_code=204, summary="Delete a persisted brief (owner only)")
async def delete_brief(brief_id: UUID, user: CurrentUser) -> None:
    await service.delete_brief(brief_id, user.id)


# ---- Stateless analysis routes ----
@router.post("/brief/analyze", response_model=BriefResponse, summary="Stateless brief analysis")
@rate_limited("ai_brief")
async def analyze(body: BriefAnalyzeRequest, user: CurrentUser) -> BriefResponse:
    try:
        brief, cached, key = await service.analyze(body.raw_request or "", body.client_reply)
    except AIEngineError as exc:
        raise _engine_http_error(exc) from exc
    return BriefResponse(brief=brief, cached=cached, input_hash=key)


@router.post("/brief/update-reply", response_model=BriefResponse, summary="Stateless reply update")
@rate_limited("ai_brief")
async def update_reply(body: BriefUpdateReplyRequest, user: CurrentUser) -> BriefResponse:
    prev = body.previous_brief.model_dump(mode="json") if body.previous_brief else None
    try:
        brief, cached, key = await service.update_reply(body.raw_request, body.client_reply, prev)
    except AIEngineError as exc:
        raise _engine_http_error(exc) from exc
    return BriefResponse(brief=brief, cached=cached, input_hash=key)
