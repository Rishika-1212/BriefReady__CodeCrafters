-- =============================================================================
-- 012_freelancer_onboarding.sql
-- Additive only. Resume-style details a freelancer enters at sign-up (no file upload).
-- Clients can read them through the API when they open a freelancer's profile.
-- =============================================================================
alter table public.freelancer_profiles
  add column if not exists categories     text[] not null default '{}',
  add column if not exists phone          text   not null default '',
  add column if not exists contact_email  text   not null default '',
  add column if not exists education      jsonb  not null default '[]'::jsonb check (jsonb_typeof(education) = 'array'),
  add column if not exists experience     jsonb  not null default '[]'::jsonb check (jsonb_typeof(experience) = 'array'),
  add column if not exists extracurricular jsonb not null default '[]'::jsonb check (jsonb_typeof(extracurricular) = 'array'),
  add column if not exists certificates   jsonb  not null default '[]'::jsonb check (jsonb_typeof(certificates) = 'array'),
  add column if not exists project_links  jsonb  not null default '[]'::jsonb check (jsonb_typeof(project_links) = 'array'),
  add column if not exists onboarded      boolean not null default false;

create index if not exists freelancer_profiles_categories_gin_idx
  on public.freelancer_profiles using gin (categories);
