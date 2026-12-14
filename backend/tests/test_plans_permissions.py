"""Plan / collaborator permission rules (non-participants, role ownership, frozen projects, collaborator eligibility)."""
from __future__ import annotations

import uuid
from contextlib import asynccontextmanager
from typing import Any

import pytest
from fastapi import HTTPException

from app.modules.plans import service
from app.modules.plans.schemas import PlanRespondRequest

SERVER, CLIENT, FREELANCER, STRANGER, CAND = (uuid.uuid4() for _ in range(5))


class FakeConn:
    """Scripted connection: answers by SQL fragment, records writes."""

    def __init__(self, *, role: str | None, srv: dict[str, Any], candidate: dict[str, Any] | None = None,
                 already_member: bool = False, members: int = 2, plan: dict[str, Any] | None = None):
        self.role, self.srv, self.candidate = role, srv, candidate
        self.already_member, self.members, self.plan = already_member, members, plan
        self.writes: list[tuple[str, tuple]] = []

    async def fetchval(self, sql: str, *a: Any):
        if "from memberships where server_id = $1 and user_id = $2" in sql and sql.startswith("select role"):
            return self.role
        if "select 1 from memberships" in sql:
            return 1 if self.already_member else None
        if "select count(*) from memberships" in sql:
            return self.members
        if "from channels" in sql:
            return uuid.uuid4()
        if "from profiles where id" in sql:
            return "Casey Client"
        return None

    async def fetchrow(self, sql: str, *a: Any):
        if "from servers s join tickets t" in sql:
            return self.srv
        if "from profiles p join freelancer_profiles fp" in sql:
            return self.candidate
        if "from project_plans" in sql:
            return self.plan
        if "from tickets" in sql:
            return {"id": uuid.uuid4(), "status": "assigned"}
        return None

    async def execute(self, sql: str, *a: Any):
        self.writes.append((sql, a))


def _srv(status: str = "active", ticket_status: str = "in_progress") -> dict[str, Any]:
    return {"id": SERVER, "name": "S", "owner_id": CLIENT, "freelancer_id": FREELANCER, "brief": {}, "ticket_id": uuid.uuid4(),
            "status": status, "ticket_status": ticket_status}


def _patch(monkeypatch, conn: FakeConn) -> FakeConn:
    @asynccontextmanager
    async def tx():
        yield conn

    monkeypatch.setattr(service.db, "transaction", tx)
    return conn


async def _expect(status_code: int, coro):
    with pytest.raises(HTTPException) as exc:
        await coro
    assert exc.value.status_code == status_code, exc.value.detail


# ----------------------------------------------------------------------------- non-participants
@pytest.mark.asyncio
async def test_non_participant_cannot_read_or_change_plans(monkeypatch):
    _patch(monkeypatch, FakeConn(role=None, srv=_srv()))
    await _expect(404, service.get_plan(SERVER, STRANGER))
    await _expect(404, service.generate_plan(SERVER, STRANGER))
    await _expect(404, service.respond_to_plan(SERVER, STRANGER, PlanRespondRequest(action="accept")))
    await _expect(404, service.add_collaborator(SERVER, STRANGER, CAND))
    await _expect(404, service.ensure_channels(SERVER, STRANGER))


@pytest.mark.asyncio
async def test_roles_are_enforced_on_participants(monkeypatch):
    _patch(monkeypatch, FakeConn(role="member", srv=_srv()))
    await _expect(403, service.generate_plan(SERVER, CLIENT))  # client cannot generate
    await _expect(403, service.respond_to_plan(SERVER, FREELANCER, PlanRespondRequest(action="accept")))  # freelancer cannot respond
    await _expect(403, service.add_collaborator(SERVER, FREELANCER, CAND))  # only the client adds collaborators


