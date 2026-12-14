"""Project servers: membership, channels, messages, and dual-approval brief versioning."""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

import asyncpg
from fastapi import HTTPException

from app.core.db import db, lookup_user_display
from app.modules.servers.schemas import (
    BriefVersionOut, ChannelCreate, ChannelOut, ChangeRequestOut, MemberOut,
    MessageCreate, MessageOut, ResolveScopeFlagRequest, ResolveScopeFlagResponse,
    ServerDetail, ServerSummary,
)

logger = logging.getLogger(__name__)
MAX_CHANNELS_PER_SERVER = 50
MILESTONE_CREATABLE_STATES = ("assigned", "in_progress")


async def require_member(executor: Any, server_id: UUID, user_id: UUID) -> str:
    """Return the caller's role in the server, or 404 (hides existence from non-members)."""
    role = await executor.fetchval("select role from memberships where server_id = $1 and user_id = $2", server_id, user_id)
    if role is None:
        raise HTTPException(404, "Server not found")
    return role


async def _display_for(user_id: UUID | None, fallback_map: dict[UUID, str] | None = None) -> str:
    if user_id is None:
        return "BriefReady"
    if fallback_map and user_id in fallback_map:
        return fallback_map[user_id]
    prof = await db.fetchrow(
        """select coalesce(nullif(btrim(fp.display_name), ''), nullif(btrim(p.full_name), '')) as name
             from profiles p left join freelancer_profiles fp on fp.user_id = p.id where p.id = $1""",
        user_id,
    )
    if prof and prof["name"]:
        return prof["name"]
    return (await lookup_user_display(user_id)) or f"User {str(user_id)[:6]}"


def _channel_out(r: Any) -> ChannelOut:
    d = dict(r)
    d["read_only"] = d["kind"] == "requirements"
    return ChannelOut.model_validate(d)


def _message_out(r: Any, name_map: dict[UUID, str] | None = None) -> MessageOut:
    d = dict(r)
    meta = dict(d.get("metadata") or {})
    author_id = d.get("author_id")
    kind = d["kind"]
    if kind == "scope_flag":
        sender_name = "Scope Guard"
    elif kind == "system":
        sender_name = "BriefReady"
    elif author_id and name_map and author_id in name_map:
        sender_name = name_map[author_id]
    else:
        sender_name = "Member"
    return MessageOut(
        id=d["id"],
        seq=d["seq"],
        channel_id=d["channel_id"],
        server_id=d["server_id"],
        author_id=author_id,
        sender_id=author_id,
        sender_name=sender_name,
        kind=kind,
        content=d["content"],
        body=d["content"],
        metadata=meta,
        meta=meta or None,
        pinned=d["pinned"],
        created_at=d["created_at"],
    )


# ------------------------------------------------------------------------------ servers
async def list_servers(user_id: UUID) -> list[ServerSummary]:
    rows = await db.fetch(
        """select s.id, s.ticket_id, s.name, s.owner_id, s.freelancer_id, s.agreed_price,
                  s.status, s.brief_version, s.created_at, t.status as ticket_status,
                  po.full_name as client_name,
                  coalesce(nullif(btrim(fp.display_name), ''), pf.full_name) as freelancer_name
             from memberships m
             join servers s on s.id = m.server_id
             join tickets t on t.id = s.ticket_id
             left join profiles po on po.id = s.owner_id
             left join profiles pf on pf.id = s.freelancer_id
             left join freelancer_profiles fp on fp.user_id = s.freelancer_id
            where m.user_id = $1 and s.status <> 'archived'
            order by s.created_at desc""",
        user_id,
    )
    return [ServerSummary.model_validate(dict(r)) for r in rows]


