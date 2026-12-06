"""End-to-end flow against a REAL Postgres (+pgvector) with the real FastAPI app, real JWTs and the real worker code.

Run:   createdb briefready_test && psql briefready_test -f tests/integration/bootstrap_local_pg.sql \
         && psql briefready_test -f migrations/001_schema.sql
       TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/briefready_test pytest tests/integration -v
Skipped automatically when the database is unreachable. The test wipes the target database's data!
Tests run in file order and share state through the `W` fixture.
"""
import json
import math
import time
import uuid

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio

from app.core.ai_client import AIEngineClient, set_ai_client
from app.core.db import db
from app.modules.brief import service as brief_service
from app.worker.run import claim_jobs, process_job

pytestmark = pytest.mark.asyncio(loop_scope="module")

JWT_SECRET = "test-jwt-secret-test-jwt-secret-1234567890"
DIM = 768


def unit_vec(c: float) -> str:
    """Vector whose cosine similarity with the fake query vector [1,0,...] is exactly c."""
    v = [0.0] * DIM
    v[0], v[1] = c, math.sqrt(max(0.0, 1 - c * c))
    return "[" + ",".join(f"{x:.9f}" for x in v) + "]"


class FakeAI(AIEngineClient):
    def __init__(self):
        self.analyze_calls = 0
        self.findings = []

    async def analyze_brief(self, raw_request):
        self.analyze_calls += 1
        return {"summary": "Bakery site", "items": [{"id": "i1", "text": "Landing page", "status": "confirmed"}, {"id": "i2", "text": "Payment provider", "status": "tbc"}],
                "skills": ["react", "fastapi"], "readiness_score": 50}

    async def update_brief(self, raw_request, client_reply, previous_brief):
        return await self.analyze_brief(raw_request)

    async def embed_text(self, text, task="document"):
        return [1.0] + [0.0] * (DIM - 1)

    async def detect_scope_drift(self, brief, messages):
        self.last_call = (brief, messages)
        return list(self.findings)


