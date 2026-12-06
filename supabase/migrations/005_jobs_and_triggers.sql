-- =============================================================================
-- 005_jobs_and_triggers.sql
-- Background job queue, debounced scope_check enqueue, stats recomputation,
-- and Supabase Realtime publication.
-- =============================================================================

create table if not exists public.jobs (
  id           bigint generated always as identity primary key,
  type         text not null check (char_length(type) > 0),
  payload      jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  status       text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts     int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts >= 1),
  run_at       timestamptz not null default now(),
  locked_at    timestamptz,
  locked_by    text,
  last_error   text,
  dedupe_key   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists jobs_poll_idx on public.jobs (run_at, id) where status = 'pending';
create unique index if not exists jobs_dedupe_pending_idx
  on public.jobs (dedupe_key)
  where status = 'pending' and dedupe_key is not null;

-- -----------------------------------------------------------------------------
-- messages (kind = 'user') -> debounced scope_check job
-- -----------------------------------------------------------------------------
create or replace function public.enqueue_scope_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.jobs (type, payload, run_at, dedupe_key)
  values (
    'scope_check',
    jsonb_build_object('channel_id', new.channel_id),
    now() + interval '30 seconds',
    'scope_check:' || new.channel_id
  )
  on conflict (dedupe_key) where status = 'pending' and dedupe_key is not null do nothing;

  return null;
end;
$$;

revoke all on function public.enqueue_scope_check() from public, anon, authenticated;

drop trigger if exists messages_scope_check on public.messages;
create trigger messages_scope_check
  after insert on public.messages
  for each row
  when (new.kind = 'user')
  execute function public.enqueue_scope_check();

-- -----------------------------------------------------------------------------
-- Freelancer profile changes -> refresh embedding
-- -----------------------------------------------------------------------------
create or replace function public.enqueue_freelancer_embedding()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.jobs (type, payload, dedupe_key)
  values (
    'compute_freelancer_embedding',
    jsonb_build_object('user_id', new.user_id),
    'freelancer_embedding:' || new.user_id
  )
  on conflict (dedupe_key) where status = 'pending' and dedupe_key is not null do nothing;

  return null;
end;
$$;

revoke all on function public.enqueue_freelancer_embedding() from public, anon, authenticated;

drop trigger if exists freelancer_profiles_embed on public.freelancer_profiles;
create trigger freelancer_profiles_embed
  after insert or update of headline, bio, skills on public.freelancer_profiles
  for each row execute function public.enqueue_freelancer_embedding();

-- -----------------------------------------------------------------------------
-- Recompute freelancer ranking stats from source-of-truth tables:
--   * Only reviews with counts_for_ranking = true affect rating_sum / review_count
--   * Client-cancelled tickets (t.status = 'cancelled' and cancelled_by = 'owner')
--     are excluded from accepted_count so freelancers are not penalised.
-- -----------------------------------------------------------------------------
create or replace function public.recompute_freelancer_stats(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.freelancer_profiles fp where fp.user_id = p_user) then
    return;
  end if;

  insert into public.freelancer_stats (user_id, rating_sum, review_count, accepted_count, completed_count, updated_at)
  select
    p_user,
    coalesce((
      select sum(r.rating)
        from public.reviews r
       where r.reviewee_id = p_user
         and r.reviewee_role = 'freelancer'
         and r.counts_for_ranking = true
    ), 0),
    (
      select count(*)
        from public.reviews r
       where r.reviewee_id = p_user
         and r.reviewee_role = 'freelancer'
         and r.counts_for_ranking = true
    ),
    (
      select count(*)
        from public.proposals p
        join public.tickets t on t.id = p.ticket_id
       where p.freelancer_id = p_user
         and p.status = 'accepted'
         and not (t.status = 'cancelled' and coalesce(t.cancelled_by, 'owner') = 'owner')
    ),
    (
      select count(*)
        from public.tickets t
       where t.assigned_freelancer_id = p_user
         and t.status = 'completed'
    ),
    now()
  on conflict (user_id) do update set
    rating_sum      = excluded.rating_sum,
    review_count    = excluded.review_count,
    accepted_count  = excluded.accepted_count,
    completed_count = excluded.completed_count,
    updated_at      = now();
end;
$$;

revoke all on function public.recompute_freelancer_stats(uuid) from public, anon, authenticated;

create or replace function public.sync_freelancer_stats_from_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_role text;
begin
  v_user := case when tg_op = 'DELETE' then old.reviewee_id else new.reviewee_id end;
  v_role := case when tg_op = 'DELETE' then old.reviewee_role else new.reviewee_role end;
  if v_role = 'freelancer' then
    perform public.recompute_freelancer_stats(v_user);
  end if;
  return null;
end;
$$;

revoke all on function public.sync_freelancer_stats_from_review() from public, anon, authenticated;

drop trigger if exists reviews_sync_stats on public.reviews;
create trigger reviews_sync_stats
  after insert or update or delete on public.reviews
  for each row execute function public.sync_freelancer_stats_from_review();

-- -----------------------------------------------------------------------------
-- Supabase Realtime
-- -----------------------------------------------------------------------------
do $$
begin
  alter publication supabase_realtime add table public.messages;
exception
  when duplicate_object or undefined_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.milestones;
exception
  when duplicate_object or undefined_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.brief_versions;
exception
  when duplicate_object or undefined_object then null;
end;
$$;
