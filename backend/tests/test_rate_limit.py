"""Central rate limiting, duplicate-submission guard and upload authorization (no DB / Redis / network needed)."""
from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import httpx
import jwt
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.core import rate_limit as rl
from app.core.config import get_settings
from app.core.db import db

SECRET = "test-jwt-secret-test-jwt-secret-1234567890"
ISS = "http://localhost:54321/auth/v1"
USER_A = "6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11"
USER_B = "0b6c3a55-3d0f-4a8e-9f0e-2b1e6a9d7c42"
SERVER = "3c9f0a8e-1b2d-4e5f-8a7b-6c5d4e3f2a1b"


def token(sub: str = USER_A, **over) -> str:
    claims = {"sub": sub, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 600, "role": "authenticated"}
    claims.update(over)
    return jwt.encode(claims, SECRET, algorithm="HS256")


def auth(sub: str = USER_A) -> dict[str, str]:
    return {"Authorization": f"Bearer {token(sub)}"}


class FakeClock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def limits(monkeypatch):
    """Enable rate limiting against a fresh in-memory store with a controllable clock."""
    s = get_settings()

    def configure(**over):
        for k, v in over.items():
            monkeypatch.setattr(s, k, v)
        rl.get_policies.cache_clear()

    monkeypatch.setattr(s, "rate_limit_enabled", True)
    monkeypatch.setattr(s, "rate_limit_fail_open", True)
    clock = FakeClock()
    store = rl.MemoryStore(clock)
    rl.set_store(store)
    rl.get_policies.cache_clear()
    yield SimpleNamespace(configure=configure, clock=clock, store=store, settings=s)
    rl.set_store(None)
    rl.get_policies.cache_clear()


@pytest.fixture
def client():
    from app.main import create_app

    return TestClient(create_app())


def stub_brief_analyze(monkeypatch):
    """The AI endpoint answers 418 once a request gets past the limiter (no AI call, no schema to build)."""
    from app.modules.brief import service as brief_service

    calls = []

    async def fake(raw, reply=None):
        calls.append(raw)
        raise HTTPException(418, "reached the endpoint")

    monkeypatch.setattr(brief_service, "analyze", fake)
    return calls


BRIEF = {"raw_request": "Build me a small landing page please"}


# ============================================================================== rule parsing
def test_parse_rules():
    assert rl.parse_rules("5/10m,20/1h") == (rl.Rule(5, 600), rl.Rule(20, 3600))
    assert rl.parse_rules("10/10s, 60/m") == (rl.Rule(10, 10), rl.Rule(60, 60))
    assert rl.parse_rules("3/1d") == (rl.Rule(3, 86400),)
    for off in ("", "off", "none", None):
        assert rl.parse_rules(off) == ()
    for bad in ("five/1m", "5/1w", "0/1m", "5"):
        with pytest.raises(ValueError):
            rl.parse_rules(bad)


def test_default_policies_match_the_spec():
    p = rl.build_policies(get_settings())
    assert p["ai_brief"].rules == (rl.Rule(5, 600), rl.Rule(20, 3600))
    assert p["upload"].rules == (rl.Rule(5, 60), rl.Rule(30, 3600))
    assert p["chat"].rules == (rl.Rule(10, 10), rl.Rule(60, 60))
    assert p["search"].rules == (rl.Rule(10, 60), rl.Rule(100, 3600))
    assert p["global_user"].rules == (rl.Rule(120, 60),)
    assert p["global_ip"].rules == (rl.Rule(30, 60),)
    for name in ("ticket_create", "proposal_submit", "milestone", "review", "dispute", "ai_proposal", "matches"):
        assert p[name].rules, name


# ============================================================================== memory store semantics
async def test_memory_store_limit_retry_after_and_expiry():
    clock = FakeClock()
    store = rl.MemoryStore(clock)
    rules = [rl.Rule(3, 10)]
    assert [(await store.hit(["k"], rules)).allowed for _ in range(3)] == [True] * 3
    clock.advance(4)
    denied = await store.hit(["k"], rules)
    assert not denied.allowed and denied.rule_index == 0 and denied.retry_after_ms == 6000
    clock.advance(6)  # window over -> counter expired
    assert (await store.hit(["k"], rules)).allowed


