-- UAT batch 1, part 2 (queue board): the overnight close of visits left open, the doctor's own visits to close, and
-- Today's "Waiting now" = the board's Checked in column.
-- Spec: docs/feature-specs/uat-batch1-queue-board.md (UAT-16 to UAT-21, UAT-23).
-- Needs human review: clinical and financial logic (visits closed by the nightly job, bills issued then). No permission
-- changes: doctors already hold queue.manage and visit.assign, so they close their own visits left open as before.
--
-- Decisions of 22 December 2026 (they replace 03.08b "the end-of-day job no longer closes visits" and 03.08c "nothing is
-- closed silently", TD-248):
-- - A visit of an earlier day still waiting (Checked in or the doctor's line) becomes "Left without being seen"
--   (cancelled, never Done); its bill stays open as it was.
-- - A visit of an earlier day After consultation is closed ("closed, bill due", not Done when unpaid): its bills are
--   issued and stay in Finance → Unpaid; its lab tests stay on the worklist.
-- - A visit still With doctor is never closed by the job: the doctor, or reception, closes it from "Visits to close".

-- ---------------------------------------------------------------------------
-- 1. Close one visit left open on an earlier day: the rules of close_earlier_visit (20270303000001), shared with the job.
--    p_user is null for the nightly job.
-- ---------------------------------------------------------------------------
create function private.close_visit_left_open(p_visit public.visits, p_user uuid, p_by text) returns public.visits
language plpgsql set search_path = '' as $$
declare
  v_visit public.visits := p_visit;
  v_column text := private.board_column(p_visit);
begin
  if v_column in ('checked_in', 'waiting') then
    update public.visits v set status = 'cancelled', cancelled_at = now(), cancel_reason = 'left_without_being_seen',
        left_reason = 'left_before_seen', left_queue_at = now(), next_stop = null, updated_at = now(),
        row_version = v.row_version + 1
      where v.id = p_visit.id returning * into v_visit;
  else
    perform private.issue_visit_bills(v_visit, p_user);
    update public.visits v set
        status = 'clinically_closed', with_membership_id = null,
        outcome = case when v.status = 'clinically_closed' then v.outcome else 'left_open' end,
        closed_at = coalesce(v.closed_at, now()), closed_by = coalesce(v.closed_by, p_user),
        left_reason = 'finished', left_queue_at = now(), next_stop = null, after_lab = false, after_pharmacy = false,
        updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit.id returning * into v_visit;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (v_visit.organization_id, v_visit.facility_id, v_visit.id, 'left_queue', p_user,
            jsonb_build_object('reason', v_visit.left_reason, 'earlier', true, 'by', p_by));
  perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'visit.close_earlier', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'from', v_column, 'day', v_visit.ticket_date, 'by', p_by));
  return v_visit;
end $$;

