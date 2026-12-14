"""BriefReady v2 API entrypoint:  uvicorn app.main:app --reload"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.ai_client import get_ai_client
from app.core.config import get_settings
from app.core.db import db, install_db_exception_handlers
from app.core.rate_limit import close_store, enforce_rate_limit, get_store
from app.modules.admin.router import router as admin_router
from app.modules.brief.router import router as brief_router
from app.modules.milestones.router import router as milestones_router
from app.modules.plans.router import router as plans_router
from app.modules.profiles.router import router as profiles_router
from app.modules.reports.router import router as reports_router
from app.modules.warnings.router import router as warnings_router
from app.modules.reviews.router import router as reviews_router
from app.modules.search.router import router as search_router
from app.modules.servers.router import router as servers_router
from app.modules.tickets.router import router as tickets_router
from app.modules.tickets.service import IllegalTransitionError
from app.modules.uploads.router import router as uploads_router


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    logging.basicConfig(level=s.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    await db.connect()
    get_store()  # build the rate-limit store early so a misconfiguration fails at startup
    try:
        yield
    finally:
        await get_ai_client().aclose()
        await close_store()
        await db.disconnect()


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(
        title="BriefReady API",
        version="2.0.0",
        lifespan=lifespan,
        description="Briefs -> tickets -> AI proposal copilot -> project servers -> deliverable milestones & reviews.",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=s.cors_origin_list,
        allow_origin_regex=s.cors_origin_regex,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Retry-After", "Idempotent-Replayed"],
        max_age=600,
    )
    install_db_exception_handlers(app)

    @app.exception_handler(IllegalTransitionError)
    async def _illegal_transition(_: Request, exc: IllegalTransitionError) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={"detail": str(exc), "code": "illegal_transition", "current": exc.current, "target": exc.target},
        )

    # Every API route passes through the central rate limiter (global per-user / per-IP + any `@rate_limited` policy).
    routers = (brief_router, tickets_router, search_router, servers_router, milestones_router, reviews_router, admin_router, uploads_router, reports_router, warnings_router, plans_router, profiles_router)
    for r in routers:
        app.include_router(r, prefix=s.api_prefix, dependencies=[Depends(enforce_rate_limit)])

    @app.get("/health", tags=["health"])
    @app.get(f"{s.api_prefix}/health", tags=["health"], include_in_schema=False)
    async def health() -> dict[str, str]:
        try:
            db_ok = await db.ping()
        except Exception:  # noqa: BLE001
            db_ok = False
        gemini_ready = bool(s.gemini_api_key and s.gemini_api_key.strip())
        overall_ok = db_ok and (gemini_ready or s.ai_engine_mode in ("auto", "http"))
        return {
            "status": "ok" if overall_ok else "degraded",
            "database": "up" if db_ok else "down",
            "gemini": "ready" if gemini_ready else "unconfigured",
            "ai_engine_mode": s.ai_engine_mode,
        }

    return app


app = create_app()
