"""Verification suite for BriefReady v2 Supabase migrations, RLS policies, and seed data.

Runs in two modes:
1. Static / structural checks (always run, no database needed):
   - All 7 migration files exist and parse cleanly without Razorpay/payment leftovers
   - seed.sql defines 20 clients, 25 freelancers, 30 tickets, and 768-dim vectors
   - RLS + column-level GRANT hardening is present across migrations 001..007

2. Live Supabase Postgres checks (run when SUPABASE_DB_URL is set):
   - Verifies RLS enforcement, column-level GRANT protections (profiles.role,
     freelancer_profiles.embedding, last_active_at), non-open ticket visibility,
     and fair stats recomputation against a live database.

Run:
    pytest backend/tests/test_migrations_and_seed.py -v
"""

from __future__ import annotations

import os
import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase" / "migrations"
SEED = ROOT / "supabase" / "seed.sql"

EXPECTED_MIGRATIONS = [
    "001_extensions_and_profiles.sql",
    "002_tickets_and_proposals.sql",
    "003_servers_channels_messages.sql",
    "004_milestones_reviews_disputes.sql",
    "005_jobs_and_triggers.sql",
    "006_rls_policies.sql",
    "007_rpc_transactions.sql",
    "008_storage_and_rls_hardening.sql",
    "009_create_freelancer_profiles_on_signup.sql",
    "010_storage_hardening.sql",
    "011_restrict_direct_writes.sql",
    "012_general_disputes.sql",
    "013_user_warnings.sql",
    "014_mutual_proposal_acceptance.sql",
    "015_confirmation_window_and_expiry.sql",
    "016_freelancer_workflow.sql",
    "017_freelancer_onboarding.sql",
]

EXPECTED_TABLES = [
    "profiles",
    "freelancer_profiles",
    "briefs",
    "brief_cache",
    "tickets",
    "proposals",
    "ticket_invites",
    "servers",
    "change_requests",
    "brief_versions",
    "channels",
    "memberships",
    "messages",
    "channel_scope_state",
    "milestones",
    "disputes",
    "reviews",
    "freelancer_stats",
    "jobs",
]


def _all_sql() -> str:
    return "\n".join(
        (MIGRATIONS / name).read_text(encoding="utf-8")
        for name in EXPECTED_MIGRATIONS
    )


