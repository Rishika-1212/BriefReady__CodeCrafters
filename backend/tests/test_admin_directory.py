"""Admin platform directory: authorization, validation and query-shape checks (no live DB needed)."""
from datetime import datetime, timezone
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from tests.test_auth import SUB, token

CLIENT_ID = "0b6f1c3e-6c2d-4f6c-9a11-3f5a2b7c9d02"
ENDPOINTS = [
    "/api/v1/admin/clients",
    f"/api/v1/admin/clients/{CLIENT_ID}",
    "/api/v1/admin/freelancers",
    f"/api/v1/admin/freelancers/{CLIENT_ID}",
]


@pytest.fixture(scope="module")
def client():
    from app.main import create_app
    return TestClient(create_app())


def _auth(tok=None):
    return {"Authorization": f"Bearer {tok or token()}"}


def _stub_role(monkeypatch, role):
    import app.core.auth as auth_mod

    async def fake_fetchval(sql, *args):
        assert "public.profiles" in sql
        return role

    monkeypatch.setattr(auth_mod.db, "fetchval", fake_fetchval)


@pytest.fixture
def stub_service(monkeypatch):
    """Replace the DB-backed service with recorders so routing/validation can be checked."""
    import app.modules.admin.service as svc
    from app.modules.admin import schemas as sc

    calls = []
    now = datetime.now(timezone.utc)
    person = dict(id=UUID(CLIENT_ID), name="Priya Nair", email="priya@example.com", avatar_url=None, created_at=now)

    async def list_clients(q, page, page_size):
        calls.append(("list_clients", q, page, page_size))
        return sc.Page[sc.ClientSummary](items=[sc.ClientSummary(**person, tickets_posted=3)], total=1, page=page, page_size=page_size)

    async def list_freelancers(q, page, page_size):
        calls.append(("list_freelancers", q, page, page_size))
        return sc.Page[sc.FreelancerSummary](items=[sc.FreelancerSummary(**person, skills=["react"])], total=1, page=page, page_size=page_size)

    async def get_client(cid):
        calls.append(("get_client", cid))
        return sc.ClientDetail(**person, stats=sc.ClientStats(), tickets=[], freelancers=[], disputes=[])

    async def get_freelancer(fid):
        calls.append(("get_freelancer", fid))
        return sc.FreelancerDetail(**person, has_freelancer_profile=True, stats=sc.FreelancerStats(),
                                   projects=[], proposals=[], clients=[], past_projects=[])

    for name, fn in [("list_clients", list_clients), ("list_freelancers", list_freelancers),
                     ("get_client", get_client), ("get_freelancer", get_freelancer)]:
        monkeypatch.setattr(svc, name, fn)
    return calls


@pytest.mark.parametrize("path", ENDPOINTS)
def test_directory_requires_token(client, path):
    r = client.get(path)
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("path", ENDPOINTS)
@pytest.mark.parametrize("role", ["client", "freelancer", None])
def test_directory_forbidden_for_non_admins(client, monkeypatch, stub_service, path, role):
    _stub_role(monkeypatch, role)
    r = client.get(path, headers=_auth())
    assert r.status_code == 403 and r.json()["detail"] == "Admin privileges required"
    assert stub_service == []  # service never reached


@pytest.mark.parametrize("path", ENDPOINTS)
def test_directory_rejects_forged_admin_claims(client, monkeypatch, stub_service, path):
    _stub_role(monkeypatch, "client")
    r = client.get(path, headers=_auth(token(role="admin", user_metadata={"role": "admin"})))
    assert r.status_code == 403


def test_directory_expired_session_rejected(client, monkeypatch, stub_service):
    import time
    _stub_role(monkeypatch, "admin")
    r = client.get("/api/v1/admin/clients", headers=_auth(token(exp=int(time.time()) - 600)))
    assert r.status_code == 401 and stub_service == []


def test_admin_lists_with_search_and_pagination(client, monkeypatch, stub_service):
    _stub_role(monkeypatch, "admin")
    r = client.get("/api/v1/admin/clients", params={"q": "priya", "page": 2, "page_size": 10}, headers=_auth())
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 1 and body["page"] == 2 and body["page_size"] == 10
    assert body["items"][0]["email"] == "priya@example.com"
    r2 = client.get("/api/v1/admin/freelancers", headers=_auth())
    assert r2.status_code == 200 and r2.json()["items"][0]["skills"] == ["react"]
    assert stub_service == [("list_clients", "priya", 2, 10), ("list_freelancers", None, 1, 24)]


def test_admin_detail_routes_pass_uuid(client, monkeypatch, stub_service):
    _stub_role(monkeypatch, "admin")
    assert client.get(f"/api/v1/admin/clients/{CLIENT_ID}", headers=_auth()).status_code == 200
    assert client.get(f"/api/v1/admin/freelancers/{CLIENT_ID}", headers=_auth()).status_code == 200
    assert stub_service == [("get_client", UUID(CLIENT_ID)), ("get_freelancer", UUID(CLIENT_ID))]


