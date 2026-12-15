from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from app.modules.tickets import service as ticket_service


def _ticket_row(
    *,
    status: str = "open",
    pcp_id=None,
    pcp_freelancer_id=None,
    pcp_freelancer_name: str | None = None,
    pcp_price: float | None = None,
    pcp_timeline_days: int | None = None,
    pcp_status: str | None = None,
    pcp_confirmation_expires_at: datetime | None = None,
) -> dict:
    tid = uuid4()
    now = datetime.now(timezone.utc)
    return {
        "id": tid,
        "owner_id": uuid4(),
        "brief_id": uuid4(),
        "title": "Build Landing Page",
        "summary": "Summary",
        "brief": {"items": []},
        "readiness_score": 85,
        "skills": ["react"],
        "budget_min": 5000,
        "budget_max": 10000,
        "deadline": None,
        "status": status,
        "published_at": now,
        "created_at": now,
        "client_name": "Client",
        "server_id": None,
        "proposal_count": 1 if pcp_id else 0,
        "pcp_id": pcp_id,
        "pcp_ticket_id": tid if pcp_id else None,
        "pcp_freelancer_id": pcp_freelancer_id,
        "pcp_freelancer_name": pcp_freelancer_name,
        "pcp_price": pcp_price,
        "pcp_timeline_days": pcp_timeline_days,
        "pcp_status": pcp_status,
        "pcp_confirmation_expires_at": pcp_confirmation_expires_at,
        "total": 1,
    }


@pytest.mark.asyncio
async def test_list_my_tickets_multiple_tickets_with_and_without_pending(monkeypatch) -> None:
    uid = uuid4()
    fid = uuid4()
    pid = uuid4()
    expires = datetime.now(timezone.utc) + timedelta(hours=48)
    rows = [
        _ticket_row(
            status="open",
            pcp_id=pid,
            pcp_freelancer_id=fid,
            pcp_freelancer_name="Riya",
            pcp_price=7500,
            pcp_timeline_days=14,
            pcp_status="accepted_pending_confirmation",
            pcp_confirmation_expires_at=expires,
        ),
        _ticket_row(status="open"),
        _ticket_row(status="draft"),
    ]
    rows[0]["total"] = 3

    captured_sql: list[str] = []

    async def fake_fetch(sql: str, *args):
        captured_sql.append(sql)
        return rows

    monkeypatch.setattr(ticket_service.db, "fetch", fake_fetch)

    res = await ticket_service.list_my_tickets(uid, None, 20, 0)
    assert res.total == 3
    assert len(res.items) == 3

    assert res.items[0].pending_confirmation_proposal is not None
    assert res.items[0].pending_confirmation_proposal.id == pid
    assert res.items[0].pending_confirmation_proposal.freelancer_name == "Riya"
    assert res.items[0].pending_confirmation_proposal.status == "accepted_pending_confirmation"
    assert res.items[0].pending_confirmation_proposal.confirmation_expires_at == expires

    assert res.items[1].pending_confirmation_proposal is None
    assert res.items[2].pending_confirmation_proposal is None

    sql_lower = captured_sql[0].lower()
    assert "pr.confirmation_expires_at is null or pr.confirmation_expires_at > now()" in sql_lower
    assert "pr.status = 'accepted_pending_confirmation'" in sql_lower


@pytest.mark.asyncio
async def test_list_my_tickets_no_pending_proposals(monkeypatch) -> None:
    uid = uuid4()
    rows = [_ticket_row(status="open")]

    async def fake_fetch(sql: str, *args):
        return rows

    monkeypatch.setattr(ticket_service.db, "fetch", fake_fetch)

    res = await ticket_service.list_my_tickets(uid, None, 20, 0)
    assert len(res.items) == 1
    assert res.items[0].pending_confirmation_proposal is None


@pytest.mark.asyncio
async def test_list_my_tickets_expired_proposal_excluded_by_backend(monkeypatch) -> None:
    uid = uuid4()
    # When a proposal is expired, the SQL lateral join filters it out (pcp_id is None).
    rows = [_ticket_row(status="open", pcp_id=None)]

    async def fake_fetch(sql: str, *args):
        return rows

    monkeypatch.setattr(ticket_service.db, "fetch", fake_fetch)

    res = await ticket_service.list_my_tickets(uid, None, 20, 0)
    assert len(res.items) == 1
    assert res.items[0].pending_confirmation_proposal is None
