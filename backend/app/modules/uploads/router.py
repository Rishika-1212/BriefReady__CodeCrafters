from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from app.core.auth import CurrentUser
from app.core.rate_limit import rate_limited
from app.modules.uploads import service
from app.modules.uploads.schemas import UploadRequest, UploadTicket

router = APIRouter(tags=["uploads"])


@router.post("/servers/{server_id}/uploads", response_model=UploadTicket, status_code=status.HTTP_201_CREATED,
             summary="Authorize one deliverable upload (returns a single-use signed Storage upload URL)")
@rate_limited("upload")
async def create_upload(server_id: UUID, body: UploadRequest, user: CurrentUser) -> UploadTicket:
    return await service.create_upload(server_id, user.id, body)


@router.delete("/servers/{server_id}/uploads", status_code=status.HTTP_204_NO_CONTENT, response_class=Response,
               summary="Remove your own upload that was never attached to a message")
async def discard_upload(server_id: UUID, user: CurrentUser, path: Annotated[str, Query(min_length=1, max_length=400)]) -> Response:
    await service.discard_upload(server_id, user.id, path)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