async def test_memory_store_denied_requests_do_not_consume_other_windows():
    clock = FakeClock()
    store = rl.MemoryStore(clock)
    rules = [rl.Rule(2, 10), rl.Rule(3, 100)]
    keys = ["short", "long"]
    assert (await store.hit(keys, rules)).allowed
    assert (await store.hit(keys, rules)).allowed
    for _ in range(5):  # hammering while blocked must not burn the long window
        assert (await store.hit(keys, rules)).rule_index == 0
    clock.advance(10)
    assert (await store.hit(keys, rules)).allowed  # 3rd of 3 in the long window
    clock.advance(10)
    res = await store.hit(keys, rules)
    assert not res.allowed and res.rule_index == 1 and res.retry_after_ms == 80_000


async def test_memory_store_sweeps_expired_counters():
    clock = FakeClock()
    store = rl.MemoryStore(clock)
    for i in range(300):
        await store.hit([f"k{i}"], [rl.Rule(1, 1)])
    clock.advance(2)
    for i in range(256):
        await store.hit([f"fresh{i}"], [rl.Rule(1, 60)])
    assert not any(k.startswith("k") for k in store._data)


async def test_concurrent_hits_never_exceed_the_limit():
    store = rl.MemoryStore()
    results = await asyncio.gather(*(store.hit(["c"], [rl.Rule(10, 60)]) for _ in range(100)))
    assert sum(r.allowed for r in results) == 10


# ============================================================================== Upstash REST store
def _upstash(handler) -> rl.UpstashStore:
    return rl.UpstashStore("https://example.upstash.io", "tok", transport=httpx.MockTransport(handler))


async def test_upstash_store_sends_one_atomic_script_and_maps_results():
    sent = []

    def handler(req: httpx.Request) -> httpx.Response:
        sent.append((req.headers["authorization"], json.loads(req.content)))
        return httpx.Response(200, json={"result": [1]} if len(sent) == 1 else {"result": [0, 2, 1500]})

    store = _upstash(handler)
    rules = [rl.Rule(120, 60), rl.Rule(5, 600)]
    assert (await store.hit(["a", "b"], rules)).allowed
    res = await store.hit(["a", "b"], rules)
    assert (res.allowed, res.rule_index, res.retry_after_ms) == (False, 1, 1500)
    auth_header, cmd = sent[0]
    assert auth_header == "Bearer tok"
    assert cmd[0] == "EVAL" and cmd[1] == rl.HIT_SCRIPT and cmd[2:] == ["2", "a", "b", "120", "60000", "5", "600000", "1"]
    await store.aclose()


async def test_upstash_store_errors_raise_store_error():
    store = _upstash(lambda req: httpx.Response(401, json={"error": "WRONGPASS"}))
    with pytest.raises(rl.RateLimitStoreError):
        await store.hit(["a"], [rl.Rule(1, 1)])

    def boom(req):
        raise httpx.ConnectError("down")

    store = _upstash(boom)
    with pytest.raises(rl.RateLimitStoreError):
        await store.set_nx("k", "v", 1000)


def test_store_selection(monkeypatch):
    s = get_settings().model_copy()
    s.rate_limit_backend = "auto"
    s.upstash_redis_rest_url = None
    assert isinstance(rl.build_store(s), rl.MemoryStore)
    s.upstash_redis_rest_url, s.upstash_redis_rest_token = "https://x.upstash.io", "t"
    assert isinstance(rl.build_store(s), rl.UpstashStore)
    s.rate_limit_backend, s.upstash_redis_rest_token = "upstash", None
    with pytest.raises(RuntimeError):
        rl.build_store(s)


# ============================================================================== HTTP behaviour
def test_normal_requests_pass(client, limits, monkeypatch):
    stub_brief_analyze(monkeypatch)
    assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 418