-- The caller's active membership in an organization, or null.
create function private.my_membership(p_organization_id uuid) returns uuid
language sql stable set search_path = '' as $$
  select m.id from public.memberships m
  where m.organization_id = p_organization_id and m.user_id = auth.uid() and m.status = 'active' limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 2. Close a visit left open (replaced from 20270303000001): same rules and permissions (queue.manage or visit.assign,
--    which doctors hold), now through the shared close above. Today's visits are still refused (NOT_EARLIER).
-- ---------------------------------------------------------------------------
create or replace function public.close_earlier_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('close_earlier_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.board_column(v_visit) = 'done' then raise exception 'VISIT_DONE'; end if;
  if v_visit.ticket_date >= (now() at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date then
    raise exception 'NOT_EARLIER';
  end if;
  v_visit := private.close_visit_left_open(v_visit, v_user, case
    when v_visit.with_membership_id is not null and v_visit.with_membership_id = private.my_membership(p_organization_id)
      then 'doctor' else 'desk' end);
  v_response := private.visit_json(v_visit) || jsonb_build_object('column', 'done', 'left_reason', v_visit.left_reason);
  perform private.idempotency_store('close_earlier_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 3. End of day (replaced from 20270228000001): no-shows as before, then visits of earlier days (UAT-17, UAT-19):
--    still waiting → Left without being seen; After consultation → closed, bills issued. With doctor is left alone.
--    A visit that cannot be closed (e.g. an adjustment waiting on its bill) is skipped and stays in "Visits to close".
-- ---------------------------------------------------------------------------
create or replace function public.close_stale_visits() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.appointments;
  v_v public.visits;
  v_missed integer := 0;
  v_left integer := 0;
  v_closed integer := 0;
  v_skipped integer := 0;
begin
  for v_a in
    select a.* from public.appointments a
    join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
    where a.status = 'booked'
      and ((a.starts_at at time zone f.timezone)::date < (now() at time zone f.timezone)::date
           or ((a.starts_at at time zone f.timezone)::date = (now() at time zone f.timezone)::date and private.site_day_over(f)))
    order by a.starts_at
    for update of a skip locked
  loop
    update public.appointments a set status = 'no_show', updated_at = now(), row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (v_a.organization_id, v_a.facility_id, v_a.id, 'no_show', null, jsonb_build_object('by', 'end_of_day'));
    perform private.write_audit(v_a.organization_id, v_a.facility_id, 'appointment.no_show', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('by', 'end_of_day')));
    v_missed := v_missed + 1;
  end loop;

  for v_v in
    select v.* from public.visits v
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where v.ticket_date < (now() at time zone f.timezone)::date
      and private.board_column(v) in ('checked_in', 'waiting', 'after')
      and v.outcome is distinct from 'left_open'
    order by v.ticket_date, v.checked_in_at
    for update of v skip locked
  loop
    begin
      perform private.close_visit_left_open(v_v, null, 'end_of_day');
      if private.board_column(v_v) = 'after' then v_closed := v_closed + 1; else v_left := v_left + 1; end if;
    exception when others then
      v_skipped := v_skipped + 1;
    end;
  end loop;

  return jsonb_build_object('closed', v_closed, 'left_queue', v_left, 'no_show', v_missed, 'skipped', v_skipped,
    'to_close', (select count(*) from public.visits v
                 join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
                 where private.board_column(v) <> 'done' and v.outcome is distinct from 'left_open'
                   and (v.ticket_date < (now() at time zone f.timezone)::date
                        or (v.ticket_date = (now() at time zone f.timezone)::date and private.site_day_over(f)))));
end $$;

-- ---------------------------------------------------------------------------
-- 4. The board (wraps the version of 20270303000001): each visit to close says whether it is the caller's own
--    consultation ("mine") and who it is with, so a doctor sees "Visits to close" for their own.
-- ---------------------------------------------------------------------------
alter function public.reception_board(uuid, uuid) rename to reception_board_base;
alter function public.reception_board_base(uuid, uuid) set schema private;
revoke execute on function private.reception_board_base(uuid, uuid) from public, anon, authenticated;

create function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.reception_board_base(p_organization_id, p_facility_id);
  v_me uuid := private.my_membership(p_organization_id);
begin
  return jsonb_set(v_board, '{earlier}', coalesce((
    select jsonb_agg(e || jsonb_build_object('mine', v.with_membership_id is not null and v.with_membership_id = v_me,
                                              'with_name', (select pr.full_name from public.memberships m
                                                            join public.profiles pr on pr.id = m.user_id
                                                            where m.id = v.with_membership_id))
                     order by x.ord)
    from jsonb_array_elements(v_board -> 'earlier') with ordinality x(e, ord)
    join public.visits v on v.id = (x.e ->> 'visit_id')::uuid), '[]'::jsonb));
end $$;
revoke execute on function public.reception_board(uuid, uuid) from public, anon;
grant execute on function public.reception_board(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Today (wraps the current version): "Waiting now" counts the board's Checked in column (arrived, not yet with the
--    doctor; lab and pharmacy walk-ins are not in it) (UAT-23); a doctor's own visits to close (UAT-18).
-- ---------------------------------------------------------------------------
alter function public.today_board(uuid, uuid) rename to today_board_money;
alter function public.today_board_money(uuid, uuid) set schema private;
revoke execute on function private.today_board_money(uuid, uuid) from public, anon, authenticated;

create function public.today_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.today_board_money(p_organization_id, p_facility_id);
  v_today date := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
  v_me uuid := private.my_membership(p_organization_id);
begin
  if v_board ? 'waiting' then
    v_board := jsonb_set(v_board, '{waiting}', (
      select jsonb_build_object('count', count(*),
               'longest_minutes', coalesce(floor(extract(epoch from now() - min(v.checked_in_at)) / 60), 0)::integer)
      from public.visits v
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
        and private.board_column(v) in ('checked_in', 'waiting')));
  end if;
  if v_me is not null and app.has_permission(p_organization_id, 'visit.close_clinical') then
    v_board := v_board || jsonb_build_object('my_to_close', (
      select count(*) from public.visits v
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date < v_today
        and v.with_membership_id = v_me and private.board_column(v) = 'with_doctor'));
  end if;
  return v_board;
end $$;
revoke execute on function public.today_board(uuid, uuid) from public, anon;
grant execute on function public.today_board(uuid, uuid) to authenticated;

revoke execute on function private.close_visit_left_open(public.visits, uuid, text), private.my_membership(uuid)
  from public, anon, authenticated;
