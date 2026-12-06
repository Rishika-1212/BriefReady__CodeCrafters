-- BriefReady v2: Storage bucket (`deliverables`), PostgREST status locks, and fair completion rate fix.

-- 1. Create private `deliverables` bucket for project server file uploads.
insert into storage.buckets (id, name, public)
values ('deliverables', 'deliverables', false)
on conflict (id) do update set public = false;

-- 2. Storage object RLS: restrict read & upload inside `deliverables` to members of the matching `<server_id>/...` folder.
drop policy if exists deliverables_select_server_members on storage.objects;
create policy deliverables_select_server_members on storage.objects
  for select to authenticated
  using (
    bucket_id = 'deliverables'
    and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.is_server_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists deliverables_insert_server_members on storage.objects;
create policy deliverables_insert_server_members on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'deliverables'
    and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.is_server_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists deliverables_delete_server_owner_or_uploader on storage.objects;
create policy deliverables_delete_server_owner_or_uploader on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'deliverables'
    and owner = (select auth.uid())
    and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.is_server_member(((storage.foldername(name))[1])::uuid)
  );

-- 3. Prevent direct PostgREST `status` manipulation bypassing FastAPI caps / email verification.
revoke insert, update on public.tickets from authenticated;
grant insert (owner_id, brief_id, title, raw_request, brief, readiness_score, skills, budget_min, budget_max, deadline)
  on public.tickets to authenticated;
grant update (title, raw_request, brief, readiness_score, skills, budget_min, budget_max, deadline)
  on public.tickets to authenticated;

revoke insert, update on public.proposals from authenticated;
grant insert (ticket_id, freelancer_id, price, timeline_days, note, assumptions)
  on public.proposals to authenticated;
grant update (price, timeline_days, note, assumptions)
  on public.proposals to authenticated;

-- 4. Exclude both owner-cancelled and admin-cancelled tickets from penalising freelancer accepted_count.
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
         and not (t.status = 'cancelled' and coalesce(t.cancelled_by, 'owner') in ('owner', 'admin'))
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
