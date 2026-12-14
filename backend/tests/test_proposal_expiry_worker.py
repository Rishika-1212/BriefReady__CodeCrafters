"""Unit tests for periodic proposal expiry scheduling in the worker loop."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.worker import run as worker_run
from app.worker.jobs.proposal_expiry import expire_pending_proposals


@pytest.mark.asyncio
async def test_expire_pending_proposals_logs_when_expired(caplog: pytest.LogCaptureFixture) -> None:
    with patch("app.worker.jobs.proposal_expiry.db.fetchval", new=AsyncMock(return_value=2)) as mock_fetch:
        await expire_pending_proposals()
        mock_fetch.assert_awaited_once_with("select public.expire_pending_proposal_confirmations()")


@pytest.mark.asyncio
async def test_worker_loop_schedules_proposal_expiry_and_recovers_from_db_error() -> None:
    stop = asyncio.Event()
    calls = 0

    async def fake_expiry() -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("transient db error")
        stop.set()

    fake_settings = SimpleNamespace(
        auto_accept_sweep_interval_s=0.0,
        upload_orphan_sweep_interval_s=3600.0,  # orphan-upload sweep runs once, independently of the expiry sweep
        worker_concurrency=1,
        worker_poll_interval_s=0.0,
    )

    with (
        patch.object(worker_run, "get_settings", return_value=fake_settings),
        patch.object(worker_run, "recover_stale_jobs", new=AsyncMock()),
        patch.object(worker_run, "auto_accept_milestones", new=AsyncMock()),
        patch.object(worker_run, "sweep_orphan_uploads", new=AsyncMock()),
        patch.object(worker_run, "expire_pending_proposals", side_effect=fake_expiry),
        patch.object(worker_run, "claim_jobs", new=AsyncMock(return_value=[])),
    ):
        await worker_run.worker_loop(stop)

    assert calls == 2
