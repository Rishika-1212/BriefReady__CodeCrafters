"""Deliverable uploads through server-issued, single-use Supabase Storage signed upload URLs.

Flow: client asks `POST /servers/{id}/uploads` -> API checks membership, size, MIME type, per-user rate limit and the
project's storage quota, then mints a signed upload URL for `<server_id>/<user_id>/<random>-<name>` -> the browser
uploads the bytes directly to Storage -> the client posts a `file` message whose path the API verifies against the
stored object (trusted size/MIME from Storage, quota re-check) -> failed message creation calls `discard_upload`, and a
worker sweep removes anything never attached. Direct client inserts into the bucket are disabled (migration 010), and
the bucket itself enforces the 25 MB limit and the MIME allow-list, so these checks cannot be skipped.
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from typing import Any
from uuid import UUID

from fastapi import HTTPException, status

from app.core.config import get_settings
from app.core.db import db, get_supabase_admin
from app.modules.uploads.schemas import UploadRequest, UploadTicket

logger = logging.getLogger(__name__)

SIGNED_UPLOAD_TTL_S = 2 * 3600  # fixed by Supabase Storage
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
UPLOAD_PATH_RE = re.compile(rf"^({_UUID})/({_UUID})/[0-9a-f]{{32}}-[A-Za-z0-9_.\-]{{1,120}}$")


def _mb(n: int) -> str:
    return f"{n / (1024 * 1024):.0f} MB" if n < 1024 ** 3 else f"{n / 1024 ** 3:.1f} GB"


def normalize_mime(content_type: str) -> str:
    return content_type.split(";", 1)[0].strip().lower()


def safe_filename(name: str) -> str:
    base = re.split(r"[\\/]", name)[-1]
    base = re.sub(r"[^A-Za-z0-9_.\-]+", "_", base).strip("._") or "file"
    if len(base) > 120:
        stem, dot, ext = base.rpartition(".")
        ext = ext[:16] if dot else ""
        base = (stem if dot else base)[: 120 - len(ext) - 1].rstrip("._") + (f".{ext}" if ext else "")
    return base


def build_object_path(server_id: UUID, user_id: UUID, filename: str) -> str:
    return f"{server_id}/{user_id}/{uuid.uuid4().hex}-{safe_filename(filename)}"


def owns_upload_path(path: str, server_id: UUID, user_id: UUID) -> bool:
    m = UPLOAD_PATH_RE.match(path or "")
    return bool(m) and m.group(1) == str(server_id) and m.group(2) == str(user_id)


def validate_upload(body: UploadRequest) -> str:
    """Trusted-side size/MIME validation; returns the normalized MIME type."""
    s = get_settings()
    if body.size > s.upload_max_bytes:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"Files can be up to {_mb(s.upload_max_bytes)}. Share a link for anything larger.",
        )
    mime = normalize_mime(body.content_type)
    if mime not in s.upload_allowed_mime_set:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, f"Files of type {mime!r} can't be uploaded here.")
    return mime


async def _require_member(server_id: UUID, user_id: UUID) -> None:
    if await db.fetchval("select 1 from memberships where server_id = $1 and user_id = $2", server_id, user_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Server not found")


async def project_usage_bytes(server_id: UUID) -> int:
    return int(
        await db.fetchval(
            """select coalesce(sum((metadata ->> 'size')::bigint), 0)
                 from storage.objects where bucket_id = $1 and name like $2""",
            get_settings().upload_bucket, f"{server_id}/%",
        )
        or 0
    )


def _quota_error(used: int) -> HTTPException:
    quota = get_settings().upload_project_quota_bytes
    return HTTPException(
        status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        f"This project has used {_mb(used)} of its {_mb(quota)} storage. Share a link or remove old files.",
    )


# ------------------------------------------------------------------------------ Storage (service role, server-side only)
async def _create_signed_upload(path: str) -> dict[str, Any]:
    bucket = get_settings().upload_bucket
    try:
        return await asyncio.to_thread(get_supabase_admin().storage.from_(bucket).create_signed_upload_url, path)
    except Exception as exc:  # noqa: BLE001 - storage3 raises several exception types
        logger.error("signed upload URL failed for %s: %s", path, exc)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "File storage is unavailable, please try again") from exc


async def remove_objects(paths: list[str]) -> None:
    if not paths:
        return
    bucket = get_settings().upload_bucket
    await asyncio.to_thread(get_supabase_admin().storage.from_(bucket).remove, paths)


async def stored_object(path: str) -> dict[str, Any] | None:
    row = await db.fetchrow(
        """select (metadata ->> 'size')::bigint as size, metadata ->> 'mimetype' as mimetype
             from storage.objects where bucket_id = $1 and name = $2""",
        get_settings().upload_bucket, path,
    )
    return dict(row) if row else None


# ------------------------------------------------------------------------------ API operations
async def create_upload(server_id: UUID, user_id: UUID, body: UploadRequest) -> UploadTicket:
    await _require_member(server_id, user_id)
    validate_upload(body)
    s = get_settings()
    used = await project_usage_bytes(server_id)
    if used + body.size > s.upload_project_quota_bytes:
        raise _quota_error(used)
    path = build_object_path(server_id, user_id, body.filename)
    signed = await _create_signed_upload(path)
    return UploadTicket(
        bucket=s.upload_bucket,
        path=path,
        token=signed["token"],
        signed_url=signed.get("signed_url") or signed.get("signedUrl") or "",
        expires_in=SIGNED_UPLOAD_TTL_S,
        max_bytes=s.upload_max_bytes,
    )


async def is_attached(path: str) -> bool:
    return await db.fetchval(
        "select 1 from messages where kind = 'file' and metadata ->> 'path' = $1 limit 1", path
    ) is not None


async def discard_upload(server_id: UUID, user_id: UUID, path: str) -> None:
    """Delete an upload whose message was never created (only the uploader, only while unattached)."""
    await _require_member(server_id, user_id)
    if not owns_upload_path(path, server_id, user_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only remove your own unattached uploads")
    if await is_attached(path):
        raise HTTPException(status.HTTP_409_CONFLICT, "This file is already shared in the chat")
    try:
        await remove_objects([path])
    except Exception as exc:  # noqa: BLE001
        logger.warning("discard of %s failed (the orphan sweep will retry): %s", path, exc)


async def verified_file_metadata(server_id: UUID, user_id: UUID, meta: dict[str, Any]) -> dict[str, Any]:
    """For `file` messages: the path must be the caller's own upload in this server, present in Storage, not yet
    attached, and within quota. Returns metadata rebuilt from trusted values (Storage), not from the client."""
    path = str(meta.get("path") or "")
    if not owns_upload_path(path, server_id, user_id):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "File messages must reference your own upload in this project")
    obj = await stored_object(path)
    if obj is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The upload was not found. Please upload the file again.")
    if await is_attached(path):
        raise HTTPException(status.HTTP_409_CONFLICT, "This file is already shared in the chat")
    s = get_settings()
    size = int(obj["size"] or 0)
    mime = normalize_mime(obj["mimetype"] or "")
    problem: HTTPException | None = None
    if size > s.upload_max_bytes:
        problem = HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, f"Files can be up to {_mb(s.upload_max_bytes)}.")
    elif mime not in s.upload_allowed_mime_set:
        problem = HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, f"Files of type {mime!r} can't be uploaded here.")
    else:
        used = await project_usage_bytes(server_id)
        if used > s.upload_project_quota_bytes:
            problem = _quota_error(used - size)
    if problem is not None:
        try:
            await remove_objects([path])
        except Exception as exc:  # noqa: BLE001
            logger.warning("could not remove rejected upload %s: %s", path, exc)
        raise problem
    name = str(meta.get("name") or path.split("/")[-1].split("-", 1)[-1])[:255]
    return {"name": name, "size": size, "path": path, "mime_type": mime, "url": None}


async def sweep_orphan_uploads(limit: int = 200) -> int:
    """Worker task: delete uploads older than UPLOAD_ORPHAN_TTL_S that no `file` message references."""
    s = get_settings()
    rows = await db.fetch(
        """select o.name from storage.objects o
            where o.bucket_id = $1
              and o.created_at < now() - make_interval(secs => $2)
              and o.name ~ $3
              and not exists (select 1 from public.messages m where m.kind = 'file' and m.metadata ->> 'path' = o.name)
            order by o.created_at
            limit $4""",
        s.upload_bucket, float(s.upload_orphan_ttl_s), UPLOAD_PATH_RE.pattern, limit,
    )
    paths = [r["name"] for r in rows]
    if paths:
        await remove_objects(paths)
        logger.info("removed %d orphaned upload(s)", len(paths))
    return len(paths)