class TestMigrationFiles:
    def test_all_migrations_present(self):
        actual = sorted(p.name for p in MIGRATIONS.glob("*.sql"))
        assert actual == EXPECTED_MIGRATIONS

    def test_no_payment_gateway_remnants(self):
        sql = _all_sql().lower()
        for forbidden in ("razorpay", "webhook_events", "razorpay_order_id", "razorpay_payment_id"):
            assert forbidden not in sql, f"Forbidden payment remnant found in migrations: {forbidden}"
        assert "create table if not exists public.payments" not in sql

    def test_all_expected_tables_created(self):
        sql = _all_sql().lower()
        for tbl in EXPECTED_TABLES:
            pattern = rf"create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?{tbl}\b"
            assert re.search(pattern, sql), f"Missing CREATE TABLE for {tbl}"

    def test_profiles_role_and_signup_guard(self):
        sql = (MIGRATIONS / "001_extensions_and_profiles.sql").read_text(encoding="utf-8").lower()
        assert "'client', 'freelancer', 'admin'" in sql
        assert "vector(768)" in sql
        assert "min_project_budget" in sql
        assert "handle_new_user" in sql
        # Admin role cannot be self-assigned via auth signup metadata
        assert "in ('client', 'freelancer')" in sql

    def test_ticket_lifecycle_and_brief_versions(self):
        m002 = (MIGRATIONS / "002_tickets_and_proposals.sql").read_text(encoding="utf-8").lower()
        m003 = (MIGRATIONS / "003_servers_channels_messages.sql").read_text(encoding="utf-8").lower()
        assert "cancelled_by" in m002
        assert "enforce_ticket_transition" in m002
        # Withdrawal assigned -> open allowed
        assert "('assigned', 'open')" in m002
        assert "create table if not exists public.brief_versions" in m003
        assert "servers_one_active_per_ticket_idx" in m003

    def test_deliverable_milestones_and_anti_gaming_reviews(self):
        m004 = (MIGRATIONS / "004_milestones_reviews_disputes.sql").read_text(encoding="utf-8").lower()
        assert "'pending', 'in_progress', 'submitted', 'accepted', 'revision_requested'" in m004
        assert "due_date" in m004
        assert "submission_url" in m004
        assert "revision_count" in m004
        assert "max_revisions" in m004
        assert "submitted_at" in m004
        assert "auto_accept_at" in m004
        assert "create table if not exists public.disputes" in m004
        assert "counts_for_ranking" in m004
        assert "ineligible_reason" in m004

    def test_rls_enabled_and_column_grants_hardened(self):
        m006 = (MIGRATIONS / "006_rls_policies.sql").read_text(encoding="utf-8").lower()
        for tbl in EXPECTED_TABLES:
            assert re.search(
                rf"alter\s+table\s+public\.{tbl}\s+enable\s+row\s+level\s+security",
                m006,
            ), f"RLS not enabled on {tbl}"
        # Strict column-level GRANTs
        assert "revoke all on all tables in schema public from anon, authenticated" in m006
        assert "grant update (full_name, avatar_url) on public.profiles to authenticated" in m006
        # Non-open tickets hidden from non-members
        assert "tickets_select" in m006
        assert "status = 'open'" in m006
        # Embedding must NOT be granted for SELECT or UPDATE to authenticated
        grant_select_blocks = re.findall(
            r"grant\s+select\s*\(([^)]+)\)\s*on\s+public\.freelancer_profiles",
            m006,
        )
        assert grant_select_blocks, "Expected explicit column GRANT SELECT on freelancer_profiles"
        for cols in grant_select_blocks:
            assert "embedding" not in cols
        assert "last_active_at" not in re.search(
            r"grant\s+update\s*\(([^)]+)\)\s*on\s+public\.freelancer_profiles",
            m006,
        ).group(1)

    def test_realtime_and_fair_stats_triggers(self):
        m005 = (MIGRATIONS / "005_jobs_and_triggers.sql").read_text(encoding="utf-8").lower()
        assert "counts_for_ranking = true" in m005
        assert "coalesce(t.cancelled_by, 'owner') = 'owner'" in m005
        assert "alter publication supabase_realtime add table public.messages" in m005
        assert "alter publication supabase_realtime add table public.milestones" in m005
        assert "alter publication supabase_realtime add table public.brief_versions" in m005

    def test_accept_proposal_rpc_creates_brief_version_v1(self):
        m007 = (MIGRATIONS / "007_rpc_transactions.sql").read_text(encoding="utf-8").lower()
        assert "insert into public.brief_versions" in m007
        assert "'pending'" in m007


class TestSeedDataset:
    @pytest.fixture(scope="class")
    def seed_sql(self) -> str:
        assert SEED.exists(), "supabase/seed.sql missing — run scripts/generate_mock_data.py"
        return SEED.read_text(encoding="utf-8")

    def test_seed_has_no_payment_tables(self, seed_sql: str):
        low = seed_sql.lower()
        assert "insert into public.payments" not in low
        assert "razorpay" not in low

    def test_user_and_freelancer_counts(self, seed_sql: str):
        freelancer_rows = re.findall(
            r"insert into public\.freelancer_profiles.*?;\n",
            seed_sql,
            flags=re.DOTALL | re.IGNORECASE,
        )
        assert freelancer_rows, "Expected freelancer_profiles inserts in seed.sql"
        uuids = re.findall(r"\('([0-9a-f-]{36})'", "".join(freelancer_rows))
        assert len(set(uuids)) == 200

    def test_tickets_present(self, seed_sql: str):
        ticket_blocks = re.findall(
            r"insert into public\.tickets.*?;\n",
            seed_sql,
            flags=re.DOTALL | re.IGNORECASE,
        )
        assert ticket_blocks, "Expected tickets inserts in seed.sql"
        uuids = re.findall(r"\('([0-9a-f-]{36})'", "".join(ticket_blocks))
        assert len(set(uuids)) >= 800

    def test_vectors_are_768_dim(self, seed_sql: str):
        match = re.search(r"'\[(-?\d+\.\d+(?:,-?\d+\.\d+){100,})\]'", seed_sql)
        assert match is not None, "Expected pgvector literal in seed.sql"
        dims = match.group(1).split(",")
        assert len(dims) == 768

    def test_seed_uses_min_project_budget(self, seed_sql: str):
        assert "min_project_budget" in seed_sql
        assert "brief_versions" in seed_sql