def test_ai_brief_limit_returns_429_with_retry_after_then_recovers(client, limits, monkeypatch):
    calls = stub_brief_analyze(monkeypatch)
    for _ in range(5):
        assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 418
    r = client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth())
    assert r.status_code == 429
    assert r.headers["retry-after"] == "600"
    assert "AI brief analyses" in r.json()["detail"] and "5 per 10 minutes" in r.json()["detail"]
    assert len(calls) == 5  # the AI service was never reached once limited
    # the persisted-brief routes share the same AI budget
    assert client.post("/api/v1/briefs/analyze", json=BRIEF, headers=auth()).status_code == 429
    limits.clock.advance(600)  # counter expired
    assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 418


def test_ai_brief_hourly_cap(client, limits, monkeypatch):
    stub_brief_analyze(monkeypatch)
    for window in range(4):
        for _ in range(5):
            assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 418
        limits.clock.advance(600)
    r = client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth())
    assert r.status_code == 429 and "20 per hour" in r.json()["detail"]
    assert 0 < int(r.headers["retry-after"]) <= 3600


def test_limits_are_per_user(client, limits, monkeypatch):
    stub_brief_analyze(monkeypatch)
    for _ in range(5):
        client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth(USER_A))
    assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth(USER_A)).status_code == 429
    assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth(USER_B)).status_code == 418


def test_global_user_limit_applies_to_every_route(client, limits, monkeypatch):
    limits.configure(rate_limit_global_user="3/1m")
    from app.modules.servers import service as servers_service

    async def fake_list(*a, **k):
        raise HTTPException(418, "ok")

    monkeypatch.setattr(servers_service, "list_servers", fake_list)
    codes = [client.get("/api/v1/servers", headers=auth()).status_code for _ in range(4)]
    assert codes == [418, 418, 418, 429]
    r = client.get("/api/v1/tickets/mine", headers=auth())  # any other route shares the global budget
    assert r.status_code == 429 and "API requests" in r.json()["detail"]


def test_unauthenticated_requests_are_limited_per_ip(client, limits):
    limits.configure(rate_limit_global_ip="3/1m")
    for _ in range(3):
        assert client.get("/api/v1/tickets").status_code == 401
    r = client.get("/api/v1/tickets")
    assert r.status_code == 429 and r.headers["retry-after"] == "60"
    # an invalid / forged token is not an identity: still counted against the IP
    assert client.get("/api/v1/tickets", headers={"Authorization": "Bearer not.a.jwt"}).status_code == 429
    forged = jwt.encode({"sub": USER_A, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 60}, "x" * 40, algorithm="HS256")
    assert client.get("/api/v1/tickets", headers={"Authorization": f"Bearer {forged}"}).status_code == 429


def test_expired_token_does_not_bypass_auth_or_limits(client, limits):
    expired = token(exp=int(time.time()) - 600)
    r = client.get("/api/v1/tickets/mine", headers={"Authorization": f"Bearer {expired}"})
    assert r.status_code == 401


def test_chat_limit(client, limits, monkeypatch):
    from app.modules.servers import service as servers_service

    async def fake_post(*a, **k):
        raise HTTPException(418, "ok")

    monkeypatch.setattr(servers_service, "post_message", fake_post)
    url = f"/api/v1/channels/{SERVER}/messages"
    codes = [client.post(url, json={"content": "hi"}, headers=auth()).status_code for _ in range(11)]
    assert codes == [418] * 10 + [429]
    limits.clock.advance(10)
    assert client.post(url, json={"content": "hi"}, headers=auth()).status_code == 418


def test_search_limit(client, limits, monkeypatch):
    from app.modules.search import service as search_service

    async def fake_search(*a, **k):
        raise HTTPException(418, "ok")

    monkeypatch.setattr(search_service, "search_freelancers", fake_search)
    codes = [client.get("/api/v1/search/freelancers?q=react", headers=auth()).status_code for _ in range(11)]
    assert codes == [418] * 10 + [429]