# ----------------------------------------------------------------------------- frozen projects
@pytest.mark.asyncio
@pytest.mark.parametrize("server_status,ticket_status", [
    ("completed", "completed"), ("archived", "completed"), ("disputed", "disputed"),
    ("active", "completed"), ("active", "disputed"), ("active", "cancelled"),
])
async def test_plan_responses_cannot_modify_frozen_projects(monkeypatch, server_status, ticket_status):
    conn = _patch(monkeypatch, FakeConn(role="owner", srv=_srv(server_status, ticket_status),
                                        plan={"status": "pending_client", "version": 1, "final_cost": 100}))
    await _expect(409, service.respond_to_plan(SERVER, CLIENT, PlanRespondRequest(action="accept")))
    assert not any("update servers set agreed_price" in sql or "update tickets set agreed_price" in sql for sql, _ in conn.writes)


@pytest.mark.asyncio
async def test_freelancer_cannot_generate_on_frozen_project(monkeypatch):
    _patch(monkeypatch, FakeConn(role="member", srv=_srv("disputed", "disputed")))
    await _expect(409, service.generate_plan(SERVER, FREELANCER))


# ----------------------------------------------------------------------------- collaborators
CAND_OK = {"full_name": "Dev Eloper", "available": True}


@pytest.mark.asyncio
@pytest.mark.parametrize("server_status,ticket_status", [("completed", "completed"), ("archived", "completed"), ("disputed", "disputed")])
async def test_collaborators_only_on_active_projects(monkeypatch, server_status, ticket_status):
    _patch(monkeypatch, FakeConn(role="owner", srv=_srv(server_status, ticket_status), candidate=CAND_OK))
    await _expect(409, service.add_collaborator(SERVER, CLIENT, CAND))


@pytest.mark.asyncio
async def test_collaborator_must_be_an_available_freelancer(monkeypatch):
    _patch(monkeypatch, FakeConn(role="owner", srv=_srv(), candidate=None))  # admins / clients: no matching freelancer row
    await _expect(404, service.add_collaborator(SERVER, CLIENT, CAND))
    _patch(monkeypatch, FakeConn(role="owner", srv=_srv(), candidate={"full_name": "Busy", "available": False}))
    await _expect(409, service.add_collaborator(SERVER, CLIENT, CAND))


@pytest.mark.asyncio
async def test_collaborator_cannot_be_client_or_main_freelancer_or_duplicate_or_over_cap(monkeypatch):
    _patch(monkeypatch, FakeConn(role="owner", srv=_srv(), candidate=CAND_OK))
    await _expect(409, service.add_collaborator(SERVER, CLIENT, CLIENT))
    await _expect(409, service.add_collaborator(SERVER, CLIENT, FREELANCER))
    _patch(monkeypatch, FakeConn(role="owner", srv=_srv(), candidate=CAND_OK, already_member=True))
    await _expect(409, service.add_collaborator(SERVER, CLIENT, CAND))
    _patch(monkeypatch, FakeConn(role="owner", srv=_srv(), candidate=CAND_OK, members=2 + service.MAX_COLLABORATORS))
    await _expect(409, service.add_collaborator(SERVER, CLIENT, CAND))


@pytest.mark.asyncio
async def test_collaborator_added_and_everyone_is_notified(monkeypatch):
    conn = _patch(monkeypatch, FakeConn(role="owner", srv=_srv(), candidate=CAND_OK))
    out = await service.add_collaborator(SERVER, CLIENT, CAND)
    assert out["user_id"] == str(CAND) and out["role"] == "member"
    sqls = [sql for sql, _ in conn.writes]
    assert any("insert into memberships" in q for q in sqls)
    note = [a for sql, a in conn.writes if "insert into messages" in sql]
    assert note and "added Dev Eloper" in note[0][2] and note[0][3]["collaborator_id"] == str(CAND)


def test_freelancer_search_only_lists_real_freelancers():
    from app.modules.search.service import _CANDIDATE_SQL

    assert "join profiles p on p.id = fp.user_id and p.role = 'freelancer'" in _CANDIDATE_SQL
    assert "left join profiles" not in _CANDIDATE_SQL