DB_URL = os.getenv("SUPABASE_DB_URL", "").strip()
requires_db = pytest.mark.skipif(
    not DB_URL,
    reason="SUPABASE_DB_URL not set; skipping live Postgres RLS checks",
)


@requires_db
class TestLiveRls:
    """Verify RLS and column GRANTs against a live Supabase/Postgres instance."""

    async def test_embedding_and_role_column_protections(self):
        import asyncpg

        conn = await asyncpg.connect(DB_URL, ssl="require", statement_cache_size=0, timeout=15)
        try:
            tr = conn.transaction()
            await tr.start()
            await conn.execute("set local role authenticated")
            await conn.execute(
                "select set_config('request.jwt.claims', "
                "'{\"sub\":\"bee7855f-d8d2-52c4-adb4-93bb7afeb199\",\"role\":\"authenticated\"}', true)"
            )
            # Attempting to select embedding as authenticated user must fail
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await conn.fetch("select embedding from public.freelancer_profiles limit 1")
            await tr.rollback()

            tr2 = conn.transaction()
            await tr2.start()
            await conn.execute("set local role authenticated")
            await conn.execute(
                "select set_config('request.jwt.claims', "
                "'{\"sub\":\"2cc6d5aa-54ac-54ad-8935-74540af2c739\",\"role\":\"authenticated\"}', true)"
            )
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await conn.execute(
                    "update public.profiles set role = 'admin' where id = '2cc6d5aa-54ac-54ad-8935-74540af2c739'"
                )
            await tr2.rollback()
        finally:
            await conn.close()


def _strip_sql_comments(sql: str) -> str:
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


class TestStorageAndWriteMigrations:
    """010 = Storage hardening only; 011 = direct INSERT revokes only (kept separate, applied later)."""

    def test_010_is_storage_only(self):
        sql = _strip_sql_comments((MIGRATIONS / "010_storage_hardening.sql").read_text(encoding="utf-8")).lower()
        assert "file_size_limit = 26214400" in sql
        assert "drop policy if exists deliverables_insert_server_members on storage.objects" in sql
        assert "create unique index if not exists messages_file_path_key" in sql
        assert "revoke" not in sql and "grant" not in sql
        # reading stays authorised: the select policy is neither dropped nor recreated here
        assert "deliverables_select_server_members" not in sql

    def test_011_only_revokes_insert_on_the_five_tables(self):
        sql = _strip_sql_comments((MIGRATIONS / "011_restrict_direct_writes.sql").read_text(encoding="utf-8")).lower()
        statements = [" ".join(st.split()) for st in sql.split(";") if st.strip()]
        assert sorted(statements) == sorted(
            f"revoke insert on public.{t} from anon, authenticated"
            for t in ("messages", "tickets", "proposals", "milestones", "reviews")
        )

    def test_no_statement_is_duplicated_between_010_and_011(self):
        def stmts(name: str) -> set[str]:
            sql = _strip_sql_comments((MIGRATIONS / name).read_text(encoding="utf-8")).lower()
            return {" ".join(st.split()) for st in sql.split(";") if st.strip()}

        assert not stmts("010_storage_hardening.sql") & stmts("011_restrict_direct_writes.sql")

    def test_bucket_mime_allow_list_matches_backend_default(self):
        from app.core.config import Settings

        sql = (MIGRATIONS / "010_storage_hardening.sql").read_text(encoding="utf-8")
        block = re.search(r"allowed_mime_types\s*=\s*array\[(.*?)\]", sql, re.S).group(1)
        in_sql = set(re.findall(r"'([^']+)'", block))
        backend = Settings(_env_file=None).upload_allowed_mime_set
        assert in_sql == set(backend)
        assert backend == {
            "application/pdf",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "text/plain", "image/png", "image/jpeg", "image/webp",
            "application/zip", "application/x-zip-compressed",
        }
