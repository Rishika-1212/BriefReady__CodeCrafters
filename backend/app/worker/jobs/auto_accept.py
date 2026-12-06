"""7-day auto-accept background job for unreviewed submitted milestones."""
from __future__ import annotations

import logging
from typing import Any

from app.modules.milestones.service import auto_accept_due_milestones

logger = logging.getLogger(__name__)


async def auto_accept_milestones(job: dict[str, Any] | None = None) -> None:
    count = await auto_accept_due_milestones()
    if count:
        logger.info("auto-accepted %d milestone(s) after 7-day review window", count)
