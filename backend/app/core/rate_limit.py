"""Centralized rate limiting (one service for every endpoint).

* Store: Upstash Redis over its REST API (shared, atomic across all API instances; plain `httpx`, no new dependency)
  or an in-process store for local development / tests. Counters carry a TTL, so expired windows clean themselves up.
* Algorithm: fixed windows that start at the first hit. All rules of a request (global + endpoint policy, e.g.
  "120/1m" + "5/10m,20/1h") are checked and incremented in ONE atomic Lua script: if any rule is exhausted nothing is
  incremented, and the caller learns how long until that window resets (-> `Retry-After`).
* Identity: the verified Supabase user id (`sub` of a valid JWT); unauthenticated callers fall back to the client IP.
  Run uvicorn with `--proxy-headers --forwarded-allow-ips=<proxy>` behind a proxy so `request.client` is the real IP.
* Usage: every API router gets `Depends(enforce_rate_limit)` (see main.py); endpoints that need a stricter policy are
  marked with `@rate_limited("ai_brief")`. The dependency applies the global rule and that policy in one round trip.
"""
from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Callable, Protocol, TypeVar

import httpx
from fastapi import HTTPException, Request, status

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)

# ------------------------------------------------------------------------------------------------ rules & policies
_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400}
_RULE_RE = re.compile(r"^\s*(\d+)\s*/\s*(\d*)\s*([smhd])\s*$", re.IGNORECASE)


@dataclass(frozen=True)
class Rule:
    limit: int
    window_s: int

    def describe(self) -> str:
        return f"{self.limit} per {_window_text(self.window_s)}"


def _window_text(seconds: int) -> str:
    for unit, size, word in (("d", 86400, "day"), ("h", 3600, "hour"), ("m", 60, "minute"), ("s", 1, "second")):
        if seconds % size == 0:
            n = seconds // size
            return word if n == 1 else f"{n} {word}s"
    return f"{seconds} seconds"


def parse_rules(spec: str | None) -> tuple[Rule, ...]:
    """'5/10m,20/1h' -> (Rule(5, 600), Rule(20, 3600)). Empty / 'off' / 'none' -> no rules (policy disabled)."""
    if spec is None or spec.strip().lower() in ("", "off", "none", "disabled", "0"):
        return ()
    rules: list[Rule] = []
    for part in spec.split(","):
        m = _RULE_RE.match(part)
        if not m:
            raise ValueError(f"invalid rate-limit rule {part!r} (expected e.g. '5/10m')")
        limit, n, unit = int(m.group(1)), int(m.group(2) or 1), m.group(3).lower()
        window = n * _UNITS[unit]
        if limit < 1 or window < 1:
            raise ValueError(f"invalid rate-limit rule {part!r}")
        rules.append(Rule(limit, window))
    return tuple(rules)


@dataclass(frozen=True)
class Policy:
    name: str
    label: str  # user-facing noun for 429 messages, e.g. "AI brief analyses"
    rules: tuple[Rule, ...]


# name -> (settings attribute, label)
_POLICY_DEFS: dict[str, tuple[str, str]] = {
    "global_user": ("rate_limit_global_user", "API requests"),
    "global_ip": ("rate_limit_global_ip", "unauthenticated requests"),
    "ai_brief": ("rate_limit_ai_brief", "AI brief analyses"),
    "ai_proposal": ("rate_limit_ai_proposal", "AI proposal drafts"),
    "upload": ("rate_limit_upload", "file uploads"),
    "chat": ("rate_limit_chat", "chat messages"),
    "search": ("rate_limit_search", "searches"),
    "matches": ("rate_limit_matches", "freelancer match requests"),
    "ticket_create": ("rate_limit_ticket_create", "new tickets"),
    "proposal_submit": ("rate_limit_proposal_submit", "proposal submissions"),
    "milestone": ("rate_limit_milestone", "milestone actions"),
    "review": ("rate_limit_review", "reviews"),
    "dispute": ("rate_limit_dispute", "disputes"),
    "plan": ("rate_limit_plan", "plan actions"),
    "plan_ai": ("rate_limit_plan_ai", "AI plan generations"),
    "profile_write": ("rate_limit_profile_write", "profile updates"),
}
POLICY_NAMES = frozenset(_POLICY_DEFS)


