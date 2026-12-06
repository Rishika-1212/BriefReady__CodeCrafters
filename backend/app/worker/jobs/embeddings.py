"""Generate pgvector embeddings for tickets and freelancer profiles."""
from __future__ import annotations

import logging
from typing import Any
from uuid import UUID

from app.core.ai_client import get_ai_client, to_vector_literal, validate_embedding
from app.core.db import db
from app.modules.search.service import ticket_embedding_text

logger = logging.getLogger(__name__)


def freelancer_embedding_text(headline: str, bio: str, skills: list[str]) -> str:
    return "\n".join(p for p in (headline, bio, "Skills: " + ", ".join(skills) if skills else "") if p)[:8000]


async def compute_ticket_embedding(job: dict[str, Any]) -> None:
    ticket_id = UUID(str(job["payload"]["ticket_id"]))
    row = await db.fetchrow("select title, brief, skills from tickets where id = $1", ticket_id)
    if row is None:
        logger.warning("ticket %s no longer exists; skipping embedding", ticket_id)
        return
    text = ticket_embedding_text(row["title"], row["brief"], row["skills"])
    vec = validate_embedding(await get_ai_client().embed_text(text, task="document"))
    await db.execute(
        "update tickets set embedding = $2::text::vector, embedding_updated_at = now() where id = $1", ticket_id, to_vector_literal(vec)
    )
    logger.info("embedded ticket %s", ticket_id)


async def compute_freelancer_embedding(job: dict[str, Any]) -> None:
    user_id = UUID(str(job["payload"]["user_id"]))
    row = await db.fetchrow("select headline, bio, skills from freelancer_profiles where user_id = $1", user_id)
    if row is None:
        return
    text = freelancer_embedding_text(row["headline"], row["bio"], list(row["skills"]))
    if not text.strip():
        return
    vec = validate_embedding(await get_ai_client().embed_text(text, task="document"))
    await db.execute(
        "update freelancer_profiles set embedding = $2::text::vector, embedding_updated_at = now() where user_id = $1",
        user_id, to_vector_literal(vec),
    )
    logger.info("embedded freelancer %s", user_id)