@pytest.mark.parametrize("params", [{"page_size": 101}, {"page": 0}, {"page_size": 0}, {"q": "x" * 201}])
def test_admin_list_validation(client, monkeypatch, stub_service, params):
    _stub_role(monkeypatch, "admin")
    assert client.get("/api/v1/admin/clients", params=params, headers=_auth()).status_code == 422


def test_admin_detail_rejects_non_uuid(client, monkeypatch, stub_service):
    _stub_role(monkeypatch, "admin")
    assert client.get("/api/v1/admin/clients/not-a-uuid", headers=_auth()).status_code == 422


def test_existing_dispute_routes_still_registered(client):
    paths = set(client.app.openapi()["paths"])
    assert {"/api/v1/admin/disputes", "/api/v1/admin/disputes/{dispute_id}/resolve"} <= paths
    assert {"/api/v1/admin/clients", "/api/v1/admin/clients/{client_id}",
            "/api/v1/admin/freelancers", "/api/v1/admin/freelancers/{freelancer_id}"} <= paths


def test_search_pattern_escapes_like_wildcards():
    from app.modules.admin.service import search_pattern
    assert search_pattern(None) is None and search_pattern("   ") is None
    assert search_pattern(" Priya ") == "%Priya%"
    assert search_pattern("100%_a\\b") == "%100\\%\\_a\\\\b%"


def test_directory_sql_never_selects_auth_secrets():
    """Only auth.users.email is read; password hashes / tokens are never selected."""
    import inspect

    import app.modules.admin.service as svc
    src = inspect.getsource(svc).lower()
    for secret in ("encrypted_password", "confirmation_token", "recovery_token", "raw_app_meta_data", "u.*", "select *"):
        assert secret not in src


# ------------------------------------------------------------------------------------------- account deletion
DELETE_PATH = f"/api/v1/admin/users/{CLIENT_ID}"


def test_delete_user_requires_token(client):
    assert client.delete(DELETE_PATH).status_code == 401


@pytest.mark.parametrize("role", ["client", "freelancer", None])
def test_delete_user_forbidden_for_non_admins(client, monkeypatch, role):
    import app.modules.admin.service as svc

    called = []

    async def fake_delete(admin_id, user_id):
        called.append(user_id)

    monkeypatch.setattr(svc, "delete_user", fake_delete)
    _stub_role(monkeypatch, role)
    assert client.delete(DELETE_PATH, headers=_auth()).status_code == 403
    assert called == []


def test_admin_delete_user_returns_204_and_passes_ids(client, monkeypatch):
    import app.modules.admin.service as svc

    called = []

    async def fake_delete(admin_id, user_id):
        called.append((admin_id, user_id))

    monkeypatch.setattr(svc, "delete_user", fake_delete)
    _stub_role(monkeypatch, "admin")
    r = client.delete(DELETE_PATH, headers=_auth())
    assert r.status_code == 204 and r.content == b""
    assert called == [(UUID(SUB), UUID(CLIENT_ID))]


@pytest.mark.asyncio
async def test_delete_user_refuses_self_before_touching_the_database():
    from fastapi import HTTPException

    import app.modules.admin.service as svc

    with pytest.raises(HTTPException) as exc:
        await svc.delete_user(UUID(CLIENT_ID), UUID(CLIENT_ID))
    assert exc.value.status_code == 400


# ------------------------------------------------------------------------------------ dispute history on profiles
def test_dispute_stats_count_distinct_projects_not_dispute_rows():
    from app.modules.admin.service import _EVER_DISPUTED, dispute_stats_sql

    sql = " ".join(dispute_stats_sql("$1").split())
    # one row per involved ticket (no join to disputes in the FROM list), so several disputes never multiply a project
    assert "from public.tickets t where" in sql and "join public.disputes" not in sql
    assert "disputes_open" in sql and "disputes_resolved" in sql and "reports_received" in sql and "reports_submitted" in sql
    # a project counts as disputed from any of three sources: a dispute row, the ticket status, or the server status
    assert "public.disputes dd" in _EVER_DISPUTED and "t.status = 'disputed'" in _EVER_DISPUTED and "sd.status = 'disputed'" in _EVER_DISPUTED


def test_profile_schemas_accept_old_and_new_shapes():
    from app.modules.admin import schemas as sc

    stats = sc.ClientStats()
    assert (stats.projects_disputed, stats.disputes_open, stats.disputes_resolved, stats.reports_received) == (0, 0, 0, 0)
    assert sc.FreelancerStats().disputes_open == 0
    now = datetime.now(timezone.utc)
    ref = sc.DisputeRef(id=UUID(CLIENT_ID), ticket_id=UUID(CLIENT_ID), ticket_title="t", status="open", reason="r", created_at=now)
    assert ref.direction == "against_user"
    rep = sc.UserReportRef(id=UUID(CLIENT_ID), direction="received", category="Report about a user", status="open", reason="r", created_at=now)
    assert rep.ticket_id is None