async def get_server(server_id: UUID, user_id: UUID) -> ServerDetail:
    await require_member(db, server_id, user_id)
    s = await db.fetchrow(
        """select s.id, s.ticket_id, s.name, s.owner_id, s.freelancer_id, s.agreed_price,
                  s.status, s.brief, s.brief_version, s.created_at, t.status as ticket_status,
                  po.full_name as client_name,
                  coalesce(nullif(btrim(fp.display_name), ''), pf.full_name) as freelancer_name
             from servers s
             join tickets t on t.id = s.ticket_id
             left join profiles po on po.id = s.owner_id
             left join profiles pf on pf.id = s.freelancer_id
             left join freelancer_profiles fp on fp.user_id = s.freelancer_id
            where s.id = $1""",
        server_id,
    )
    channels = await db.fetch(
        "select id, server_id, name, kind, position, created_at from channels where server_id = $1 order by position, created_at",
        server_id,
    )
    members = await db.fetch(
        """select m.user_id, m.role,
                  coalesce(nullif(btrim(fp.display_name), ''), nullif(btrim(p.full_name), '')) as display_name
             from memberships m
             left join profiles p on p.id = m.user_id
             left join freelancer_profiles fp on fp.user_id = m.user_id
            where m.server_id = $1 order by m.joined_at""",
        server_id,
    )
    pending = await db.fetchval(
        "select count(*) from messages where server_id = $1 and kind = 'scope_flag' and metadata ->> 'status' in ('pending', 'open', 'pending_approval')",
        server_id,
    )
    crs = await db.fetch(
        """select id, server_id, scope_flag_message_id, proposed_item, quote, reason, price_delta,
                  milestone_title, status, client_accepted_at, freelancer_accepted_at, created_by, resolved_at, created_at
             from change_requests where server_id = $1 order by created_at desc""",
        server_id,
    )
    versions = await db.fetch(
        """select id, server_id, version, brief, change_request_id, created_by, created_at
             from brief_versions where server_id = $1 order by version desc""",
        server_id,
    )
    member_models = []
    for m in members:
        name = m["display_name"] or await lookup_user_display(m["user_id"])
        member_models.append(MemberOut(user_id=m["user_id"], role=m["role"], display_name=name))
    data = dict(s)
    data["client_name"] = data["client_name"] or next((m.display_name for m in member_models if m.user_id == s["owner_id"]), None)
    data["freelancer_name"] = data["freelancer_name"] or next((m.display_name for m in member_models if m.user_id == s["freelancer_id"]), None)
    return ServerDetail(
        **data,
        channels=[_channel_out(c) for c in channels],
        members=member_models,
        pending_scope_flags=pending,
        change_requests=[ChangeRequestOut.model_validate(dict(r)) for r in crs],
        brief_versions=[BriefVersionOut.model_validate(dict(v)) for v in versions],
    )


# ------------------------------------------------------------------------------ channels
async def create_channel(server_id: UUID, user_id: UUID, body: ChannelCreate) -> ChannelOut:
    async with db.transaction() as conn:
        await require_member(conn, server_id, user_id)
        await conn.fetchval("select id from servers where id = $1 for update", server_id)
        count = await conn.fetchval("select count(*) from channels where server_id = $1", server_id)
        if count >= MAX_CHANNELS_PER_SERVER:
            raise HTTPException(409, f"A server can have at most {MAX_CHANNELS_PER_SERVER} channels")
        try:
            row = await conn.fetchrow(
                """insert into channels (server_id, name, kind, position, created_by)
                   values ($1, $2, 'custom', (select coalesce(max(position), -1) + 1 from channels where server_id = $1), $3)
                   returning id, server_id, name, kind, position, created_at""",
                server_id, body.name, user_id,
            )
        except asyncpg.UniqueViolationError:
            raise HTTPException(409, f"A channel named #{body.name} already exists") from None
    return _channel_out(row)


async def delete_channel(server_id: UUID, channel_id: UUID, user_id: UUID) -> None:
    async with db.transaction() as conn:
        await require_member(conn, server_id, user_id)
        await conn.fetchval("select id from servers where id = $1 for update", server_id)
        if await conn.fetchval("select 1 from channels where id = $1 and server_id = $2", channel_id, server_id) is None:
            raise HTTPException(404, "Channel not found")
        if await conn.fetchval("select count(*) from channels where server_id = $1", server_id) <= 1:
            raise HTTPException(409, "Cannot delete the last remaining channel of a server")
        await conn.execute("delete from channels where id = $1", channel_id)


# ------------------------------------------------------------------------------ messages
_MSG_COLS = "id, seq, channel_id, server_id, author_id, kind, content, metadata, pinned, created_at"


async def _channel_server(channel_id: UUID) -> UUID:
    sid = await db.fetchval("select server_id from channels where id = $1", channel_id)
    if sid is None:
        raise HTTPException(404, "Channel not found")
    return sid


async def _server_name_map(server_id: UUID) -> dict[UUID, str]:
    rows = await db.fetch(
        """select m.user_id, coalesce(nullif(btrim(fp.display_name), ''), nullif(btrim(p.full_name), '')) as name
             from memberships m
             left join profiles p on p.id = m.user_id
             left join freelancer_profiles fp on fp.user_id = m.user_id
            where m.server_id = $1""",
        server_id,
    )
    return {r["user_id"]: r["name"] for r in rows if r["name"]}


