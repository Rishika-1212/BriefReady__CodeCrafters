-- Minimal stand-in for Supabase's `auth` schema so supabase/migrations/*.sql can run on vanilla Postgres + pgvector.
create schema if not exists auth;
create table if not exists auth.users (
  id                 uuid primary key default gen_random_uuid(),
  email              text,
  email_confirmed_at timestamptz default now(),
  is_anonymous       boolean default false,
  raw_user_meta_data jsonb default '{}'::jsonb,
  created_at         timestamptz default now()
);
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
