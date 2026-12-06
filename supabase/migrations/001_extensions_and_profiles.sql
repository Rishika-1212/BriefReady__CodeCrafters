-- =============================================================================
-- 001_extensions_and_profiles.sql
-- Extensions, shared trigger helpers, identity tables, and auth.users bridge.
--
-- Conventions:
--   * Money columns are NUMERIC(12,2) in INR project budgets (no escrow/gateways).
--   * freelancer_profiles.min_project_budget / max_project_budget = fixed-price
--     project budget band in INR (directly comparable to tickets.budget_min/max).
--   * SECURITY DEFINER functions pin `set search_path = ''` and schema-qualify.
-- =============================================================================

create extension if not exists pgcrypto;
create extension if not exists vector;

-- -----------------------------------------------------------------------------
-- Shared trigger helpers
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.normalize_skills()
returns trigger
language plpgsql
as $$
begin
  new.skills := coalesce((
    select array_agg(skill order by first_pos)
      from (
        select lower(btrim(s)) as skill, min(ord) as first_pos
          from unnest(new.skills) with ordinality as t(s, ord)
         where btrim(s) <> ''
         group by 1
      ) x
  ), '{}');
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- profiles: 1:1 with auth.users
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  role        text not null default 'client'
              check (role in ('client', 'freelancer', 'admin')),
  full_name   text,
  avatar_url  text,
  is_guest    boolean not null default false,
  created_at  timestamptz not null default now()
);

comment on column public.profiles.role is
  'Chosen once at sign-up (client/freelancer) or promoted server-side to admin. Not client-updatable.';
comment on column public.profiles.is_guest is
  'True for anonymous (guest) sessions; flips to false when upgraded.';

-- -----------------------------------------------------------------------------
-- freelancer_profiles
-- -----------------------------------------------------------------------------
create table if not exists public.freelancer_profiles (
  user_id              uuid primary key references public.profiles (id) on delete cascade,
  display_name         text not null default '',
  headline             text not null default '',
  bio                  text not null default '',
  skills               text[] not null default '{}',
  min_project_budget   numeric(12, 2) not null default 0 check (min_project_budget >= 0),
  max_project_budget   numeric(12, 2) check (max_project_budget is null or max_project_budget >= min_project_budget),
  available            boolean not null default true,
  availability         text not null default 'available' check (availability in ('available', 'part_time', 'busy')),
  location             text not null default '',
  portfolio_url        text,
  github_url           text,
  embedding            vector(768),
  embedding_updated_at timestamptz,
  last_active_at       timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

comment on column public.freelancer_profiles.min_project_budget is
  'Minimum fixed-price project budget in INR (directly comparable to tickets.budget_max).';
comment on column public.freelancer_profiles.last_active_at is
  'Service-managed (touch_last_active RPC / backend). Not client-writable.';

create index if not exists freelancer_profiles_embedding_hnsw_idx
  on public.freelancer_profiles using hnsw (embedding vector_cosine_ops);
create index if not exists freelancer_profiles_skills_gin_idx
  on public.freelancer_profiles using gin (skills);
create index if not exists freelancer_profiles_available_active_idx
  on public.freelancer_profiles (available, last_active_at desc);

drop trigger if exists freelancer_profiles_norm on public.freelancer_profiles;
create trigger freelancer_profiles_norm
  before insert or update of skills on public.freelancer_profiles
  for each row execute function public.normalize_skills();

drop trigger if exists freelancer_profiles_updated on public.freelancer_profiles;
create trigger freelancer_profiles_updated
  before update on public.freelancer_profiles
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- past_projects
-- -----------------------------------------------------------------------------
create table if not exists public.past_projects (
  id             uuid primary key default gen_random_uuid(),
  freelancer_id  uuid not null references public.freelancer_profiles (user_id) on delete cascade,
  title          text not null check (char_length(btrim(title)) > 0),
  brief_summary  text not null,
  completed_at   date
);

create index if not exists past_projects_freelancer_idx
  on public.past_projects (freelancer_id, completed_at desc);

-- -----------------------------------------------------------------------------
-- auth.users -> profiles bridge
-- -----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_raw   jsonb   := to_jsonb(new);
  v_meta  jsonb   := coalesce(v_raw -> 'raw_user_meta_data', '{}'::jsonb);
  v_role  text    := v_meta ->> 'role';
  v_guest boolean := coalesce((v_raw ->> 'is_anonymous')::boolean, false);
begin
  -- Never accept 'admin' from sign-up metadata.
  if v_guest or v_role is null or v_role not in ('client', 'freelancer') then
    v_role := 'client';
  end if;

  insert into public.profiles (id, role, full_name, avatar_url, is_guest)
  values (
    new.id,
    v_role,
    nullif(btrim(coalesce(v_meta ->> 'full_name', v_meta ->> 'display_name', v_meta ->> 'name')), ''),
    nullif(btrim(v_meta ->> 'avatar_url'), ''),
    v_guest
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

create or replace function public.handle_user_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guest boolean := coalesce((to_jsonb(new) ->> 'is_anonymous')::boolean, false);
begin
  update public.profiles
     set is_guest = v_guest
   where id = new.id
     and is_guest is distinct from v_guest;
  return new;
end;
$$;

revoke all on function public.handle_new_user()    from public, anon, authenticated;
revoke all on function public.handle_user_updated() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

drop trigger if exists on_auth_user_updated on auth.users;
create trigger on_auth_user_updated
  after update on auth.users
  for each row execute function public.handle_user_updated();