async def post_message(server_id: UUID | None, channel_id: UUID, user_id: UUID, body: MessageCreate) -> MessageOut:
    sid = server_id or await _channel_server(channel_id)
    await require_member(db, sid, user_id)
    ch = await db.fetchrow("select id, kind from channels where id = $1 and server_id = $2", channel_id, sid)
    if ch is None:
        raise HTTPException(404, "Channel not found")
    if ch["kind"] == "requirements":
        raise HTTPException(403, "#requirements is read-only")
    meta = body.metadata or {}
    if body.kind == "file":
        from app.modules.uploads.service import verified_file_metadata  # local import: uploads -> db only

        meta = await verified_file_metadata(sid, user_id, meta)
    row = await db.fetchrow(
        f"insert into messages (channel_id, server_id, author_id, kind, content, metadata) values ($1, $2, $3, $4, $5, $6::jsonb) returning {_MSG_COLS}",
        channel_id, sid, user_id, body.kind, body.content, meta,
    )
    names = await _server_name_map(sid)
    return _message_out(row, names)


async def list_messages(server_id: UUID | None, channel_id: UUID, user_id: UUID, limit: int, before_seq: int | None) -> list[MessageOut]:
    sid = server_id or await _channel_server(channel_id)
    await require_member(db, sid, user_id)
    rows = await db.fetch(
        f"""select {_MSG_COLS} from messages
             where channel_id = $1 and server_id = $2 and ($3::bigint is null or seq < $3)
             order by seq desc limit $4""",
        channel_id, sid, before_seq, limit,
    )
    names = await _server_name_map(sid)
    return [_message_out(r, names) for r in reversed(rows)]


# ------------------------------------------------------------------------------ dual-approval scope changes
def append_change_request(brief: dict[str, Any], text: str, flag: dict[str, Any], flag_id: UUID, user_id: UUID) -> dict[str, Any]:
    """Pure: append a `change_request` item (unique id) to the brief dict in place and return the new item."""
    items: list[dict[str, Any]] = brief.setdefault("items", [])
    existing = {i.get("id") for i in items}
    n = sum(1 for i in items if i.get("status") == "change_request") + 1
    while f"cr{n}" in existing:
        n += 1
    item = {
        "id": f"cr{n}", "text": text, "status": "change_request", "category": "scope",
        "source_quote": flag.get("quote"), "source_message_id": flag.get("source_message_id"),
        "scope_flag_id": str(flag_id), "accepted_by": str(user_id),
    }
    items.append(item)
    crs: list[dict[str, Any]] = brief.setdefault("change_requests", [])
    crs.append({
        "id": item["id"],
        "title": text,
        "quote": flag.get("quote") or "",
        "created_at": datetime.now(timezone.utc).isoformat(),
    })
    return item