def token(uid) -> dict:
    t = jwt.encode(
        {
            "sub": str(uid),
            "aud": "authenticated",
            "iss": "http://localhost:54321/auth/v1",
            "email_verified": True,
            "exp": int(time.time()) + 3600,
        },
        JWT_SECRET,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {t}"}


async def run_jobs(job_type=None):
    await db.execute("update jobs set run_at = now() where status = 'pending'")
    jobs = [j for j in await claim_jobs(100)]
    for j in jobs:
        await process_job(j)
    return jobs


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def W():
    from app.core.config import get_settings
    dbname = get_settings().database_url.rsplit("/", 1)[-1].split("?")[0]
    if "test" not in dbname:  # this fixture TRUNCATES data: never run it against a real database
        pytest.skip(f"refusing to run destructive integration tests against database '{dbname}' (name must contain 'test')")
    try:
        await db.connect()
        await db.fetchval("select 1")
    except Exception as exc:  # noqa: BLE001
        pytest.skip(f"Postgres not reachable ({exc})")
    await db.execute("truncate table brief_cache, jobs, auth.users restart identity cascade")

    from app.main import create_app
    ai = FakeAI()
    set_ai_client(ai)
    brief_service.reset_caches()

    users = {n: uuid.uuid4() for n in ["owner", "alice", "bob", "carol", "dave", "erin", "outsider"]}
    for n, u in users.items():
        await db.execute("insert into auth.users (id, email) values ($1, $2)", u, f"{n}@example.com")
    # alice+bob: hard skill matches; carol: semantic-only; dave: unavailable; erin: too expensive
    profiles = [("alice", ["react", "fastapi"], 20000, True, 0.90), ("bob", ["React"], 30000, True, 0.80),
                ("carol", ["python"], 10000, True, 0.70), ("dave", ["react", "fastapi"], 10000, False, 0.95), ("erin", ["react", "fastapi"], 90000, True, 0.95)]
    for n, skills, budget, avail, cos in profiles:
        await db.execute(
            "insert into freelancer_profiles (user_id, display_name, headline, skills, min_project_budget, available) values ($1,$2,$3,$4,$5,$6)",
            users[n], n.title(), f"{n} dev", skills, budget, avail,
        )
        await db.execute("update freelancer_profiles set embedding = $2::text::vector where user_id = $1", users[n], unit_vec(cos))
    await db.execute("delete from jobs")  # drop the profile-embedding jobs so seeded vectors stay deterministic

    transport = httpx.ASGITransport(app=create_app())
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield {"c": client, "u": users, "ai": ai, "s": {}}
        yield {"c": client, "u": users, "ai": ai, "orders": orders, "s": {}}
    mp.undo()
    set_ai_client(None)
    await db.disconnect()


def H(W, name):
    return token(W["u"][name])


# ======================================================================= brief
async def test_brief_analyze_caches_by_hash(W):
    c = W["c"]
    body = {"raw_request": "I need a website for my bakery with online ordering"}
    r1 = await c.post("/api/v1/brief/analyze", json=body, headers=H(W, "owner"))
    r2 = await c.post("/api/v1/brief/analyze", json=body, headers=H(W, "owner"))
    assert r1.status_code == r2.status_code == 200
    assert (r1.json()["cached"], r2.json()["cached"]) == (False, True) and W["ai"].analyze_calls == 1
    assert len(r1.json()["input_hash"]) == 64 and await db.fetchval("select count(*) from brief_cache") == 1
    ru = await c.post("/api/v1/brief/update-reply", json={**body, "client_reply": "Use Stripe", "previous_brief": r1.json()["brief"]}, headers=H(W, "owner"))
    assert ru.status_code == 200
    assert (await c.post("/api/v1/brief/update-reply", json=body, headers=H(W, "owner"))).status_code == 422   # reply required


# ======================================================================= tickets
TICKET = {"title": "Bakery website", "readiness_score": 62, "skills": ["React", "FastAPI", " react "], "budget_min": 50000, "budget_max": 80000,
          "brief": {"summary": "Bakery site", "items": [{"id": "i1", "text": "Landing page", "status": "confirmed"}, {"id": "i2", "text": "Payment provider", "status": "tbc"}]}}


async def test_ticket_creation_validation_and_draft_privacy(W):
    c = W["c"]
    assert (await c.post("/api/v1/tickets", json={**TICKET, "budget_max": 10}, headers=H(W, "owner"))).status_code == 422
    assert (await c.post("/api/v1/tickets", json={**TICKET, "skills": []}, headers=H(W, "owner"))).status_code == 422
    assert (await c.post("/api/v1/tickets", json={**TICKET, "brief": {"items": []}}, headers=H(W, "owner"))).status_code == 422
    r = await c.post("/api/v1/tickets", json=TICKET, headers=H(W, "owner"))
    assert r.status_code == 201
    t = r.json()
    assert t["status"] == "draft" and t["skills"] == ["react", "fastapi"] and t["budget_max"] == 80000.0
    W["s"]["ticket"] = t["id"]
    assert (await c.get(f"/api/v1/tickets/{t['id']}", headers=H(W, "alice"))).status_code == 404        # drafts are private
    assert (await c.get(f"/api/v1/tickets/{t['id']}", headers=H(W, "owner"))).status_code == 200
    assert t["id"] in [x["id"] for x in (await c.get("/api/v1/tickets/mine", headers=H(W, "owner"))).json()["items"]]
    assert (await c.get("/api/v1/tickets", headers=H(W, "alice"))).json()["total"] == 0


async def test_db_trigger_blocks_illegal_status_updates(W):
    with pytest.raises(asyncpg.exceptions.RaiseError, match="illegal_ticket_transition"):
        await db.execute("update tickets set status = 'completed' where id = $1", uuid.UUID(W["s"]["ticket"]))


async def test_publish_rules_and_job_enqueue(W):
    c, tid = W["c"], W["s"]["ticket"]
    assert (await c.post(f"/api/v1/tickets/{tid}/publish", headers=H(W, "alice"))).status_code == 403   # not the owner
    assert (await c.post(f"/api/v1/tickets/{tid}/publish", headers=H(W, "outsider"))).status_code == 403
    r = await c.post(f"/api/v1/tickets/{tid}/publish", headers=H(W, "owner"))
    assert r.status_code == 200 and r.json()["status"] == "open" and r.json()["published_at"]
    assert await db.fetchval("select count(*) from jobs where type = 'compute_ticket_embedding' and status = 'pending'") == 1
    again = await c.post(f"/api/v1/tickets/{tid}/publish", headers=H(W, "owner"))
    assert again.status_code == 400 and again.json()["code"] == "illegal_transition"                    # open -> open
    assert await db.fetchval("select count(*) from jobs where type = 'compute_ticket_embedding'") == 1  # no duplicate job


async def test_worker_computes_ticket_embedding(W):
    done = await run_jobs()
    assert [j["type"] for j in done] == ["compute_ticket_embedding"]
    assert await db.fetchval("select embedding is not null from tickets where id = $1", uuid.UUID(W["s"]["ticket"]))
    assert await db.fetchval("select status from jobs where type = 'compute_ticket_embedding'") == "done"


async def test_open_ticket_filters(W):
    c = W["c"]
    q = lambda **p: c.get("/api/v1/tickets", params=p, headers=H(W, "alice"))  # noqa: E731
    assert (await q()).json()["total"] == 1
    assert (await q(skills="react,rust")).json()["total"] == 1
    assert (await q(skills="rust")).json()["total"] == 0
    assert (await q(skills=["fastapi", "go"])).json()["total"] == 1
    assert (await q(budget_min=90000)).json()["total"] == 0           # ticket max 80000 < 90000
    assert (await q(budget_max=10000)).json()["total"] == 0           # ticket min 50000 > 10000
    assert (await q(budget_min=60000, budget_max=70000)).json()["total"] == 1   # ranges overlap
    item = (await q()).json()["items"][0]
    assert item["summary"] == "Bakery site" and "brief" not in item
    assert (await c.get(f"/api/v1/tickets/{W['s']['ticket']}", headers=H(W, "alice"))).status_code == 200  # open => visible


async def test_matches_ranking_filters_fallback_and_breakdown(W):
    c, u = W["c"], W["u"]
    assert (await c.get(f"/api/v1/tickets/{W['s']['ticket']}/matches", headers=H(W, "alice"))).status_code == 403
    r = await c.get(f"/api/v1/tickets/{W['s']['ticket']}/matches", headers=H(W, "owner"))
    assert r.status_code == 200
    body = r.json()
    ids = [m["user_id"] for m in body["matches"]]
    assert ids == [str(u["alice"]), str(u["bob"]), str(u["carol"])]          # dave (unavailable) + erin (rate too high) excluded
    assert body["hard_match_count"] == 2 and body["fallback_used"] is True and body["candidates_considered"] == 3
    a, carol = body["matches"][0], body["matches"][2]
    assert carol["match_type"] == "semantic_fallback" and a["match_type"] == "hard_skill"
    comp = a["components"]
    assert comp["relevance"] == pytest.approx(0.90, abs=1e-4) and comp["rating_adj"] == pytest.approx(0.75) and comp["completion_rate"] == pytest.approx(0.5)
    assert 0.99 < comp["recency"] <= 1.0
    assert a["score"] == pytest.approx(0.5 * comp["relevance"] + 0.25 * comp["rating_adj"] + 0.15 * comp["completion_rate"] + 0.10 * comp["recency"], abs=1e-4)
    assert sum(a["contributions"].values()) == pytest.approx(a["score"], abs=1e-4)
    assert set(a) >= {"components", "is_new_talent_slot", "matched_skills", "contributions"} and a["matched_skills"] == ["react", "fastapi"]


async def test_search_endpoint(W):
    c = W["c"]
    assert (await c.post("/api/v1/search/freelancers", json={}, headers=H(W, "owner"))).status_code == 422
    r = await c.post("/api/v1/search/freelancers", json={"query": "react developer for a bakery site", "required_skills": ["react"], "budget_max": 25000}, headers=H(W, "owner"))
    assert r.status_code == 200
    names = {m["display_name"] for m in r.json()["results"]}
    assert "Bob" not in names and "Erin" not in names and "Dave" not in names      # bob rate 30000 > 25000
    assert {"Alice"} <= names
    r2 = await c.post("/api/v1/search/freelancers", json={"required_skills": ["react"]}, headers=H(W, "owner"))   # no vector -> skill overlap only
    assert r2.status_code == 200 and r2.json()["fallback_used"] is False
    assert (await c.post("/api/v1/search/freelancers", json={"ticket_id": W["s"]["ticket"]}, headers=H(W, "alice"))).status_code == 404


# ======================================================================= proposals + atomic accept
async def test_proposal_rules(W):
    c, tid = W["c"], W["s"]["ticket"]
    body = {"price": 60000, "timeline_days": 21, "note": "I can do it"}
    assert (await c.post(f"/api/v1/tickets/{tid}/proposals", json=body, headers=H(W, "owner"))).status_code == 400        # own ticket
    assert (await c.post(f"/api/v1/tickets/{tid}/proposals", json=body, headers=H(W, "outsider"))).status_code == 403     # no freelancer profile
    assert (await c.post(f"/api/v1/tickets/{tid}/proposals", json={**body, "price": 0}, headers=H(W, "alice"))).status_code == 422
    ra = await c.post(f"/api/v1/tickets/{tid}/proposals", json=body, headers=H(W, "alice"))
    rb = await c.post(f"/api/v1/tickets/{tid}/proposals", json={**body, "price": 55000}, headers=H(W, "bob"))
    rc = await c.post(f"/api/v1/tickets/{tid}/proposals", json=body, headers=H(W, "carol"))
    assert ra.status_code == rb.status_code == rc.status_code == 201
    assert (await c.post(f"/api/v1/tickets/{tid}/proposals", json=body, headers=H(W, "alice"))).status_code == 409         # one per ticket
    W["s"].update(pa=ra.json()["id"], pb=rb.json()["id"], pc=rc.json()["id"])
    assert len((await c.get(f"/api/v1/tickets/{tid}/proposals", headers=H(W, "owner"))).json()) == 3
    mine = (await c.get(f"/api/v1/tickets/{tid}/proposals", headers=H(W, "bob"))).json()
    assert len(mine) == 1 and mine[0]["freelancer_name"] == "Bob"
    assert (await c.get(f"/api/v1/tickets/{tid}", headers=H(W, "alice"))).json()["proposal_count"] is None   # competition hidden


async def test_accept_authorization(W):
    c = W["c"]
    assert (await c.post(f"/api/v1/proposals/{W['s']['pa']}/accept", headers=H(W, "alice"))).status_code == 403
    assert (await c.post(f"/api/v1/proposals/{uuid.uuid4()}/accept", headers=H(W, "owner"))).status_code == 404


async def test_concurrent_accepts_yield_exactly_one_server(W):
    c, tid = W["c"], W["s"]["ticket"]
    r1, r2 = await asyncio.gather(c.post(f"/api/v1/proposals/{W['s']['pa']}/accept", headers=H(W, "owner")),
                                  c.post(f"/api/v1/proposals/{W['s']['pb']}/accept", headers=H(W, "owner")))
    codes = sorted([r1.status_code, r2.status_code])
    assert codes == [200, 409], (r1.text, r2.text)
    win, winner_pid = (r1, W["s"]["pa"]) if r1.status_code == 200 else (r2, W["s"]["pb"])
    data = win.json()
    W["s"].update(server=data["server_id"], winner_pid=winner_pid)
    W["s"]["winner"] = "alice" if winner_pid == W["s"]["pa"] else "bob"
    assert [ch["name"] for ch in data["channels"]] == ["general", "requirements", "deliverables"]
    sid = uuid.UUID(data["server_id"])
    assert await db.fetchval("select count(*) from servers where ticket_id = $1", uuid.UUID(tid)) == 1
    assert await db.fetchval("select status from tickets where id = $1", uuid.UUID(tid)) == "assigned"
    assert {r["role"] for r in await db.fetch("select role from memberships where server_id = $1", sid)} == {"owner", "freelancer"}
    st = {r["id"]: r["status"] for r in await db.fetch("select id::text, status from proposals where ticket_id = $1", uuid.UUID(tid))}
    assert st[winner_pid] == "accepted" and sorted(v for k, v in st.items() if k != winner_pid) == ["rejected", "rejected"]
    pinned = await db.fetchrow("select m.kind, m.pinned, m.metadata from messages m join channels c on c.id = m.channel_id where m.server_id = $1 and c.name = 'requirements'", sid)
    assert pinned["kind"] == "brief" and pinned["pinned"] and pinned["metadata"]["brief"]["items"][0]["text"] == "Landing page"
    assert await db.fetchval("select accepted_count from freelancer_stats where user_id = $1", W["u"][W["s"]["winner"]]) == 1


async def test_double_accept_and_late_proposals_rejected_cleanly(W):
    c, tid = W["c"], W["s"]["ticket"]
    for pid in (W["s"]["pa"], W["s"]["pb"], W["s"]["pc"]):
        r = await c.post(f"/api/v1/proposals/{pid}/accept", headers=H(W, "owner"))
        assert r.status_code == 409
    assert await db.fetchval("select count(*) from servers") == 1
    late = await c.post(f"/api/v1/tickets/{tid}/proposals", json={"price": 1000, "timeline_days": 5}, headers=H(W, "outsider"))
    assert late.status_code in (403, 409)


# ======================================================================= servers / channels
async def test_server_access_and_channels(W):
    c, sid, win = W["c"], W["s"]["server"], W["s"]["winner"]
    assert (await c.get(f"/api/v1/servers/{sid}", headers=H(W, "outsider"))).status_code == 404
    assert (await c.get(f"/api/v1/servers/{sid}", headers=H(W, "carol"))).status_code == 404
    d = (await c.get(f"/api/v1/servers/{sid}", headers=H(W, win))).json()
    assert [ch["name"] for ch in d["channels"]] == ["general", "requirements", "deliverables"] and len(d["members"]) == 2
    assert d["brief"]["items"][0]["id"] == "i1" and d["agreed_price"] in (60000.0, 55000.0)
    W["s"]["general"] = next(ch["id"] for ch in d["channels"] if ch["name"] == "general")
    assert sid in [s["id"] for s in (await c.get("/api/v1/servers", headers=H(W, "owner"))).json()]

    r = await c.post(f"/api/v1/servers/{sid}/channels", json={"name": "  #Design Ideas "}, headers=H(W, win))
    assert r.status_code == 201 and r.json()["name"] == "design-ideas" and r.json()["kind"] == "custom"
    assert (await c.post(f"/api/v1/servers/{sid}/channels", json={"name": "design-ideas"}, headers=H(W, "owner"))).status_code == 409
    assert (await c.post(f"/api/v1/servers/{sid}/channels", json={"name": "!!!"}, headers=H(W, "owner"))).status_code == 422
    assert (await c.post(f"/api/v1/servers/{sid}/channels", json={"name": "x"}, headers=H(W, "outsider"))).status_code == 404


# ======================================================================= scope-drift worker + resolution
async def post(W, who, text):
    r = await W["c"].post(f"/api/v1/servers/{W['s']['server']}/channels/{W['s']['general']}/messages", json={"content": text}, headers=H(W, who))
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_scope_worker_flags_verified_scope_drift_only(W):
    c, win, ai = W["c"], W["s"]["winner"], W["ai"]
    await db.execute("delete from jobs")
    m1 = await post(W, "owner", "Also could you add a mobile app version with push notifications?")
    await post(W, win, "Quick question: which payment provider should we use here?")
    m3 = await post(W, "owner", "Let's use Stripe for payments, that settles the open question.")
    m4 = await post(W, "owner", "I think the colours look great overall, really happy.")
    await post(W, win, "ok thanks")                                          # too short -> never sent to the AI
    assert await db.fetchval("select count(*) from jobs where type = 'scope_check' and status = 'pending'") == 1   # debounced to ONE job
    ai.findings = [
        {"message_id": m1, "quote": "add a mobile app version with push notifications", "reason": "new platform", "proposed_item": "Mobile app with push notifications", "adds_new_scope": True},
        {"message_id": m3, "quote": "use Stripe for payments", "reason": "answers TBC", "proposed_item": "Stripe", "resolves_tbc_item_id": "i2", "adds_new_scope": False},
        {"message_id": m4, "quote": "colors look amazing", "reason": "fabricated quote", "proposed_item": "Colour overhaul", "adds_new_scope": True},
    ]
    await run_jobs()
    sent_brief, sent_msgs = ai.last_call
    assert [i["id"] for i in sent_brief["confirmed_items"]] == ["i1"] and [i["id"] for i in sent_brief["tbc_items"]] == ["i2"]
    assert len(sent_msgs) == 4 and all(set(m) == {"id", "author_role", "content"} for m in sent_msgs)    # batched into one call, short msg skipped
    flags = await db.fetch("select id, content, metadata from messages where kind = 'scope_flag' and server_id = $1", uuid.UUID(W["s"]["server"]))
    assert len(flags) == 1                                                 # verbatim + new scope only
    meta = flags[0]["metadata"]
    assert meta["status"] == "pending" and meta["source_message_id"] == m1 and meta["quote"].startswith("add a mobile app")
    W["s"]["flag"] = str(flags[0]["id"])
    assert (await c.get(f"/api/v1/servers/{W['s']['server']}", headers=H(W, "owner"))).json()["pending_scope_flags"] == 1


async def test_scope_check_rate_limited_to_one_per_30s(W):
    ai = W["ai"]
    ai.findings = []
    calls_before = getattr(ai, "last_call", None)
    await post(W, "owner", "Another thought: maybe we could add a blog section later on.")
    jobs = await run_jobs()
    assert [j["type"] for j in jobs] == ["scope_check"]
    job = await db.fetchrow("select status, run_at > now() + interval '20 seconds' as deferred from jobs where type = 'scope_check' and status = 'pending'")
    assert job and job["deferred"], "second check within 30s must be rescheduled, not executed"
    assert ai.last_call is calls_before                                    # AI was NOT called
    await db.execute("update channel_scope_state set last_checked_at = now() - interval '31 seconds'")
    ai.findings = []
    await run_jobs()
    assert ai.last_call is not calls_before and len(ai.last_call[1]) == 1  # now it ran, with only the unread message
    assert await db.fetchval("select count(*) from jobs where type = 'scope_check' and status = 'pending'") == 0


async def test_resolve_scope_flag_accept_with_milestone(W):
    c, sid, flag = W["c"], W["s"]["server"], W["s"]["flag"]
    assert (await c.post(f"/api/v1/servers/{sid}/resolve-scope-flag", json={"flag_id": flag, "action": "accept"}, headers=H(W, "outsider"))).status_code == 404
    assert (await c.post(f"/api/v1/servers/{sid}/resolve-scope-flag", json={"flag_id": flag, "action": "accept", "create_milestone": True}, headers=H(W, "owner"))).status_code == 422
    before = await db.fetchval("select agreed_price from servers where id = $1", uuid.UUID(sid))
    r = await c.post(f"/api/v1/servers/{sid}/resolve-scope-flag", headers=H(W, "owner"),
                     json={"flag_id": flag, "action": "accept", "create_milestone": True, "milestone": {"title": "Mobile app", "amount": 15000}})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["status"] == "accepted" and d["brief_item"]["id"] == "cr1" and d["brief_item"]["status"] == "change_request" and d["milestone_id"]
    srv = (await c.get(f"/api/v1/servers/{sid}", headers=H(W, "owner"))).json()
    assert srv["brief"]["items"][-1]["text"] == "Mobile app with push notifications" and srv["agreed_price"] == float(before) + 15000 and srv["pending_scope_flags"] == 0
    pinned = await db.fetchval("select metadata -> 'brief' -> 'items' -> -1 ->> 'id' from messages where server_id = $1 and kind = 'brief'", uuid.UUID(sid))
    assert pinned == "cr1"
    assert (await c.post(f"/api/v1/servers/{sid}/resolve-scope-flag", json={"flag_id": flag, "action": "dismiss"}, headers=H(W, "owner"))).status_code == 409
    W["s"]["scope_ms"] = d["milestone_id"]


async def test_resolve_scope_flag_dismiss(W):
    c, sid, ai = W["c"], W["s"]["server"], W["ai"]
    mid = await post(W, "owner", "Can you also write all the product copy and a logo, please?")
    ai.findings = [{"message_id": mid, "quote": "write all the product copy and a logo", "reason": "new", "proposed_item": "Copywriting and logo", "adds_new_scope": True}]
    await db.execute("update channel_scope_state set last_checked_at = now() - interval '31 seconds'")
    await run_jobs()
    flag = await db.fetchval("select id::text from messages where kind = 'scope_flag' and metadata ->> 'status' = 'pending'")
    r = await c.post(f"/api/v1/servers/{sid}/resolve-scope-flag", json={"flag_id": flag, "action": "dismiss"}, headers=H(W, W["s"]["winner"]))
    assert r.status_code == 200 and r.json()["status"] == "dismissed"
    assert len((await c.get(f"/api/v1/servers/{sid}", headers=H(W, "owner"))).json()["brief"]["items"]) == 3   # brief unchanged
    ai.findings = []


# ======================================================================= deliverable milestones & review caps
async def test_milestone_creation_rules(W):
    c, sid, win = W["c"], W["s"]["server"], W["s"]["winner"]
    assert (await c.post(f"/api/v1/servers/{sid}/milestones", json={"title": ""}, headers=H(W, "owner"))).status_code == 422
    assert (await c.post(f"/api/v1/servers/{sid}/milestones", json={"title": "x"}, headers=H(W, "outsider"))).status_code == 404
    r1 = await c.post(f"/api/v1/servers/{sid}/milestones", json={"title": "Design"}, headers=H(W, win))
    r2 = await c.post(f"/api/v1/servers/{sid}/milestones", json={"title": "Build"}, headers=H(W, "owner"))
    assert r1.status_code == r2.status_code == 201 and r1.json()["status"] == "pending"
    assert r1.json()["max_revisions"] == 2
    ms = (await c.get(f"/api/v1/servers/{sid}/milestones", headers=H(W, "owner"))).json()
    assert [m["title"] for m in ms] == ["Mobile app", "Design", "Build"]
    W["s"].update(m_design=r1.json()["id"], m_build=r2.json()["id"])


async def test_milestone_start_submit_revision_and_completion(W):
    c, win, s = W["c"], W["s"]["winner"], W["s"]
    mid = s["m_design"]
    # cannot submit before starting, or review before submitted
    assert (await c.post(f"/api/v1/milestones/{mid}/submit", json={"note": "done"}, headers=H(W, win))).status_code == 409
    assert (await c.post(f"/api/v1/milestones/{mid}/review", json={"action": "accept"}, headers=H(W, "owner"))).status_code == 409
    # start is freelancer-only
    assert (await c.post(f"/api/v1/milestones/{mid}/start", headers=H(W, "owner"))).status_code == 403
    started = await c.post(f"/api/v1/milestones/{mid}/start", headers=H(W, win))
    assert started.status_code == 200 and started.json()["status"] == "in_progress"
    assert await db.fetchval("select status from tickets where id = $1", uuid.UUID(s["ticket"])) == "in_progress"

    # submit: freelancer only
    assert (await c.post(f"/api/v1/milestones/{mid}/submit", json={"note": "done"}, headers=H(W, "owner"))).status_code == 403
    sub1 = await c.post(
        f"/api/v1/milestones/{mid}/submit",
        json={"note": "Figma v1", "url": "https://example.com/figma"},
        headers=H(W, win),
    )
    assert sub1.status_code == 200 and sub1.json()["status"] == "submitted" and sub1.json()["auto_accept_at"] is not None

    # revision cap (default 2)
    rev1 = await c.post(f"/api/v1/milestones/{mid}/review", json={"action": "request_revision", "note": "Fix header"}, headers=H(W, "owner"))
    assert rev1.status_code == 200 and rev1.json()["status"] == "revision_requested" and rev1.json()["revision_count"] == 1
    await c.post(f"/api/v1/milestones/{mid}/submit", json={"note": "Figma v2"}, headers=H(W, win))
    rev2 = await c.post(f"/api/v1/milestones/{mid}/review", json={"action": "request_revision", "note": "Fix footer"}, headers=H(W, "owner"))
    assert rev2.status_code == 200 and rev2.json()["revision_count"] == 2
    await c.post(f"/api/v1/milestones/{mid}/submit", json={"note": "Figma v3"}, headers=H(W, win))
    rev3 = await c.post(f"/api/v1/milestones/{mid}/review", json={"action": "request_revision", "note": "One more"}, headers=H(W, "owner"))
    assert rev3.status_code == 409

    # accept all remaining milestones -> delivered -> completed
    assert (await c.post(f"/api/v1/milestones/{mid}/review", json={"action": "accept"}, headers=H(W, "owner"))).json()["status"] == "accepted"
    for key in ("m_build", "scope_ms"):
        ms_id = s[key]
        assert (await c.post(f"/api/v1/milestones/{ms_id}/start", headers=H(W, win))).status_code == 200
        assert (await c.post(f"/api/v1/milestones/{ms_id}/submit", json={"note": key}, headers=H(W, win))).status_code == 200
    assert await db.fetchval("select status from tickets where id = $1", uuid.UUID(s["ticket"])) == "delivered"
    await c.post(f"/api/v1/milestones/{s['m_build']}/review", json={"action": "accept"}, headers=H(W, "owner"))
    last = await c.post(f"/api/v1/milestones/{s['scope_ms']}/review", json={"action": "accept"}, headers=H(W, "owner"))
    assert last.status_code == 200 and last.json()["status"] == "accepted"
    assert await db.fetchval("select status from tickets where id = $1", uuid.UUID(s["ticket"])) == "completed"


async def test_reviews_gated_unique_and_update_stats(W):
    c, win, sid = W["c"], W["s"]["winner"], W["s"]["server"]
    assert (await c.post(f"/api/v1/servers/{sid}/reviews", json={"rating": 5}, headers=H(W, "outsider"))).status_code == 404
    assert (await c.post(f"/api/v1/servers/{sid}/reviews", json={"rating": 6}, headers=H(W, "owner"))).status_code == 422
    r = await c.post(f"/api/v1/servers/{sid}/reviews", json={"rating": 4, "comment": "Solid work"}, headers=H(W, "owner"))
    assert r.status_code == 201 and r.json()["reviewee_id"] == str(W["u"][win]) and r.json()["reviewee_role"] == "freelancer"
    assert (await c.post(f"/api/v1/servers/{sid}/reviews", json={"rating": 5}, headers=H(W, "owner"))).status_code == 409   # 1 per user per project
    stats = await db.fetchrow("select rating_sum, review_count, accepted_count, completed_count from freelancer_stats where user_id = $1", W["u"][win])
    assert (float(stats["rating_sum"]), stats["review_count"], stats["accepted_count"], stats["completed_count"]) == (4.0, 1, 1, 1)
    # the freelancer reviewing the client is allowed once but never touches freelancer_stats
    r2 = await c.post(f"/api/v1/servers/{sid}/reviews", json={"rating": 5}, headers=H(W, win))
    assert r2.status_code == 201 and r2.json()["reviewee_role"] == "owner"
    assert (await c.post(f"/api/v1/servers/{sid}/reviews", json={"rating": 1}, headers=H(W, win))).status_code == 409
    stats2 = await db.fetchrow("select rating_sum, review_count from freelancer_stats where user_id = $1", W["u"][win])
    assert (float(stats2["rating_sum"]), stats2["review_count"]) == (4.0, 1)
    assert len((await c.get(f"/api/v1/servers/{sid}/reviews", headers=H(W, "owner"))).json()) == 2
    # ranking now reflects the review: ((20 + 4) / 6 - 1) / 4 = 0.75
    ranked = (await c.post("/api/v1/search/freelancers", json={"required_skills": ["react"], "query": "react"}, headers=H(W, "outsider"))).json()["results"]
    me = next(x for x in ranked if x["user_id"] == str(W["u"][win]))
    assert me["components"]["rating_adj"] == pytest.approx(((20 + 4) / 6 - 1) / 4, abs=1e-4) and me["review_count"] == 1
    assert me["components"]["completion_rate"] == pytest.approx(2 / 3, abs=1e-4)


# ======================================================================= manual transitions
async def test_manual_transitions_and_cancel_rules(W):
    c = W["c"]
    t = (await c.post("/api/v1/tickets", json=TICKET, headers=H(W, "owner"))).json()["id"]
    bad = await c.post(f"/api/v1/tickets/{t}/transition", json={"to": "completed"}, headers=H(W, "owner"))
    assert bad.status_code == 400 and bad.json()["code"] == "illegal_transition"                     # draft -> completed
    sys = await c.post(f"/api/v1/tickets/{t}/transition", json={"to": "open"}, headers=H(W, "owner"))
    assert sys.status_code == 400 and "managed by the system" in sys.json()["detail"]                 # legal but system-driven
    assert (await c.post(f"/api/v1/tickets/{t}/transition", json={"to": "cancelled"}, headers=H(W, "alice"))).status_code == 404
    await c.post(f"/api/v1/tickets/{t}/publish", headers=H(W, "owner"))
    await c.post(f"/api/v1/tickets/{t}/proposals", json={"price": 5000, "timeline_days": 3}, headers=H(W, "carol"))
    ok = await c.post(f"/api/v1/tickets/{t}/transition", json={"to": "cancelled"}, headers=H(W, "owner"))
    assert ok.status_code == 200 and ok.json()["status"] == "cancelled"
    assert await db.fetchval("select status from proposals where ticket_id = $1", uuid.UUID(t)) == "rejected"
    for target in ("open", "draft", "in_progress"):
        assert (await c.post(f"/api/v1/tickets/{t}/transition", json={"to": target}, headers=H(W, "owner"))).status_code == 400   # terminal
    assert (await c.post(f"/api/v1/tickets/{t}/publish", headers=H(W, "owner"))).status_code == 400
    # completed project cannot be cancelled
    assert (await c.post(f"/api/v1/tickets/{W['s']['ticket']}/transition", json={"to": "cancelled"}, headers=H(W, "owner"))).status_code == 400
    assert (await c.post(f"/api/v1/tickets/{W['s']['ticket']}/transition", json={"to": "disputed"}, headers=H(W, "owner"))).status_code == 400


async def test_cannot_delete_last_channel(W):
    # runs LAST on purpose: deleting #requirements cascades its pinned brief message (servers.brief stays the source of truth)
    c, sid = W["c"], W["s"]["server"]
    chans = (await c.get(f"/api/v1/servers/{sid}", headers=H(W, "owner"))).json()["channels"]
    spare = [ch["id"] for ch in chans if ch["id"] != W["s"]["general"]]
    assert len(spare) == 3
    assert (await c.delete(f"/api/v1/servers/{sid}/channels/{spare[0]}", headers=H(W, "outsider"))).status_code == 404
    for cid in spare:
        assert (await c.delete(f"/api/v1/servers/{sid}/channels/{cid}", headers=H(W, "owner"))).status_code == 204
    r = await c.delete(f"/api/v1/servers/{sid}/channels/{W['s']['general']}", headers=H(W, "owner"))
    assert r.status_code == 409 and "last" in r.json()["detail"]
    assert (await c.get(f"/api/v1/servers/{sid}", headers=H(W, "owner"))).json()["channels"][0]["id"] == W["s"]["general"]


async def test_health(W):
    r = await W["c"].get("/health")
    body = r.json()
    assert body["database"] == "up" and "gemini" in body and body["status"] in ("ok", "degraded")
