-- =============================================================================
-- 006_rls_policies.sql
-- Row-Level Security on EVERY table + strict column-level GRANTs.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Deny-by-default baseline
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Helper predicates (SECURITY DEFINER, search_path = '')
-- ---------------------------------------------------------------------------
create or replace function public.current_user_role()
returns text
language sql stable security definer set search_path = ''
as $$
  select p.role from public.profiles p where p.id = (select auth.uid());
$$;

create or replace function public.is_server_member(p_server_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
     where m.server_id = p_server_id
       and m.user_id   = (select auth.uid())
  );
$$;

create or replace function public.is_member_of(p_server_id uuid, p_user_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
     where m.server_id = p_server_id
       and m.user_id   = p_user_id
  );
$$;

create or replace function public.is_server_owner(p_server_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.servers s
     where s.id       = p_server_id
       and s.owner_id = (select auth.uid())
  );
$$;

create or replace function public.is_channel_member(p_channel_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
      from public.channels c
      join public.memberships m on m.server_id = c.server_id
     where c.id      = p_channel_id
       and m.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_server_completed(p_server_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.servers s
     where s.id = p_server_id and s.status = 'completed'
  );
$$;

revoke all on function public.current_user_role()       from public, anon;
revoke all on function public.is_server_member(uuid)    from public, anon;
revoke all on function public.is_member_of(uuid, uuid)  from public, anon;
revoke all on function public.is_server_owner(uuid)     from public, anon;
revoke all on function public.is_channel_member(uuid)   from public, anon;
revoke all on function public.is_server_completed(uuid) from public, anon;

grant execute on function public.current_user_role()       to authenticated, service_role;
grant execute on function public.is_server_member(uuid)    to authenticated, service_role;
grant execute on function public.is_member_of(uuid, uuid)  to authenticated, service_role;
grant execute on function public.is_server_owner(uuid)     to authenticated, service_role;
grant execute on function public.is_channel_member(uuid)   to authenticated, service_role;
grant execute on function public.is_server_completed(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Enable RLS on EVERY table
-- ---------------------------------------------------------------------------
alter table public.profiles            enable row level security;
alter table public.freelancer_profiles enable row level security;
alter table public.past_projects       enable row level security;
alter table public.briefs              enable row level security;
alter table public.brief_cache         enable row level security;
alter table public.tickets             enable row level security;
alter table public.proposals           enable row level security;
alter table public.ticket_invites      enable row level security;
alter table public.servers             enable row level security;
alter table public.brief_versions      enable row level security;
alter table public.change_requests     enable row level security;
alter table public.channels            enable row level security;
alter table public.memberships         enable row level security;
alter table public.messages            enable row level security;
alter table public.channel_scope_state enable row level security;
alter table public.milestones          enable row level security;
alter table public.disputes            enable row level security;
alter table public.reviews             enable row level security;
alter table public.freelancer_stats    enable row level security;
alter table public.jobs                enable row level security;

-- ---------------------------------------------------------------------------
-- 3. Column-level GRANTs for `authenticated`
-- ---------------------------------------------------------------------------
grant select on
  public.profiles, public.past_projects, public.briefs,
  public.proposals, public.ticket_invites,
  public.servers, public.brief_versions, public.change_requests,
  public.channels, public.memberships, public.messages,
  public.milestones, public.disputes, public.reviews
to authenticated;

-- Never expose raw embedding vectors via PostgREST SELECT
grant select (
  user_id, display_name, headline, bio, skills,
  min_project_budget, max_project_budget, available, availability,
  location, portfolio_url, github_url, created_at, updated_at
) on public.freelancer_profiles to authenticated;

grant select (
  id, owner_id, brief_id, title, raw_request, brief, readiness_score,
  skills, budget_min, budget_max, deadline, status,
  assigned_freelancer_id, agreed_price, cancelled_by,
  published_at, assigned_at, completed_at, created_at, updated_at
) on public.tickets to authenticated;

-- profiles: role and is_guest are NEVER client-writable.
grant update (full_name, avatar_url) on public.profiles to authenticated;

-- freelancer_profiles: embedding and last_active_at are service-managed.
grant insert (
  user_id, display_name, headline, bio, skills,
  min_project_budget, max_project_budget, available, availability,
  location, portfolio_url, github_url
) on public.freelancer_profiles to authenticated;

grant update (
  display_name, headline, bio, skills,
  min_project_budget, max_project_budget, available, availability,
  location, portfolio_url, github_url
) on public.freelancer_profiles to authenticated;

grant insert, update, delete on public.past_projects to authenticated;

grant insert, update, delete on public.briefs to authenticated;

-- tickets: status/assigned_freelancer_id/agreed_price/embedding are service-managed after publish.
grant insert (owner_id, brief_id, title, raw_request, brief, readiness_score, skills, budget_min, budget_max, deadline, status)
  on public.tickets to authenticated;
grant update (title, raw_request, brief, readiness_score, skills, budget_min, budget_max, deadline, status)
  on public.tickets to authenticated;
grant delete on public.tickets to authenticated;

grant insert (ticket_id, freelancer_id, price, timeline_days, note, assumptions, status)
  on public.proposals to authenticated;
grant update (price, timeline_days, note, assumptions, status)
  on public.proposals to authenticated;

grant insert (channel_id, server_id, author_id, content, kind, metadata) on public.messages to authenticated;

-- milestones: status, revision_count, auto_accept_at are API/worker managed.
grant insert (server_id, title, description, brief_item_id, due_date) on public.milestones to authenticated;
grant update (title, description, brief_item_id, due_date)            on public.milestones to authenticated;

-- reviews: counts_for_ranking is computed server-side only.
grant insert (server_id, reviewer_id, reviewee_id, reviewee_role, rating, comment) on public.reviews to authenticated;

-- jobs, freelancer_stats, brief_cache, channel_scope_state: NO client grants.

-- ---------------------------------------------------------------------------
-- 4. Row-Level Security Policies
-- ---------------------------------------------------------------------------

-- ===== profiles =============================================================
drop policy if exists profiles_select_authenticated on public.profiles;
create policy profiles_select_authenticated on public.profiles
  for select to authenticated
  using (true);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- ===== freelancer_profiles ==================================================
drop policy if exists freelancer_profiles_select_authenticated on public.freelancer_profiles;
create policy freelancer_profiles_select_authenticated on public.freelancer_profiles
  for select to authenticated
  using (true);

drop policy if exists freelancer_profiles_insert_own on public.freelancer_profiles;
create policy freelancer_profiles_insert_own on public.freelancer_profiles
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.current_user_role()) = 'freelancer'
  );

