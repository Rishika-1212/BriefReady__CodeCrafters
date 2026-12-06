import time

import jwt
import pytest
from fastapi.testclient import TestClient

SECRET = "test-jwt-secret-test-jwt-secret-1234567890"
ISS = "http://localhost:54321/auth/v1"
SUB = "6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11"


def token(**over):
    claims = {"sub": SUB, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 600, "email": "a@b.co", "role": "authenticated"}
    claims.update(over)
    key = over.pop("_key", SECRET) if "_key" in over else SECRET
    return jwt.encode({k: v for k, v in claims.items() if k != "_key"}, key, algorithm="HS256")


@pytest.fixture(scope="module")
def client():
    from app.main import create_app
    return TestClient(create_app())


@pytest.mark.parametrize("method,path", [
    ("get", "/api/v1/tickets"), ("post", "/api/v1/tickets"), ("get", "/api/v1/tickets/mine"), ("post", "/api/v1/brief/analyze"),
    ("post", "/api/v1/search/freelancers"), ("get", "/api/v1/servers"),
    ("post", "/api/v1/milestones/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/start"),
    ("post", "/api/v1/milestones/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/review"),
    ("post", "/api/v1/servers/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/reviews"),
    ("get", "/api/v1/admin/disputes"),
])
def test_protected_routes_require_token(client, method, path):
    r = getattr(client, method)(path)
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"


async def test_decode_valid_token():
    from app.core.auth import decode_access_token
    claims = await decode_access_token(token())
    assert claims["sub"] == SUB


@pytest.mark.parametrize("bad", [
    lambda: token(exp=int(time.time()) - 600),            # expired
    lambda: token(aud="anon"),                             # wrong audience
    lambda: token(iss="https://evil.example/auth/v1"),     # wrong issuer
    lambda: jwt.encode({"sub": SUB, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 60}, "wrong-secret-wrong-secret-wrong-secret!", algorithm="HS256"),
    lambda: "not.a.jwt",
])
def test_bad_tokens_rejected_by_endpoint(client, bad):
    r = client.get("/api/v1/tickets/mine", headers={"Authorization": f"Bearer {bad()}"})
    assert r.status_code == 401


def test_alg_none_rejected(client):
    forged = jwt.encode({"sub": SUB, "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 60}, key=None, algorithm="none")
    assert client.get("/api/v1/tickets/mine", headers={"Authorization": f"Bearer {forged}"}).status_code == 401


def test_cors_allows_localhost_and_vercel_only(client):
    def preflight(origin):
        return client.options("/api/v1/tickets", headers={"Origin": origin, "Access-Control-Request-Method": "POST"})
    assert preflight("http://localhost:5173").headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert preflight("https://briefready-git-main-acme.vercel.app").headers.get("access-control-allow-origin") == "https://briefready-git-main-acme.vercel.app"
    assert "access-control-allow-origin" not in preflight("https://evil.example.com").headers
    assert "access-control-allow-origin" not in preflight("https://vercel.app.evil.com").headers


def test_guest_and_unverified_email_blocked_from_publishing_and_proposing(client):
    guest_tok = token(is_anonymous=True)
    r_pub = client.post("/api/v1/tickets/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/publish", headers={"Authorization": f"Bearer {guest_tok}"})
    assert r_pub.status_code == 403
    unverified_tok = token(email_verified=False)
    r_prop = client.post(
        "/api/v1/tickets/6f1a2f1c-0e0a-4c58-8f0b-8f6a3f0f9c11/proposals",
        json={"price": 5000, "timeline_days": 7, "note": "hi"},
        headers={"Authorization": f"Bearer {unverified_tok}"},
    )
    assert r_prop.status_code == 403