def build_policies(s: Settings) -> dict[str, Policy]:
    return {name: Policy(name, label, parse_rules(getattr(s, attr))) for name, (attr, label) in _POLICY_DEFS.items()}


@lru_cache
def get_policies() -> dict[str, Policy]:
    return build_policies(get_settings())


F = TypeVar("F", bound=Callable[..., Any])


def rate_limited(policy: str) -> Callable[[F], F]:
    """Mark an endpoint with a stricter policy (applied on top of the global limit by `enforce_rate_limit`).

    Place it *below* the `@router.post(...)` decorator. Several endpoints may share a policy (they share its counters).
    """
    if policy not in POLICY_NAMES:
        raise ValueError(f"unknown rate-limit policy {policy!r}")

    def deco(fn: F) -> F:
        fn.__rate_limit_policy__ = policy  # type: ignore[attr-defined]
        return fn

    return deco


# ------------------------------------------------------------------------------------------------ stores
@dataclass(frozen=True)
class HitResult:
    allowed: bool
    retry_after_ms: int = 0
    rule_index: int = -1  # which rule was exhausted


class RateLimitStoreError(RuntimeError):
    """The shared store could not be reached (network/auth/script error)."""


class RateLimitStore(Protocol):
    async def hit(self, keys: list[str], rules: list[Rule], cost: int = 1) -> HitResult: ...
    async def set_nx(self, key: str, value: str, ttl_ms: int) -> bool: ...
    async def get(self, key: str) -> str | None: ...
    async def set(self, key: str, value: str, ttl_ms: int) -> None: ...
    async def delete(self, key: str) -> None: ...
    async def aclose(self) -> None: ...


# Atomic multi-window check-then-increment. KEYS[i] pairs with ARGV[2i-1]=limit, ARGV[2i]=window_ms; ARGV[#]=cost.
# Returns {1} when allowed, or {0, rule_index, retry_after_ms} when a rule is exhausted (nothing is incremented).
HIT_SCRIPT = """
local cost = tonumber(ARGV[#ARGV])
for i = 1, #KEYS do
  local limit = tonumber(ARGV[2 * i - 1])
  local count = tonumber(redis.call('GET', KEYS[i]) or '0')
  if count + cost > limit then
    local ttl = redis.call('PTTL', KEYS[i])
    if ttl < 0 then
      ttl = tonumber(ARGV[2 * i])
      redis.call('PEXPIRE', KEYS[i], ttl)
    end
    return {0, i, ttl}
  end
end
for i = 1, #KEYS do
  local count = redis.call('INCRBY', KEYS[i], cost)
  if count == cost or redis.call('PTTL', KEYS[i]) < 0 then
    redis.call('PEXPIRE', KEYS[i], ARGV[2 * i])
  end
end
return {1}
"""