drop policy if exists freelancer_profiles_update_own on public.freelancer_profiles;
create policy freelancer_profiles_update_own on public.freelancer_profiles
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ===== past_projects & briefs ===============================================
drop policy if exists past_projects_select_authenticated on public.past_projects;
create policy past_projects_select_authenticated on public.past_projects
  for select to authenticated
  using (true);

drop policy if exists past_projects_manage_own on public.past_projects;
create policy past_projects_manage_own on public.past_projects
  for all to authenticated
  using (freelancer_id = (select auth.uid()))
  with check (freelancer_id = (select auth.uid()));

drop policy if exists briefs_manage_own on public.briefs;
create policy briefs_manage_own on public.briefs
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- ===== tickets ==============================================================
-- Non-members CANNOT read tickets once status != 'open'.
drop policy if exists tickets_select on public.tickets;
create policy tickets_select on public.tickets
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    or status = 'open'
    or assigned_freelancer_id = (select auth.uid())
    or (select public.current_user_role()) = 'admin'
  );

drop policy if exists tickets_insert_own on public.tickets;
create policy tickets_insert_own on public.tickets
  for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and status = 'draft'
    and (select public.current_user_role()) = 'client'
  );

drop policy if exists tickets_update_own on public.tickets;
create policy tickets_update_own on public.tickets
  for update to authenticated
  using (owner_id = (select auth.uid()) and status in ('draft', 'open'))
  with check (owner_id = (select auth.uid()) and status in ('draft', 'open', 'cancelled'));

drop policy if exists tickets_delete_own_draft on public.tickets;
create policy tickets_delete_own_draft on public.tickets
  for delete to authenticated
  using (owner_id = (select auth.uid()) and status = 'draft');

-- ===== proposals & invites ==================================================
drop policy if exists proposals_select_parties on public.proposals;
create policy proposals_select_parties on public.proposals
  for select to authenticated
  using (
    freelancer_id = (select auth.uid())
    or exists (
      select 1 from public.tickets t
       where t.id = proposals.ticket_id
         and t.owner_id = (select auth.uid())
    )
  );

drop policy if exists proposals_insert_own on public.proposals;
create policy proposals_insert_own on public.proposals
  for insert to authenticated
  with check (
    freelancer_id = (select auth.uid())
    and status = 'pending'
    and (select public.current_user_role()) = 'freelancer'
    and exists (
      select 1 from public.tickets t
       where t.id = proposals.ticket_id
         and t.status = 'open'
         and t.owner_id <> (select auth.uid())
    )
  );

