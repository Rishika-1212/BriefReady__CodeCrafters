-- BriefReady v2: close the direct PostgREST write path for business records.
--
-- Scope: table-level INSERT privileges only. SELECT, UPDATE, DELETE, RLS policies and Realtime are untouched.
--
-- DO NOT APPLY until the five workflows below have been tested end-to-end through the FastAPI backend:
-- posting chat messages, creating tickets, submitting proposals, creating milestones and creating reviews.
-- Apply it after 010_storage_hardening.sql.
--
-- Why it is safe for the application:
--   * The frontend writes only through the API (it has no supabase-js insert/rpc calls for these tables).
--   * The backend connects with its own database role (DATABASE_URL), not through PostgREST, so it is unaffected.
--   * Rows created by triggers and RPCs (e.g. accept_proposal, the stats triggers) run as `security definer`
--     functions and need no INSERT privilege on the calling role.
--   * service_role keeps its privileges.
--
-- Revoking a table-level privilege in Postgres also removes the column-level INSERT grants made in 006 and 008.
-- The existing INSERT RLS policies stay in place but become unreachable for these roles.
revoke insert on public.messages   from anon, authenticated;
revoke insert on public.tickets    from anon, authenticated;
revoke insert on public.proposals  from anon, authenticated;
revoke insert on public.milestones from anon, authenticated;
revoke insert on public.reviews    from anon, authenticated;