class MemoryStore:
    """Single-process store (dev/tests). Same semantics as the Redis script; NOT shared between instances."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._data: dict[str, tuple[Any, float]] = {}  # key -> (value, expires_at)
        self._lock = asyncio.Lock()
        self._ops = 0

    def _now_ms(self) -> float:
        return self._clock() * 1000.0

    def _live(self, key: str, now: float) -> Any | None:
        item = self._data.get(key)
        if item is None:
            return None
        if item[1] <= now:
            del self._data[key]
            return None
        return item[0]

    def _sweep(self, now: float) -> None:
        self._ops += 1
        if self._ops % 256 == 0 or len(self._data) > 50_000:
            for k in [k for k, (_, exp) in self._data.items() if exp <= now]:
                del self._data[k]

    async def hit(self, keys: list[str], rules: list[Rule], cost: int = 1) -> HitResult:
        async with self._lock:
            now = self._now_ms()
            self._sweep(now)
            for i, (key, rule) in enumerate(zip(keys, rules)):
                count = self._live(key, now) or 0
                if count + cost > rule.limit:
                    retry = self._data[key][1] - now if key in self._data else rule.window_s * 1000
                    return HitResult(False, max(1, int(math.ceil(retry))), i)
            for key, rule in zip(keys, rules):
                count = self._live(key, now)
                if count is None:
                    self._data[key] = (cost, now + rule.window_s * 1000)
                else:
                    self._data[key] = (count + cost, self._data[key][1])
            return HitResult(True)

    async def set_nx(self, key: str, value: str, ttl_ms: int) -> bool:
        async with self._lock:
            now = self._now_ms()
            if self._live(key, now) is not None:
                return False
            self._data[key] = (value, now + ttl_ms)
            return True

    async def get(self, key: str) -> str | None:
        async with self._lock:
            return self._live(key, self._now_ms())

    async def set(self, key: str, value: str, ttl_ms: int) -> None:
        async with self._lock:
            self._data[key] = (value, self._now_ms() + ttl_ms)

    async def delete(self, key: str) -> None:
        async with self._lock:
            self._data.pop(key, None)

    async def aclose(self) -> None:
        self._data.clear()


class UpstashStore:
    """Upstash Redis via its REST API (`POST <url>` with a JSON command array). Token stays server-side."""

    def __init__(self, url: str, token: str, timeout_s: float = 2.0, transport: httpx.AsyncBaseTransport | None = None):
        self._client = httpx.AsyncClient(
            base_url=url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout_s,
            transport=transport,
        )

    async def _cmd(self, *args: Any) -> Any:
        try:
            r = await self._client.post("/", json=[str(a) for a in args])
        except httpx.HTTPError as exc:
            raise RateLimitStoreError(f"Upstash unreachable: {type(exc).__name__}") from exc
        try:
            data = r.json()
        except ValueError as exc:
            raise RateLimitStoreError(f"Upstash returned HTTP {r.status_code}") from exc
        if r.status_code >= 400 or "error" in data:
            raise RateLimitStoreError(f"Upstash error (HTTP {r.status_code}): {data.get('error', '')}"[:300])
        return data.get("result")

    async def hit(self, keys: list[str], rules: list[Rule], cost: int = 1) -> HitResult:
        argv: list[Any] = []
        for rule in rules:
            argv += [rule.limit, rule.window_s * 1000]
        res = await self._cmd("EVAL", HIT_SCRIPT, len(keys), *keys, *argv, cost)
        if not isinstance(res, list) or not res:
            raise RateLimitStoreError(f"unexpected script result {res!r}")
        if int(res[0]) == 1:
            return HitResult(True)
        return HitResult(False, max(1, int(res[2])), int(res[1]) - 1)

    async def set_nx(self, key: str, value: str, ttl_ms: int) -> bool:
        return (await self._cmd("SET", key, value, "NX", "PX", ttl_ms)) == "OK"

    async def get(self, key: str) -> str | None:
        return await self._cmd("GET", key)

    async def set(self, key: str, value: str, ttl_ms: int) -> None:
        await self._cmd("SET", key, value, "PX", ttl_ms)

    async def delete(self, key: str) -> None:
        await self._cmd("DEL", key)

    async def aclose(self) -> None:
        await self._client.aclose()


_store: RateLimitStore | None = None


def build_store(s: Settings) -> RateLimitStore:
    wants_upstash = s.rate_limit_backend == "upstash" or (
        s.rate_limit_backend == "auto" and s.upstash_redis_rest_url and s.upstash_redis_rest_token
    )
    if wants_upstash:
        if not (s.upstash_redis_rest_url and s.upstash_redis_rest_token):
            raise RuntimeError("RATE_LIMIT_BACKEND=upstash needs UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN")
        return UpstashStore(s.upstash_redis_rest_url, s.upstash_redis_rest_token, s.upstash_timeout_s)
    if s.app_env in ("staging", "production") and s.rate_limit_enabled:
        logger.warning(
            "Rate limiting uses the in-process memory store: limits are per instance, not shared. "
            "Set UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN for multi-instance deployments."
        )
    return MemoryStore()


def get_store() -> RateLimitStore:
    global _store
    if _store is None:
        _store = build_store(get_settings())
    return _store


def set_store(store: RateLimitStore | None) -> None:
    """Swap the store (tests) or reset it so the next call rebuilds from settings."""
    global _store
    _store = store


async def close_store() -> None:
    global _store
    if _store is not None:
        await _store.aclose()
        _store = None


# ------------------------------------------------------------------------------------------------ identity
@dataclass(frozen=True)
class Identity:
    kind: str  # "user" | "ip"
    value: str

    @property
    def key(self) -> str:
        return f"{self.kind}:{self.value}"


def _bearer_token(request: Request) -> str | None:
    auth = request.headers.get("authorization") or ""
    scheme, _, token = auth.partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else None


async def verified_claims(request: Request) -> dict[str, Any] | None:
    """Verify the request's bearer token once per request (cached on request.state; reused by `current_user`)."""
    token = _bearer_token(request)
    if token is None:
        return None
    cached = getattr(request.state, "auth_claims", None)
    if cached is not None and cached[0] == token:
        return cached[1]
    from app.core.auth import decode_access_token  # local import: auth imports db, avoid cycles at import time
    import jwt

    try:
        claims: dict[str, Any] | None = await decode_access_token(token)
    except (jwt.PyJWTError, ValueError):
        claims = None
    request.state.auth_claims = (token, claims)
    return claims