drop policy if exists proposals_update_own_pending on public.proposals;
create policy proposals_update_own_pending on public.proposals
  for update to authenticated
  using (freelancer_id = (select auth.uid()) and status = 'pending')
  with check (freelancer_id = (select auth.uid()) and status in ('pending', 'withdrawn'));

drop policy if exists ticket_invites_select_parties on public.ticket_invites;
create policy ticket_invites_select_parties on public.ticket_invites
  for select to authenticated
  using (invited_by = (select auth.uid()) or freelancer_id = (select auth.uid()));

-- ===== servers / brief_versions / change_requests / channels / memberships ===
drop policy if exists servers_select_members on public.servers;
create policy servers_select_members on public.servers
  for select to authenticated
  using (public.is_server_member(id) or (select public.current_user_role()) = 'admin');

drop policy if exists brief_versions_select_members on public.brief_versions;
create policy brief_versions_select_members on public.brief_versions
  for select to authenticated
  using (public.is_server_member(server_id));

drop policy if exists change_requests_select_members on public.change_requests;
create policy change_requests_select_members on public.change_requests
  for select to authenticated
  using (public.is_server_member(server_id));

drop policy if exists channels_select_members on public.channels;
create policy channels_select_members on public.channels
  for select to authenticated
  using (public.is_server_member(server_id));

drop policy if exists memberships_select_members on public.memberships;
create policy memberships_select_members on public.memberships
  for select to authenticated
  using (public.is_server_member(server_id));

-- ===== messages =============================================================
drop policy if exists messages_select_members on public.messages;
create policy messages_select_members on public.messages
  for select to authenticated
  using (public.is_channel_member(channel_id));

drop policy if exists messages_insert_member_user_only on public.messages;
create policy messages_insert_member_user_only on public.messages
  for insert to authenticated
  with check (
    kind = 'user'
    and author_id = (select auth.uid())
    and public.is_channel_member(channel_id)
  );

-- ===== milestones & disputes ================================================
drop policy if exists milestones_select_members on public.milestones;
create policy milestones_select_members on public.milestones
  for select to authenticated
  using (public.is_server_member(server_id));

drop policy if exists milestones_insert_owner on public.milestones;
create policy milestones_insert_owner on public.milestones
  for insert to authenticated
  with check (public.is_server_owner(server_id) and status = 'pending');

drop policy if exists milestones_update_owner_pending on public.milestones;
create policy milestones_update_owner_pending on public.milestones
  for update to authenticated
  using (public.is_server_owner(server_id) and status = 'pending')
  with check (public.is_server_owner(server_id) and status = 'pending');

drop policy if exists disputes_select_parties_or_admin on public.disputes;
create policy disputes_select_parties_or_admin on public.disputes
  for select to authenticated
  using (
    raised_by = (select auth.uid())
    or (server_id is not null and public.is_server_member(server_id))
    or (select public.current_user_role()) = 'admin'
  );

-- ===== reviews ==============================================================
drop policy if exists reviews_select_authenticated on public.reviews;
create policy reviews_select_authenticated on public.reviews
  for select to authenticated
  using (true);

drop policy if exists reviews_insert_member_completed on public.reviews;
create policy reviews_insert_member_completed on public.reviews
  for insert to authenticated
  with check (
    reviewer_id = (select auth.uid())
    and reviewee_id <> (select auth.uid())
    and public.is_server_member(server_id)
    and public.is_member_of(server_id, reviewee_id)
    and public.is_server_completed(server_id)
  );

-- ===== locked-down tables ===================================================
drop policy if exists jobs_deny_all on public.jobs;
create policy jobs_deny_all on public.jobs
  as restrictive for all to anon, authenticated
  using (false) with check (false);

drop policy if exists freelancer_stats_deny_all on public.freelancer_stats;
create policy freelancer_stats_deny_all on public.freelancer_stats
  as restrictive for all to anon, authenticated
  using (false) with check (false);

drop policy if exists brief_cache_deny_all on public.brief_cache;
create policy brief_cache_deny_all on public.brief_cache
  as restrictive for all to anon, authenticated
  using (false) with check (false);

drop policy if exists channel_scope_state_deny_all on public.channel_scope_state;
create policy channel_scope_state_deny_all on public.channel_scope_state
  as restrictive for all to anon, authenticated
  using (false) with check (false);
