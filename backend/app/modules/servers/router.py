from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from app.core.auth import CurrentUser
from app.core.rate_limit import rate_limited
from app.modules.servers import service
from app.modules.servers.schemas import (
    BriefVersionOut, ChannelCreate, ChannelOut, MessageCreate, MessageOut,
    ResolveScopeFlagRequest, ResolveScopeFlagResponse, ServerDetail, ServerSummary,
)

router = APIRouter(tags=["servers"])


@router.get("/servers", response_model=list[ServerSummary], summary="Servers I belong to")
async def list_servers(user: CurrentUser) -> list[ServerSummary]:
    return await service.list_servers(user.id)


@router.get("/servers/{server_id}", response_model=ServerDetail, summary="Server + channels + members + brief versions")
async def get_server(server_id: UUID, user: CurrentUser) -> ServerDetail:
    return await service.get_server(server_id, user.id)


@router.get("/servers/{server_id}/brief-versions", response_model=list[BriefVersionOut], summary="All brief versions for a server")
async def list_brief_versions(server_id: UUID, user: CurrentUser) -> list[BriefVersionOut]:
    return await service.list_brief_versions(server_id, user.id)


@router.post("/servers/{server_id}/channels", response_model=ChannelOut, status_code=status.HTTP_201_CREATED)
async def create_channel(server_id: UUID, body: ChannelCreate, user: CurrentUser) -> ChannelOut:
    return await service.create_channel(server_id, user.id, body)


@router.delete("/servers/{server_id}/channels/{channel_id}", status_code=status.HTTP_204_NO_CONTENT,
               summary="Delete a channel (the last remaining channel cannot be deleted)")
async def delete_channel(server_id: UUID, channel_id: UUID, user: CurrentUser) -> Response:
    await service.delete_channel(server_id, channel_id, user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/servers/{server_id}/channels/{channel_id}/messages", response_model=list[MessageOut])
async def list_messages(
    server_id: UUID, channel_id: UUID, user: CurrentUser,
    limit: Annotated[int, Query(ge=1, le=200)] = 50, before_seq: Annotated[int | None, Query(ge=1)] = None,
) -> list[MessageOut]:
    return await service.list_messages(server_id, channel_id, user.id, limit, before_seq)


@router.post("/servers/{server_id}/channels/{channel_id}/messages", response_model=MessageOut, status_code=status.HTTP_201_CREATED)
@rate_limited("chat")
async def post_message(server_id: UUID, channel_id: UUID, body: MessageCreate, user: CurrentUser) -> MessageOut:
    return await service.post_message(server_id, channel_id, user.id, body)


# Frontend-convenient flat channel routes
@router.get("/channels/{channel_id}/messages", response_model=list[MessageOut], include_in_schema=False)
async def list_messages_flat(
    channel_id: UUID, user: CurrentUser,
    limit: Annotated[int, Query(ge=1, le=200)] = 50, before_seq: Annotated[int | None, Query(ge=1)] = None,
) -> list[MessageOut]:
    return await service.list_messages(None, channel_id, user.id, limit, before_seq)


@router.post("/channels/{channel_id}/messages", response_model=MessageOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
@rate_limited("chat")
async def post_message_flat(channel_id: UUID, body: MessageCreate, user: CurrentUser) -> MessageOut:
    return await service.post_message(None, channel_id, user.id, body)


@router.post("/servers/{server_id}/resolve-scope-flag", response_model=ResolveScopeFlagResponse,
             summary="Record approval or dismiss a scope flag (dual-approval required to update brief)")
async def resolve_scope_flag(server_id: UUID, body: ResolveScopeFlagRequest, user: CurrentUser) -> ResolveScopeFlagResponse:
    return await service.resolve_scope_flag(server_id, user.id, body)


@router.post("/messages/{message_id}/scope-flag", response_model=ResolveScopeFlagResponse, include_in_schema=False)
async def resolve_scope_flag_flat(message_id: UUID, body: ResolveScopeFlagRequest, user: CurrentUser) -> ResolveScopeFlagResponse:
    body.flag_id = message_id
    return await service.resolve_scope_flag(None, user.id, body)


@router.post("/change-requests/{change_request_id}/accept", response_model=ResolveScopeFlagResponse,
             summary="Dual-approval acceptance: creates a new brief_versions row once both parties accept")
async def accept_change_request(change_request_id: UUID, user: CurrentUser) -> ResolveScopeFlagResponse:
    return await service.accept_change_request(change_request_id, user.id)
