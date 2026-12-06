from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from app.core.types import Money, PositiveMoney

_CHANNEL_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


class ChannelCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)

    @field_validator("name")
    @classmethod
    def _normalize(cls, v: str) -> str:
        n = re.sub(r"[\s_]+", "-", v.strip().lstrip("#").lower())
        n = re.sub(r"[^a-z0-9-]", "", n).strip("-")
        if not _CHANNEL_RE.match(n):
            raise ValueError("Channel name must be 1-40 chars of a-z, 0-9 and hyphens")
        return n


class ChannelOut(BaseModel):
    id: UUID
    server_id: UUID
    name: str
    kind: str
    position: int
    read_only: bool = False
    created_at: datetime


class MemberOut(BaseModel):
    user_id: UUID
    role: str
    display_name: str | None = None


class BriefVersionOut(BaseModel):
    id: UUID
    server_id: UUID
    version: int
    brief: dict[str, Any]
    change_request_id: UUID | None = None
    created_by: UUID | None = None
    created_at: datetime


class ChangeRequestOut(BaseModel):
    id: UUID
    server_id: UUID
    scope_flag_message_id: UUID | None = None
    proposed_item: str
    quote: str | None = None
    reason: str | None = None
    price_delta: Money = 0
    milestone_title: str | None = None
    status: Literal["pending", "accepted", "dismissed"]
    client_accepted_at: datetime | None = None
    freelancer_accepted_at: datetime | None = None
    created_by: UUID | None = None
    resolved_at: datetime | None = None
    created_at: datetime


class ServerSummary(BaseModel):
    id: UUID
    ticket_id: UUID
    name: str
    owner_id: UUID
    freelancer_id: UUID
    client_name: str | None = None
    freelancer_name: str | None = None
    agreed_price: Money
    status: str = "active"
    ticket_status: str
    brief_version: int = 1
    created_at: datetime


class ServerDetail(ServerSummary):
    brief: dict[str, Any]
    channels: list[ChannelOut]
    members: list[MemberOut]
    pending_scope_flags: int
    change_requests: list[ChangeRequestOut] = Field(default_factory=list)
    brief_versions: list[BriefVersionOut] = Field(default_factory=list)


class MessageCreate(BaseModel):
    content: str | None = Field(default=None, max_length=4000)
    body: str | None = Field(default=None, max_length=4000)
    kind: Literal["user", "text", "file"] = "user"
    metadata: dict[str, Any] | None = None
    meta: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _normalize_body(self) -> "MessageCreate":
        txt = (self.content if self.content is not None else self.body) or ""
        txt = txt.strip()
        if not txt:
            raise ValueError("content cannot be blank")
        self.content = txt
        if self.kind == "text":
            self.kind = "user"
        if self.metadata is None and self.meta is not None:
            self.metadata = self.meta
        return self


class MessageOut(BaseModel):
    id: UUID
    seq: int
    channel_id: UUID
    server_id: UUID
    author_id: UUID | None = None
    sender_id: UUID | None = None
    sender_name: str | None = None
    kind: str
    content: str
    body: str = ""
    metadata: dict[str, Any]
    meta: dict[str, Any] | None = None
    pinned: bool
    created_at: datetime


class MilestoneDraft(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    amount: PositiveMoney | None = None
    description: str = Field(default="", max_length=2000)


class ResolveScopeFlagRequest(BaseModel):
    flag_id: UUID | None = Field(default=None, description="Id of the `scope_flag` message to resolve")
    action: Literal["accept", "add", "dismiss"]
    item_text: str | None = Field(default=None, min_length=1, max_length=2000)
    create_milestone: bool = False
    milestone: MilestoneDraft | None = None

    @model_validator(mode="after")
    def _normalize_action(self) -> "ResolveScopeFlagRequest":
        if self.action == "add":
            self.action = "accept"
        if self.action == "dismiss" and (self.create_milestone or self.milestone):
            raise ValueError("A dismissed flag cannot create a milestone")
        if self.create_milestone and self.milestone is None:
            raise ValueError("`milestone` is required when create_milestone is true")
        return self


class ResolveScopeFlagResponse(BaseModel):
    flag_id: UUID
    status: Literal["pending_approval", "accepted", "dismissed"]
    change_request: ChangeRequestOut | None = None
    brief_item: dict[str, Any] | None = None
    brief_version: int | None = None
    milestone_id: UUID | None = None
