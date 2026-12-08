-- Create the marketplace profile required for a freelancer to submit proposals.
-- The app currently captures a name and role at signup, so new profiles start
-- with the schema defaults and can be completed when profile editing is added.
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
  v_name  text    := nullif(btrim(coalesce(v_meta ->> 'full_name', v_meta ->> 'display_name', v_meta ->> 'name')), '');
begin
  -- Never accept 'admin' from sign-up metadata.
  if v_guest or v_role is null or v_role not in ('client', 'freelancer') then
    v_role := 'client';
  end if;

  insert into public.profiles (id, role, full_name, avatar_url, is_guest)
  values (
    new.id,
    v_role,
    v_name,
    nullif(btrim(v_meta ->> 'avatar_url'), ''),
    v_guest
  )
  on conflict (id) do nothing;

  if v_role = 'freelancer' then
    insert into public.freelancer_profiles (user_id, display_name)
    values (new.id, coalesce(v_name, ''))
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$$;

-- Existing freelancer accounts also need the required profile before they can
-- submit proposals. Preserve any profiles that are already present.
insert into public.freelancer_profiles (user_id, display_name)
select p.id, coalesce(p.full_name, '')
from public.profiles p
where p.role = 'freelancer'
on conflict (user_id) do nothing;

revoke all on function public.handle_new_user() from public, anon, authenticated;