async def _commit_change_request_tx(conn: Any, server_row: Any, cr_row: Any, actor_id: UUID) -> tuple[dict[str, Any], int, UUID | None]:
    """Both client & freelancer have accepted -> append to brief, create brief_version, update pinned msg & milestone."""
    server_id = server_row["id"]
    brief: dict[str, Any] = dict(server_row["brief"])
    flag_meta: dict[str, Any] = {"quote": cr_row["quote"], "source_message_id": None}
    flag_id = cr_row["scope_flag_message_id"] or cr_row["id"]
    item = append_change_request(brief, cr_row["proposed_item"], flag_meta, flag_id, actor_id)

    milestone_id: UUID | None = None
    if cr_row["milestone_title"]:
        t_status = await conn.fetchval("select status from tickets where id = $1 for update", server_row["ticket_id"])
        if t_status not in MILESTONE_CREATABLE_STATES:
            raise HTTPException(409, f"Cannot add a milestone while the project is '{t_status}'")
        milestone_id = await conn.fetchval(
            """insert into milestones (server_id, title, description, position, is_change_request, created_by)
               values ($1, $2, $3, (select coalesce(max(position), 0) + 1 from milestones where server_id = $1), true, $4)
               returning id""",
            server_id, cr_row["milestone_title"][:200], cr_row["reason"] or "", actor_id,
        )
        item["milestone_id"] = str(milestone_id)
        deliverables = brief.setdefault("deliverables", [])
        deliverables.append({
            "id": f"dl_{item['id']}",
            "title": cr_row["milestone_title"][:200],
            "done": False,
            "source_item_id": item["id"],
            "is_change_request": True,
        })

    if cr_row["price_delta"] and cr_row["price_delta"] > 0:
        await conn.execute("update servers set agreed_price = agreed_price + $2 where id = $1", server_id, cr_row["price_delta"])
        await conn.execute("update tickets set agreed_price = coalesce(agreed_price, 0) + $2 where id = $1", server_row["ticket_id"], cr_row["price_delta"])

    next_ver = int(server_row["brief_version"]) + 1
    await conn.execute("update servers set brief = $2::jsonb, brief_version = $3 where id = $1", server_id, brief, next_ver)
    await conn.execute(
        """insert into brief_versions (server_id, version, brief, change_request_id, created_by)
           values ($1, $2, $3::jsonb, $4, $5)""",
        server_id, next_ver, brief, cr_row["id"], actor_id,
    )
    await conn.execute(
        """update messages set metadata = metadata || jsonb_build_object('brief', $2::jsonb, 'version', $3::int)
            where server_id = $1 and kind = 'brief' and pinned""",
        server_id, brief, next_ver,
    )
    await conn.execute(
        "update change_requests set status = 'accepted', resolved_at = now() where id = $1", cr_row["id"]
    )

    if cr_row["scope_flag_message_id"]:
        await conn.execute(
            "update messages set metadata = metadata || $2::jsonb || jsonb_build_object('resolved_at', now()) where id = $1",
            cr_row["scope_flag_message_id"],
            {
                "status": "accepted",
                "brief_item_id": item["id"],
                "brief_version": next_ver,
                "milestone_id": str(milestone_id) if milestone_id else None,
            },
        )
    await conn.execute(
        """insert into messages (channel_id, server_id, kind, content, metadata)
           select id, $1, 'system', $2, $3::jsonb from channels where server_id = $1 and kind = 'general' limit 1""",
        server_id,
        f"Scope change approved by both parties (Brief v{next_ver}): {cr_row['proposed_item']}",
        {"change_request_id": str(cr_row["id"]), "brief_version": next_ver},
    )
    return item, next_ver, milestone_id


async def resolve_scope_flag(server_id: UUID | None, user_id: UUID, body: ResolveScopeFlagRequest) -> ResolveScopeFlagResponse:
    if body.flag_id is None:
        raise HTTPException(422, "flag_id is required")
    async with db.transaction() as conn:
        if server_id is None:
            server_id = await conn.fetchval("select server_id from messages where id = $1 and kind = 'scope_flag'", body.flag_id)
            if server_id is None:
                raise HTTPException(404, "Scope flag not found")
        role = await require_member(conn, server_id, user_id)
        server = await conn.fetchrow(
            "select id, ticket_id, owner_id, freelancer_id, brief, brief_version from servers where id = $1 for update",
            server_id,
        )
        flag = await conn.fetchrow(
            "select id, channel_id, metadata from messages where id = $1 and server_id = $2 and kind = 'scope_flag' for update",
            body.flag_id, server_id,
        )
        if flag is None:
            raise HTTPException(404, "Scope flag not found")
        meta: dict[str, Any] = dict(flag["metadata"])
        if meta.get("status") in ("accepted", "dismissed"):
            raise HTTPException(409, f"Scope flag was already {meta.get('status')}")

        if body.action == "dismiss":
            await conn.execute(
                "update messages set metadata = metadata || $2::jsonb || jsonb_build_object('resolved_at', now()) where id = $1",
                body.flag_id, {"status": "dismissed", "resolved_by": str(user_id)},
            )
            await conn.execute(
                "update change_requests set status = 'dismissed', resolved_at = now() where scope_flag_message_id = $1 and status = 'pending'",
                body.flag_id,
            )
            return ResolveScopeFlagResponse(flag_id=body.flag_id, status="dismissed")

        # ---- accept: create/update change_request & record this party's approval
        cr = await conn.fetchrow(
            "select * from change_requests where scope_flag_message_id = $1 and status = 'pending' for update",
            body.flag_id,
        )
        if cr is None:
            text = (body.item_text or meta.get("proposed_item") or "").strip()
            if not text:
                raise HTTPException(422, "The flag has no proposed item; supply `item_text`")
            ms_title = body.milestone.title.strip() if (body.create_milestone and body.milestone) else text[:200]
            price_delta = body.milestone.amount if (body.create_milestone and body.milestone and body.milestone.amount) else 0
            cr = await conn.fetchrow(
                """insert into change_requests (server_id, scope_flag_message_id, proposed_item, quote, reason, price_delta, milestone_title, created_by)
                   values ($1, $2, $3, $4, $5, $6, $7, $8) returning *""",
                server_id, body.flag_id, text, meta.get("quote"), meta.get("reason"), price_delta, ms_title, user_id,
            )

        is_owner = server["owner_id"] == user_id or role == "owner"
        col = "client_accepted_at" if is_owner else "freelancer_accepted_at"
        cr = await conn.fetchrow(
            f"update change_requests set {col} = coalesce({col}, now()) where id = $1 returning *",
            cr["id"],
        )

        both = cr["client_accepted_at"] is not None and cr["freelancer_accepted_at"] is not None
        if not both:
            await conn.execute(
                "update messages set metadata = metadata || $2::jsonb where id = $1",
                body.flag_id,
                {
                    "status": "pending_approval",
                    "change_request_id": str(cr["id"]),
                    "client_accepted": cr["client_accepted_at"] is not None,
                    "freelancer_accepted": cr["freelancer_accepted_at"] is not None,
                },
            )
            return ResolveScopeFlagResponse(
                flag_id=body.flag_id,
                status="pending_approval",
                change_request=ChangeRequestOut.model_validate(dict(cr)),
            )

        item, next_ver, milestone_id = await _commit_change_request_tx(conn, server, cr, user_id)
        cr = await conn.fetchrow("select * from change_requests where id = $1", cr["id"])
        return ResolveScopeFlagResponse(
            flag_id=body.flag_id,
            status="accepted",
            change_request=ChangeRequestOut.model_validate(dict(cr)),
            brief_item=item,
            brief_version=next_ver,
            milestone_id=milestone_id,
        )


