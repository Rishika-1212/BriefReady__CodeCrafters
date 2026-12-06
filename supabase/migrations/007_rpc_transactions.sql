-- =============================================================================
-- 007_rpc_transactions.sql
-- Atomic server-side state transitions & restricted RPCs.
-- =============================================================================

create or replace function public.accept_proposal(
  p_proposal_id uuid,
  p_actor       uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller    uuid := auth.uid();
  v_ticket_id uuid;
  v_ticket    public.tickets%rowtype;
  v_prop      public.proposals%rowtype;
  v_server_id uuid;
  v_general   uuid;
  v_req       uuid;
  v_deliv     uuid;
  v_deliv_rec jsonb;
  v_pos       int := 0;
begin
  if p_proposal_id is null or p_actor is null then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  if v_caller is not null and v_caller <> p_actor then
    raise exception 'not_ticket_owner' using errcode = 'P0001';
  end if;

  select ticket_id into v_ticket_id from public.proposals where id = p_proposal_id;
  if not found then
    raise exception 'proposal_not_found' using errcode = 'P0001';
  end if;

  select * into v_ticket from public.tickets where id = v_ticket_id for update;
  if v_ticket.owner_id <> p_actor then
    raise exception 'not_ticket_owner' using errcode = 'P0001';
  end if;
  if v_ticket.status <> 'open' then
    raise exception 'ticket_not_open' using errcode = 'P0001';
  end if;

  select * into v_prop from public.proposals where id = p_proposal_id for update;
  if v_prop.status <> 'pending' then
    raise exception 'proposal_not_pending' using errcode = 'P0001';
  end if;

  update public.proposals set status = 'accepted', decided_at = now() where id = v_prop.id;
  update public.proposals set status = 'rejected', decided_at = now()
   where ticket_id = v_ticket.id and id <> v_prop.id and status = 'pending';

  update public.tickets
     set status = 'assigned',
         assigned_freelancer_id = v_prop.freelancer_id,
         agreed_price = v_prop.price,
         assigned_at = now()
   where id = v_ticket.id;

  insert into public.servers (ticket_id, name, owner_id, freelancer_id, brief, brief_version, agreed_price, status)
  values (v_ticket.id, v_ticket.title, v_ticket.owner_id, v_prop.freelancer_id, v_ticket.brief, 1, v_prop.price, 'active')
  returning id into v_server_id;

  insert into public.brief_versions (server_id, version, brief, created_by)
  values (v_server_id, 1, v_ticket.brief, p_actor);

  insert into public.channels (server_id, name, kind, position)
  values (v_server_id, 'general', 'general', 0) returning id into v_general;
  insert into public.channels (server_id, name, kind, position)
  values (v_server_id, 'requirements', 'requirements', 1) returning id into v_req;
  insert into public.channels (server_id, name, kind, position)
  values (v_server_id, 'deliverables', 'deliverables', 2) returning id into v_deliv;

  insert into public.messages (channel_id, server_id, kind, content, metadata, pinned)
  values (
    v_req, v_server_id, 'brief', 'Verified project brief (v1)',
    jsonb_build_object('brief', v_ticket.brief, 'version', 1), true
  );
  insert into public.messages (channel_id, server_id, kind, content)
  values (v_general, v_server_id, 'system', 'Project started. Welcome!');

  insert into public.memberships (server_id, user_id, role) values
    (v_server_id, v_ticket.owner_id, 'owner'),
    (v_server_id, v_prop.freelancer_id, 'freelancer');

  -- Auto-seed deliverable milestones when the brief defines explicit deliverables.
  if jsonb_typeof(v_ticket.brief -> 'deliverables') = 'array' then
    for v_deliv_rec in select value from jsonb_array_elements(v_ticket.brief -> 'deliverables') loop
      v_pos := v_pos + 1;
      insert into public.milestones (server_id, brief_item_id, title, position, status, created_by)
      values (
        v_server_id,
        v_deliv_rec ->> 'id',
        left(coalesce(nullif(btrim(v_deliv_rec ->> 'title'), ''), 'Deliverable ' || v_pos), 200),
        v_pos,
        'pending',
        p_actor
      );
    end loop;
  end if;

  perform public.recompute_freelancer_stats(v_prop.freelancer_id);

  return jsonb_build_object(
    'server_id', v_server_id,
    'ticket_id', v_ticket.id,
    'proposal_id', v_prop.id,
    'channels', jsonb_build_array(
      jsonb_build_object('id', v_general, 'name', 'general',      'kind', 'general'),
      jsonb_build_object('id', v_req,     'name', 'requirements', 'kind', 'requirements'),
      jsonb_build_object('id', v_deliv,   'name', 'deliverables', 'kind', 'deliverables')
    )
  );
end;
$$;

-- Server-side only (backend connects as service_role/postgres)
revoke all on function public.accept_proposal(uuid, uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- touch_last_active(): updates only the caller's own last_active_at to now()
-- -----------------------------------------------------------------------------
create or replace function public.touch_last_active()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.freelancer_profiles
     set last_active_at = now()
   where user_id = (select auth.uid());
$$;

revoke all on function public.touch_last_active() from public, anon, authenticated;
grant execute on function public.touch_last_active() to authenticated, service_role;