def test_429_is_readable_cross_origin(client, limits):
    limits.configure(rate_limit_global_ip="1/1m")
    h = {"Origin": "http://localhost:5173"}
    client.get("/api/v1/tickets", headers=h)
    r = client.get("/api/v1/tickets", headers=h)
    assert r.status_code == 429
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "retry-after" in r.headers["access-control-expose-headers"].lower()


def test_disabled_limiter_never_429s(client, limits, monkeypatch):
    limits.configure(rate_limit_enabled=False)
    calls = stub_brief_analyze(monkeypatch)
    for _ in range(8):
        assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 418
    assert len(calls) == 8


class BrokenStore(rl.MemoryStore):
    async def hit(self, *a, **k):
        raise rl.RateLimitStoreError("redis down")


def test_store_outage_fail_open_and_fail_closed(client, limits, monkeypatch):
    stub_brief_analyze(monkeypatch)
    rl.set_store(BrokenStore())
    assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 418
    limits.configure(rate_limit_fail_open=False)
    assert client.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()).status_code == 503


async def test_concurrent_http_requests_respect_the_limit(limits, monkeypatch):
    stub_brief_analyze(monkeypatch)
    from app.main import create_app

    transport = httpx.ASGITransport(app=create_app())
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        rs = await asyncio.gather(*(ac.post("/api/v1/brief/analyze", json=BRIEF, headers=auth()) for _ in range(25)))
    codes = sorted(r.status_code for r in rs)
    assert codes.count(418) == 5 and codes.count(429) == 20


def test_every_api_route_goes_through_the_limiter(client, limits):
    """With the per-IP budget spent, every API operation must answer 429 (none bypasses the limiter)."""
    limits.configure(rate_limit_global_ip="1/1m")
    client.get("/api/v1/tickets")
    paths = client.app.openapi()["paths"]
    checked = 0
    for path, ops in paths.items():
        if not path.startswith("/api/v1/") or path.endswith("/health"):
            continue
        url = re.sub(r"\{[^}]+\}", SERVER, path)
        for method in ops:
            r = client.request(method.upper(), url, json={})
            assert r.status_code == 429, (method, path, r.status_code)
            checked += 1
    assert checked > 40
    assert client.get("/health").status_code != 429  # health checks are not limited


def test_policies_are_attached_to_the_expensive_endpoints():
    from app.modules.brief.router import router as brief
    from app.modules.milestones.router import router as milestones
    from app.modules.reviews.router import router as reviews
    from app.modules.search.router import router as search
    from app.modules.servers.router import router as servers
    from app.modules.tickets.router import router as tickets
    from app.modules.uploads.router import router as uploads_router

    seen = {}
    for router in (brief, milestones, reviews, search, servers, tickets, uploads_router):
        for route in router.routes:
            for m in route.methods:
                seen[(m, route.path)] = getattr(route.endpoint, "__rate_limit_policy__", None)
    expected = {
        ("POST", "/brief/analyze"): "ai_brief",
        ("POST", "/brief/update-reply"): "ai_brief",
        ("POST", "/briefs/analyze"): "ai_brief",
        ("POST", "/briefs/{brief_id}/replies"): "ai_brief",
        ("POST", "/tickets/{ticket_id}/proposals/draft"): "ai_proposal",
        ("POST", "/servers/{server_id}/uploads"): "upload",
        ("POST", "/channels/{channel_id}/messages"): "chat",
        ("POST", "/servers/{server_id}/channels/{channel_id}/messages"): "chat",
        ("GET", "/search/freelancers"): "search",
        ("POST", "/search/freelancers"): "search",
        ("GET", "/tickets/{ticket_id}/matches"): "matches",
        ("POST", "/tickets"): "ticket_create",
        ("POST", "/tickets/{ticket_id}/proposals"): "proposal_submit",
        ("POST", "/servers/{server_id}/milestones"): "milestone",
        ("POST", "/milestones/{milestone_id}/start"): "milestone",
        ("POST", "/milestones/{milestone_id}/submit"): "milestone",
        ("POST", "/milestones/{milestone_id}/review"): "milestone",
        ("POST", "/servers/{server_id}/reviews"): "review",
        ("POST", "/tickets/{ticket_id}/dispute"): "dispute",
    }
    for key, policy in expected.items():
        assert seen.get(key) == policy, key