def client_ip(request: Request) -> str:
    return request.client.host if request.client and request.client.host else "unknown"


async def request_identity(request: Request) -> Identity:
    cached = getattr(request.state, "rl_identity", None)
    if cached is not None:
        return cached
    claims = await verified_claims(request)
    sub = claims.get("sub") if claims else None
    ident = Identity("user", str(sub)) if sub else Identity("ip", client_ip(request))
    request.state.rl_identity = ident
    return ident


# ------------------------------------------------------------------------------------------------ enforcement
def _retry_text(seconds: int) -> str:
    if seconds < 60:
        return f"{seconds} second{'s' if seconds != 1 else ''}"
    minutes = math.ceil(seconds / 60)
    if minutes < 60:
        return f"{minutes} minute{'s' if minutes != 1 else ''}"
    hours = math.ceil(minutes / 60)
    return f"{hours} hour{'s' if hours != 1 else ''}"


def too_many_requests(policy: Policy, rule: Rule, retry_after_s: int) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=(
            f"Too many {policy.label}: the limit is {rule.describe()}. "
            f"Please try again in {_retry_text(retry_after_s)}."
        ),
        headers={"Retry-After": str(retry_after_s)},
    )


def counter_key(identity: Identity, policy: str, rule: Rule) -> str:
    # `{identity}` is a Redis hash tag: all keys of one caller live in one slot, so the multi-key script is cluster-safe.
    return f"{get_settings().rate_limit_key_prefix}:rl:{{{identity.key}}}:{policy}:{rule.window_s}"


async def check_limits(identity: Identity, policy_names: list[str]) -> None:
    """Atomically count one request against every rule of the given policies; raise 429 if any is exhausted."""
    policies = get_policies()
    pairs: list[tuple[Policy, Rule]] = [(policies[n], r) for n in policy_names for r in policies[n].rules]
    if not pairs:
        return
    keys = [counter_key(identity, p.name, r) for p, r in pairs]
    try:
        res = await get_store().hit(keys, [r for _, r in pairs])
    except RateLimitStoreError as exc:
        if get_settings().rate_limit_fail_open:
            logger.warning("rate limit store unavailable, allowing request: %s", exc)
            return
        logger.error("rate limit store unavailable, rejecting request: %s", exc)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Service temporarily unavailable, please retry shortly") from exc
    if not res.allowed:
        policy, rule = pairs[res.rule_index]
        raise too_many_requests(policy, rule, max(1, math.ceil(res.retry_after_ms / 1000)))


async def enforce_rate_limit(request: Request) -> None:
    """Router-level dependency: global per-user / per-IP limit + the endpoint's `@rate_limited` policy."""
    s = get_settings()
    if not s.rate_limit_enabled:
        return
    identity = await request_identity(request)
    if identity.kind == "user":
        names = ["global_user"]
        policy = getattr(request.scope.get("endpoint"), "__rate_limit_policy__", None)
        if policy:
            names.append(policy)
    else:
        # Unauthenticated callers only reach 401s on this API (every route needs a token): one strict per-IP bucket.
        names = ["global_ip"]
    await check_limits(identity, names)
