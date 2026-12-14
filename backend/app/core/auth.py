"""Supabase JWT verification + email verification & admin role gates."""
from __future__ import annotations

import asyncio
import logging
from functools import lru_cache
from typing import Annotated, Any
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.db import db

logger = logging.getLogger(__name__)
_bearer = HTTPBearer(auto_error=False, description="Supabase access token (JWT)")
_ASYMMETRIC = {"RS256", "ES256", "EdDSA"}


class AuthUser(BaseModel):
    id: UUID
    email: str | None = None
    role: str | None = None
    is_anonymous: bool = False
    email_verified: bool = False
    claims: dict[str, Any] = Field(default_factory=dict, repr=False)


@lru_cache
def _jwks_client(supabase_url: str) -> PyJWKClient:
    return PyJWKClient(
        f"{supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json", cache_keys=True, lifespan=600, timeout=5
    )


async def decode_access_token(token: str) -> dict[str, Any]:
    """Return verified claims or raise `jwt.PyJWTError`."""
    s = get_settings()
    header = jwt.get_unverified_header(token)
    alg = header.get("alg")
    if alg == "HS256":
        if not s.supabase_jwt_secret:
            raise jwt.InvalidAlgorithmError("HS256 token received but SUPABASE_JWT_SECRET is not configured")
        key: Any = s.supabase_jwt_secret
    elif alg in _ASYMMETRIC:
        signing_key = await asyncio.to_thread(_jwks_client(s.supabase_url).get_signing_key_from_jwt, token)
        key = signing_key.key
    else:
        raise jwt.InvalidAlgorithmError(f"unsupported JWT algorithm: {alg!r}")
    return jwt.decode(
        token,
        key,
        algorithms=[alg],
        audience=s.jwt_audience,
        issuer=f"{s.supabase_url.rstrip('/')}/auth/v1",
        options={"require": ["exp", "sub", "aud", "iss"]},
        leeway=10,
    )


def _claim_email_verified(claims: dict[str, Any]) -> bool | None:
    if claims.get("is_anonymous") is True:
        return False
    if claims.get("email_confirmed_at"):
        return True
    if claims.get("email_verified") is False:
        return False
    return None


async def current_user(
    request: Request, creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)]
) -> AuthUser:
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing access token",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if creds is None or creds.scheme.lower() != "bearer":
        raise unauthorized
    try:
        # Reuse the verification already done by the rate limiter for this request (same token), if any.
        cached = getattr(request.state, "auth_claims", None)
        if cached is not None and cached[0] == creds.credentials:
            if cached[1] is None:
                raise jwt.InvalidTokenError("token rejected earlier in this request")
            claims = cached[1]
        else:
            claims = await decode_access_token(creds.credentials)
        is_anon = bool(claims.get("is_anonymous", False))
        verified = _claim_email_verified(claims)
        return AuthUser(
            id=UUID(claims["sub"]),
            email=claims.get("email"),
            role=claims.get("role"),
            is_anonymous=is_anon,
            email_verified=bool(verified) if verified is not None else False,
            claims=claims,
        )
    except (jwt.PyJWTError, ValueError) as exc:
        logger.info("JWT rejected: %s", exc)
        raise unauthorized from exc


async def require_verified_user(user: Annotated[AuthUser, Depends(current_user)]) -> AuthUser:
    """Reject anonymous guests and unverified emails before publishing tickets or submitting proposals."""
    if user.is_anonymous:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Guest accounts must sign up and verify an email before publishing or submitting proposals",
        )
    claim_verified = _claim_email_verified(user.claims)
    if claim_verified is True:
        return user
    if claim_verified is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verify your email address before publishing tickets or submitting proposals",
        )

    # Check auth.users / profiles when JWT doesn't explicitly carry email_verified.
    row = await db.fetchrow(
        """select p.is_guest, (to_jsonb(u) ->> 'email_confirmed_at') is not null as confirmed
             from auth.users u
             left join public.profiles p on p.id = u.id
            where u.id = $1""",
        user.id,
    )
    if row is None or row["is_guest"] or not row["confirmed"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verify your email address before publishing tickets or submitting proposals",
        )
    user.email_verified = True
    return user


async def require_admin(user: Annotated[AuthUser, Depends(current_user)]) -> AuthUser:
    """Authorize exclusively against `public.profiles.role` (never JWT user_metadata)."""
    role = await db.fetchval("select role from public.profiles where id = $1", user.id)
    if role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin privileges required")
    user.role = "admin"
    return user


CurrentUser = Annotated[AuthUser, Depends(current_user)]
VerifiedUser = Annotated[AuthUser, Depends(require_verified_user)]
AdminUser = Annotated[AuthUser, Depends(require_admin)]