# ============================================================================== duplicate submissions
def _review(server_id: str, **over) -> dict:
    return {
        "id": str(uuid.uuid4()), "server_id": server_id, "reviewer_id": USER_A, "reviewee_id": USER_B,
        "reviewee_role": "freelancer", "rating": 5, "comment": "great", "created_at": datetime.now(timezone.utc),
        **over,
    }


@pytest.fixture
def review_stub(monkeypatch):
    from app.modules.reviews import service as reviews_service
    from app.modules.reviews.schemas import ReviewOut

    state = SimpleNamespace(calls=0, fail=False, gate=None)

    async def fake_create(server_id, user_id, body):
        state.calls += 1
        if state.gate is not None:
            await state.gate.wait()
        if state.fail:
            raise HTTPException(500, "boom")
        return ReviewOut.model_validate(_review(str(server_id), rating=body.rating))

    monkeypatch.setattr(reviews_service, "create_review", fake_create)
    return state


def test_double_submit_replays_the_first_response(client, limits, review_stub):
    limits.configure(idempotency_duplicate_window_s=10)
    url = f"/api/v1/servers/{SERVER}/reviews"
    a = client.post(url, json={"rating": 5}, headers=auth())
    b = client.post(url, json={"rating": 5}, headers=auth())
    assert a.status_code == b.status_code == 201
    assert a.json()["id"] == b.json()["id"] and b.headers.get("idempotent-replayed") == "true"
    assert review_stub.calls == 1
    # a different body is a different submission
    assert client.post(url, json={"rating": 4}, headers=auth()).json()["id"] != a.json()["id"]
    # after the duplicate window, an identical request is processed again
    limits.clock.advance(11)
    assert client.post(url, json={"rating": 5}, headers=auth()).json()["id"] != a.json()["id"]


def test_idempotency_key_header(client, limits, review_stub):
    url = f"/api/v1/servers/{SERVER}/reviews"
    h = {**auth(), "Idempotency-Key": "submit-review-123"}
    a = client.post(url, json={"rating": 5}, headers=h)
    b = client.post(url, json={"rating": 5}, headers=h)
    assert a.json()["id"] == b.json()["id"] and review_stub.calls == 1
    r = client.post(url, json={"rating": 3}, headers=h)
    assert r.status_code == 422 and "different request" in r.json()["detail"]
    assert client.post(url, json={"rating": 5}, headers={**auth(), "Idempotency-Key": "bad key!"}).status_code == 400
    # keys are scoped per user
    other = client.post(url, json={"rating": 5}, headers={**auth(USER_B), "Idempotency-Key": "submit-review-123"})
    assert other.status_code == 201 and other.json()["id"] != a.json()["id"]


def test_failed_request_releases_the_key(client, limits, review_stub):
    limits.configure(idempotency_duplicate_window_s=10)
    url = f"/api/v1/servers/{SERVER}/reviews"
    review_stub.fail = True
    assert client.post(url, json={"rating": 5}, headers=auth()).status_code == 500
    review_stub.fail = False
    assert client.post(url, json={"rating": 5}, headers=auth()).status_code == 201
    assert review_stub.calls == 2


async def test_concurrent_duplicate_gets_409_while_first_is_running(limits, review_stub):
    limits.configure(idempotency_duplicate_window_s=10)
    from app.main import create_app

    review_stub.gate = asyncio.Event()
    transport = httpx.ASGITransport(app=create_app())
    url = f"/api/v1/servers/{SERVER}/reviews"
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        first = asyncio.create_task(ac.post(url, json={"rating": 5}, headers=auth()))
        while review_stub.calls == 0:
            await asyncio.sleep(0.01)
        second = await ac.post(url, json={"rating": 5}, headers=auth())
        review_stub.gate.set()
        first_resp = await first
    assert first_resp.status_code == 201 and second.status_code == 409
    assert review_stub.calls == 1


