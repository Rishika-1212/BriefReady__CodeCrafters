import asyncio

import pytest

from app.core.ai_client import AIEngineClient, AIEngineError, set_ai_client
from app.modules.brief import service
from app.modules.brief.service import compute_input_hash, normalize_brief


class FakeAI(AIEngineClient):
    def __init__(self):
        self.analyze_calls = self.update_calls = 0
        self.fail = False

    async def analyze_brief(self, raw_request):
        self.analyze_calls += 1
        await asyncio.sleep(0.05)
        if self.fail:
            raise AIEngineError("boom")
        return {"summary": "s", "items": [{"text": "Build landing page", "status": "confirmed"}, {"text": "Pick a CMS", "status": "UNCLEAR"}], "skills": ["React", " react ", "CSS"]}

    async def update_brief(self, raw_request, client_reply, previous_brief):
        self.update_calls += 1
        return {"summary": "updated", "items": [{"text": "x", "status": "confirmed"}], "readiness_score": 90}

    async def embed_text(self, text, task="document"):
        return [0.0]

    async def detect_scope_drift(self, brief, messages):
        return []


@pytest.fixture
def ai(monkeypatch):
    fake = FakeAI()
    set_ai_client(fake)
    store = {}

    async def fetchrow(sql, key, ttl):
        return {"result": store[key]} if key in store else None

    async def execute(sql, key, kind, result):
        store[key] = result
        return "INSERT 0 1"

    monkeypatch.setattr(service.db, "fetchrow", fetchrow)
    monkeypatch.setattr(service.db, "execute", execute)
    service.reset_caches()
    yield fake, store
    set_ai_client(None)
    service.reset_caches()


def test_hash_is_sha256_stable_and_whitespace_insensitive():
    a = compute_input_hash("analyze", "I need  a website\nfor my shop")
    assert len(a) == 64 and int(a, 16) >= 0
    assert a == compute_input_hash("analyze", "I need a website for my shop")
    assert a != compute_input_hash("analyze", "I need a website for my shops")
    assert a != compute_input_hash("update", "I need a website for my shop")
    assert compute_input_hash("update", "r", "reply A", {"k": 1}) != compute_input_hash("update", "r", "reply B", {"k": 1})
    assert compute_input_hash("update", "r", "reply", {"k": 1}) != compute_input_hash("update", "r", "reply", {"k": 2})


def test_normalize_brief_fixes_ids_status_and_readiness():
    out = normalize_brief({"items": [{"text": "a", "status": "UNCLEAR"}, {"id": "x", "text": "b", "status": "Clear"}, {"id": "x", "text": "c"}], "skills": ["React", " react "]})
    assert [i["id"] for i in out["items"]] == ["i1", "x", "x_3"]
    assert [i["status"] for i in out["items"]] == ["tbc", "confirmed", "tbc"]
    assert out["readiness_score"] == 33 and out["skills"] == ["react"]
    with pytest.raises(AIEngineError):
        normalize_brief(["not", "a", "dict"])
    with pytest.raises(AIEngineError):
        normalize_brief({"items": [{"text": ""}]})


async def test_second_identical_request_is_served_from_cache(ai):
    fake, store = ai
    first, cached1, key = await service.analyze("I need a landing page for my bakery")
    second, cached2, key2 = await service.analyze("I need a landing  page for my bakery")
    assert (cached1, cached2) == (False, True) and key == key2 and first == second
    assert fake.analyze_calls == 1 and key in store                  # persisted to DB cache too


async def test_db_cache_hit_after_memory_cleared(ai):
    fake, _ = ai
    await service.analyze("I need a landing page for my bakery")
    service.reset_caches()                                            # simulate a restart: memory gone, DB remains
    _, cached, _ = await service.analyze("I need a landing page for my bakery")
    assert cached is True and fake.analyze_calls == 1


async def test_concurrent_identical_requests_make_one_ai_call(ai):
    fake, _ = ai
    results = await asyncio.gather(*[service.analyze("I need a landing page for my bakery") for _ in range(8)])
    assert fake.analyze_calls == 1
    assert sorted(r[1] for r in results) == [False] + [True] * 7


async def test_failures_are_not_cached_and_propagate(ai):
    fake, store = ai
    fake.fail = True
    with pytest.raises(AIEngineError):
        await service.analyze("I need a landing page for my bakery")
    assert store == {}
    fake.fail = False
    _, cached, _ = await service.analyze("I need a landing page for my bakery")
    assert cached is False and fake.analyze_calls == 2


async def test_update_reply_cached_separately(ai):
    fake, _ = ai
    prev = {"summary": "p", "items": []}
    a = await service.update_reply("raw request text", "reply one", prev)
    b = await service.update_reply("raw request text", "reply one", prev)
    c = await service.update_reply("raw request text", "reply two", prev)
    assert (a[1], b[1], c[1]) == (False, True, False) and fake.update_calls == 2


async def test_delete_brief_owner_only_and_404(monkeypatch):
    from uuid import uuid4
    from fastapi import HTTPException

    owner_id = uuid4()
    other_id = uuid4()
    brief_id = uuid4()
    briefs = {brief_id: owner_id}

    async def fake_fetchval(sql, bid, uid):
        assert "delete from briefs" in sql.lower()
        if briefs.get(bid) == uid:
            del briefs[bid]
            return bid
        return None

    monkeypatch.setattr(service.db, "fetchval", fake_fetchval)

    # Another user cannot delete the owner's brief
    with pytest.raises(HTTPException) as exc_info:
        await service.delete_brief(brief_id, other_id)
    assert exc_info.value.status_code == 404
    assert brief_id in briefs

    # Owner can delete their own brief
    await service.delete_brief(brief_id, owner_id)
    assert brief_id not in briefs

    # Deleting a non-existent brief returns 404
    with pytest.raises(HTTPException) as exc_info2:
        await service.delete_brief(brief_id, owner_id)
    assert exc_info2.value.status_code == 404


def test_delete_brief_route_auth_and_status(monkeypatch):
    from uuid import uuid4
    from fastapi.testclient import TestClient
    from app.core.auth import AuthUser, current_user
    from app.main import create_app

    owner_id = uuid4()
    other_id = uuid4()
    brief_id = uuid4()
    briefs = {brief_id: owner_id}

    async def fake_fetchval(sql, bid, uid):
        if briefs.get(bid) == uid:
            del briefs[bid]
            return bid
        return None

    monkeypatch.setattr(service.db, "fetchval", fake_fetchval)
    app = create_app()
    client = TestClient(app)

    # Unauthenticated request is rejected
    unauth = client.delete(f"/api/v1/briefs/{brief_id}")
    assert unauth.status_code in (401, 403)
    assert brief_id in briefs

    # Another authenticated user gets 404 and cannot delete
    app.dependency_overrides[current_user] = lambda: AuthUser(id=other_id, email="other@example.com", role="client")
    res_other = client.delete(f"/api/v1/briefs/{brief_id}")
    assert res_other.status_code == 404
    assert brief_id in briefs

    # Owner gets 204 and brief is removed
    app.dependency_overrides[current_user] = lambda: AuthUser(id=owner_id, email="owner@example.com", role="client")
    res_owner = client.delete(f"/api/v1/briefs/{brief_id}")
    assert res_owner.status_code == 204
    assert brief_id not in briefs
