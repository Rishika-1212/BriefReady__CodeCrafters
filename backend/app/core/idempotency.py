"""Duplicate-submission protection for business POSTs (tickets, proposals, milestones, reviews, disputes).

Two layers, both keyed per verified user + action and stored in the shared rate-limit store (Redis/Upstash or memory):

* `Idempotency-Key: <8-128 chars>` header (API clients / retries): the first response is stored for
  IDEMPOTENCY_KEY_TTL_S and replayed for the same key; the same key with a different body -> 422.
* No header (browser double-clicks, double submits): an identical request body to the same URL within
  IDEMPOTENCY_DUPLICATE_WINDOW_S replays the original response instead of creating a second record.

While the first request is still running, a duplicate gets 409. A failed request releases its key so the user can retry.
Replays carry `Idempotent-Replayed: true`. Database unique constraints remain the last line of defence.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
from typing import Annotated, Any, Awaitable, Callable, TypeVar

from fastapi import Depends, HTTPException, Request, Response, status
from pydantic import BaseModel

from app.core.config import get_settings
from app.core.rate_limit import RateLimitStoreError, get_store, request_identity

logger = logging.getLogger(__name__)
M = TypeVar("M", bound=BaseModel)
_KEY_RE = re.compile(r"^[A-Za-z0-9_\-:.]{8,128}$")
PENDING_TTL_MS = 120_000  # upper bound for a single business request


class IdempotencyGuard:
    def __init__(self, store_key: str | None, fingerprint: str, ttl_ms: int, explicit: bool, response: Response):
        self.store_key = store_key
        self.fingerprint = fingerprint
        self.ttl_ms = ttl_ms
        self.explicit = explicit
        self.response = response

    async def run(self, fn: Callable[[], Awaitable[M]], model: type[M]) -> M:
        if self.store_key is None:
            return await fn()
        store = get_store()
        pending = json.dumps({"state": "pending", "fp": self.fingerprint})
        try:
            claimed = await store.set_nx(self.store_key, pending, max(PENDING_TTL_MS, self.ttl_ms))
            if not claimed:
                existing = await store.get(self.store_key)
                if existing is None:  # expired between the two calls
                    claimed = await store.set_nx(self.store_key, pending, max(PENDING_TTL_MS, self.ttl_ms))
                else:
                    return self._replay(json.loads(existing), model)
        except RateLimitStoreError as exc:
            logger.warning("idempotency store unavailable, processing without duplicate check: %s", exc)
            return await fn()
        if not claimed:
            raise HTTPException(status.HTTP_409_CONFLICT, "An identical request is already being processed")

        try:
            result = await fn()
        except BaseException:
            await self._release()
            raise
        try:
            done = json.dumps({"state": "done", "fp": self.fingerprint, "body": result.model_dump(mode="json")})
            await store.set(self.store_key, done, self.ttl_ms)
        except RateLimitStoreError as exc:
            logger.warning("could not store idempotent response: %s", exc)
        return result

    def _replay(self, entry: dict[str, Any], model: type[M]) -> M:
        if self.explicit and entry.get("fp") != self.fingerprint:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, "This Idempotency-Key was already used for a different request"
            )
        if entry.get("state") != "done":
            raise HTTPException(status.HTTP_409_CONFLICT, "An identical request is already being processed")
        self.response.headers["Idempotent-Replayed"] = "true"
        return model.model_validate(entry["body"])

    async def _release(self) -> None:
        try:
            await get_store().delete(self.store_key)  # type: ignore[arg-type]
        except RateLimitStoreError as exc:
            logger.warning("could not release idempotency key: %s", exc)


def idempotent(action: str) -> Callable[..., Awaitable[IdempotencyGuard]]:
    async def dependency(request: Request, response: Response) -> IdempotencyGuard:
        body = await request.body()
        fingerprint = hashlib.sha256(request.url.path.encode() + b"\n" + body).hexdigest()
        identity = await request_identity(request)
        if identity.kind != "user":  # unauthenticated -> the auth dependency rejects it anyway
            return IdempotencyGuard(None, fingerprint, 0, False, response)
        s = get_settings()
        prefix = f"{s.rate_limit_key_prefix}:idem:{{{identity.key}}}:{action}"
        header = request.headers.get("idempotency-key")
        if header is not None:
            if not _KEY_RE.match(header):
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST, "Idempotency-Key must be 8-128 characters of letters, digits or -_:."
                )
            return IdempotencyGuard(f"{prefix}:k:{header}", fingerprint, s.idempotency_key_ttl_s * 1000, True, response)
        if s.idempotency_duplicate_window_s <= 0:
            return IdempotencyGuard(None, fingerprint, 0, False, response)
        return IdempotencyGuard(
            f"{prefix}:b:{fingerprint}", fingerprint, s.idempotency_duplicate_window_s * 1000, False, response
        )

    return dependency


def Idempotent(action: str) -> Any:  # noqa: N802 - reads like a type in endpoint signatures
    return Annotated[IdempotencyGuard, Depends(idempotent(action))]