# ============================================================================== uploads
from app.modules.uploads import service as uploads  # noqa: E402
from app.modules.uploads.schemas import UploadRequest  # noqa: E402


def test_upload_validation_on_the_trusted_side():
    ok = uploads.validate_upload(UploadRequest(filename="a.pdf", size=1024, content_type="application/PDF; charset=x"))
    assert ok == "application/pdf"
    with pytest.raises(HTTPException) as big:
        uploads.validate_upload(UploadRequest(filename="a.pdf", size=25 * 1024 * 1024 + 1, content_type="application/pdf"))
    assert big.value.status_code == 413
    with pytest.raises(HTTPException) as bad:
        uploads.validate_upload(UploadRequest(filename="x.exe", size=10, content_type="application/x-msdownload"))
    assert bad.value.status_code == 415


def test_upload_paths_are_bound_to_server_and_user():
    sid, uid = uuid.UUID(SERVER), uuid.UUID(USER_A)
    path = uploads.build_object_path(sid, uid, "../../My Report (final).pdf")
    assert path.startswith(f"{SERVER}/{USER_A}/") and path.endswith("-My_Report_final_.pdf")
    assert uploads.owns_upload_path(path, sid, uid)
    assert not uploads.owns_upload_path(path, sid, uuid.UUID(USER_B))
    assert not uploads.owns_upload_path(path.replace(SERVER, USER_B, 1), sid, uid)
    assert not uploads.owns_upload_path(f"{SERVER}/{USER_A}/../secret", sid, uid)
    assert len(uploads.safe_filename("a" * 300 + ".pdf")) <= 120 and uploads.safe_filename("a" * 300 + ".pdf").endswith(".pdf")


@pytest.fixture
def storage(monkeypatch):
    """Fake DB answers + Storage calls for the uploads service."""
    st = SimpleNamespace(member=True, used=0, objects={}, attached=set(), removed=[], signed=[])

    async def fetchval(sql, *args):
        if "from memberships" in sql:
            return 1 if st.member else None
        if "sum((metadata" in sql:
            return st.used
        if "from messages" in sql:
            return 1 if args[0] in st.attached else None
        raise AssertionError(sql)

    async def fetchrow(sql, *args):
        return st.objects.get(args[1])

    async def signed(path):
        st.signed.append(path)
        return {"signed_url": f"http://storage/upload/sign/{path}?token=t", "token": "t"}

    async def remove(paths):
        st.removed.extend(paths)

    monkeypatch.setattr(db, "fetchval", fetchval)
    monkeypatch.setattr(db, "fetchrow", fetchrow)
    monkeypatch.setattr(uploads, "_create_signed_upload", signed)
    monkeypatch.setattr(uploads, "remove_objects", remove)
    return st


UPLOAD = {"filename": "design.pdf", "size": 2048, "content_type": "application/pdf"}


def test_create_upload_issues_a_signed_url(client, limits, storage):
    r = client.post(f"/api/v1/servers/{SERVER}/uploads", json=UPLOAD, headers=auth())
    assert r.status_code == 201
    body = r.json()
    assert body["path"].startswith(f"{SERVER}/{USER_A}/") and body["token"] == "t" and body["bucket"] == "deliverables"
    assert body["max_bytes"] == 25 * 1024 * 1024 and storage.signed == [body["path"]]


def test_create_upload_rejects_non_members_quota_and_bad_files(client, limits, storage):
    url = f"/api/v1/servers/{SERVER}/uploads"
    storage.member = False
    assert client.post(url, json=UPLOAD, headers=auth()).status_code == 404
    storage.member = True
    storage.used = get_settings().upload_project_quota_bytes - 1000
    r = client.post(url, json=UPLOAD, headers=auth())
    assert r.status_code == 413 and "storage" in r.json()["detail"]
    storage.used = 0
    assert client.post(url, json={**UPLOAD, "size": 26 * 1024 * 1024}, headers=auth()).status_code == 413
    assert client.post(url, json={**UPLOAD, "content_type": "text/html"}, headers=auth()).status_code == 415
    assert storage.signed == []  # nothing was ever authorized
    assert client.post(url, json=UPLOAD).status_code == 401