async def accept_change_request(change_request_id: UUID, user_id: UUID) -> ResolveScopeFlagResponse:
    """Dual-approval endpoint: POST /api/v1/change-requests/{id}/accept."""
    async with db.transaction() as conn:
        cr = await conn.fetchrow("select * from change_requests where id = $1 for update", change_request_id)
        if cr is None:
            raise HTTPException(404, "Change request not found")
        if cr["status"] != "pending":
            raise HTTPException(409, f"Change request is already {cr['status']}")
        role = await require_member(conn, cr["server_id"], user_id)
        server = await conn.fetchrow(
            "select id, ticket_id, owner_id, freelancer_id, brief, brief_version from servers where id = $1 for update",
            cr["server_id"],
        )
        is_owner = server["owner_id"] == user_id or role == "owner"
        col = "client_accepted_at" if is_owner else "freelancer_accepted_at"
        cr = await conn.fetchrow(
            f"update change_requests set {col} = coalesce({col}, now()) where id = $1 returning *",
            change_request_id,
        )
        flag_id = cr["scope_flag_message_id"] or cr["id"]
        if cr["client_accepted_at"] is None or cr["freelancer_accepted_at"] is None:
            if cr["scope_flag_message_id"]:
                await conn.execute(
                    "update messages set metadata = metadata || $2::jsonb where id = $1",
                    cr["scope_flag_message_id"],
                    {
                        "status": "pending_approval",
                        "change_request_id": str(cr["id"]),
                        "client_accepted": cr["client_accepted_at"] is not None,
                        "freelancer_accepted": cr["freelancer_accepted_at"] is not None,
                    },
                )
            return ResolveScopeFlagResponse(
                flag_id=flag_id,
                status="pending_approval",
                change_request=ChangeRequestOut.model_validate(dict(cr)),
            )

        item, next_ver, milestone_id = await _commit_change_request_tx(conn, server, cr, user_id)
        cr = await conn.fetchrow("select * from change_requests where id = $1", cr["id"])
        return ResolveScopeFlagResponse(
            flag_id=flag_id,
            status="accepted",
            change_request=ChangeRequestOut.model_validate(dict(cr)),
            brief_item=item,
            brief_version=next_ver,
            milestone_id=milestone_id,
        )


async def list_brief_versions(server_id: UUID, user_id: UUID) -> list[BriefVersionOut]:
    await require_member(db, server_id, user_id)
    rows = await db.fetch(
        "select id, server_id, version, brief, change_request_id, created_by, created_at from brief_versions where server_id = $1 order by version desc",
        server_id,
    )
    return [BriefVersionOut.model_validate(dict(r)) for r in rows]
