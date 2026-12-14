"""72-hour expiry background job for unconfirmed accepted proposals."""
from __future__ import annotations

import logging
from typing import Any

from app.core.db import db

logger = logging.getLogger(__name__)


async def expire_pending_proposals(job: dict[str, Any] | None = None) -> None:
    count = await db.fetchval("select public.expire_pending_proposal_confirmations()")
    if count:
        logger.info("expired %d unconfirmed proposal(s) after 72-hour confirmation window", count)