def test_upload_rate_limit(client, limits, storage):
    url = f"/api/v1/servers/{SERVER}/uploads"
    codes = [client.post(url, json=UPLOAD, headers=auth()).status_code for _ in range(6)]
    assert codes == [201] * 5 + [429]
    assert len(storage.signed) == 5


async def test_file_message_metadata_comes_from_storage(storage):
    sid, uid = uuid.UUID(SERVER), uuid.UUID(USER_A)
    path = uploads.build_object_path(sid, uid, "spec.pdf")
    # forged / foreign / missing paths are refused
    for meta in ({"path": "someone/else.pdf"}, {"path": uploads.build_object_path(sid, uuid.UUID(USER_B), "x.pdf")}, {}):
        with pytest.raises(HTTPException) as e:
            await uploads.verified_file_metadata(sid, uid, meta)
        assert e.value.status_code == 400
    with pytest.raises(HTTPException) as missing:
        await uploads.verified_file_metadata(sid, uid, {"path": path})
    assert missing.value.status_code == 400

    storage.objects[path] = {"size": 4096, "mimetype": "application/pdf"}
    meta = await uploads.verified_file_metadata(sid, uid, {"path": path, "name": "spec.pdf", "size": 1, "url": "javascript:x"})
    assert meta == {"name": "spec.pdf", "size": 4096, "path": path, "mime_type": "application/pdf", "url": None}

    storage.attached.add(path)
    with pytest.raises(HTTPException) as dup:
        await uploads.verified_file_metadata(sid, uid, {"path": path})
    assert dup.value.status_code == 409


async def test_file_message_rejects_and_removes_out_of_policy_objects(storage):
    sid, uid = uuid.UUID(SERVER), uuid.UUID(USER_A)
    big = uploads.build_object_path(sid, uid, "big.zip")
    storage.objects[big] = {"size": 30 * 1024 * 1024, "mimetype": "application/zip"}
    with pytest.raises(HTTPException) as e:
        await uploads.verified_file_metadata(sid, uid, {"path": big})
    assert e.value.status_code == 413 and storage.removed == [big]

    over = uploads.build_object_path(sid, uid, "ok.pdf")
    storage.objects[over] = {"size": 1000, "mimetype": "application/pdf"}
    storage.used = get_settings().upload_project_quota_bytes + 1  # declared size was a lie / concurrent uploads
    with pytest.raises(HTTPException) as q:
        await uploads.verified_file_metadata(sid, uid, {"path": over})
    assert q.value.status_code == 413 and over in storage.removed


def test_discard_unattached_upload(client, limits, storage):
    path = uploads.build_object_path(uuid.UUID(SERVER), uuid.UUID(USER_A), "draft.pdf")
    url = f"/api/v1/servers/{SERVER}/uploads"
    assert client.delete(url, params={"path": path}, headers=auth(USER_B)).status_code == 403
    storage.attached.add(path)
    assert client.delete(url, params={"path": path}, headers=auth()).status_code == 409
    storage.attached.clear()
    assert client.delete(url, params={"path": path}, headers=auth()).status_code == 204
    assert storage.removed == [path]


async def test_orphan_sweep_removes_unattached_uploads(monkeypatch):
    seen = {}

    async def fetch(sql, *args):
        seen["sql"], seen["args"] = sql, args
        return [{"name": "a/b/c"}, {"name": "d/e/f"}]

    removed = []

    async def remove(paths):
        removed.extend(paths)

    monkeypatch.setattr(db, "fetch", fetch)
    monkeypatch.setattr(uploads, "remove_objects", remove)
    assert await uploads.sweep_orphan_uploads() == 2
    assert removed == ["a/b/c", "d/e/f"]
    assert "not exists" in seen["sql"] and seen["args"][1] == float(get_settings().upload_orphan_ttl_s)
