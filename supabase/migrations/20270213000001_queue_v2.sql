-- QlinicPal: queue v2 (docs/feature-specs/queue-v2.md)
--   1. One visit status for Today and the queue: private.visit_journey (expected, waiting_nurse, waiting_doctor,
--      being_seen, after_doctor, done). Payment is reported apart, never as a status.
--   2. "After the doctor": a closed visit stays in the queue while a lab request is open, medicine is still to give out
--      or a bill is due, until it leaves the queue (visits.left_queue_at).
--   3. A job closes the visits left open from an earlier site day, every night in each site's time zone. Bills stay open.
-- No applied migration is edited.

-- ---------------------------------------------------------------------------
-- 1. Leaving the queue
-- ---------------------------------------------------------------------------
alter table public.visits add column left_queue_at timestamptz;

alter table public.queue_events drop constraint queue_events_event_check;
alter table public.queue_events add constraint queue_events_event_check check (event in ('checked_in', 'called',
  'sent_to_doctor', 'returned_to_queue', 'closed', 'cancelled', 'assignment_changed', 'reopened', 'left_queue'));

-- A visit closed as "left open" leaves the queue at once; a reopened visit comes back.
create function private.visits_left_queue() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status <> 'clinically_closed' then
    new.left_queue_at := null;
  elsif new.outcome = 'left_open' and new.left_queue_at is null then
    new.left_queue_at := now();
  end if;
  return new;
end $$;
create trigger visits_left_queue before insert or update of status, outcome on public.visits
  for each row execute function private.visits_left_queue();

-- Data: visits closed on an earlier site day have left the queue (when they were closed). Not a change of the visit
-- itself, so its row version stays.
update public.visits v set left_queue_at = coalesce(v.closed_at, now())
  from public.facilities f
  where f.organization_id = v.organization_id and f.id = v.facility_id
    and v.status = 'clinically_closed' and v.left_queue_at is null
    and v.ticket_date < (now() at time zone f.timezone)::date;

create index visits_after_doctor on public.visits (organization_id, facility_id)
  where status = 'clinically_closed' and left_queue_at is null;

-- ---------------------------------------------------------------------------
-- 2. One status for a visit
-- ---------------------------------------------------------------------------
-- What still waits after the doctor: the first open lab request, the first prescription with medicine to give out, and
-- whether money is due on the visit's bills; plus whether the visit is paid (null while the clinic doesn't bill).
create function private.visit_flow(p_visit public.visits) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_lab uuid;
  v_rx uuid;
  v_due boolean;
  v_paid text;
  v_journey text;
begin
  select o.id into v_lab from public.lab_orders o
    where o.visit_id = p_visit.id
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id
                    and it.status in ('requested', 'collected', 'resulted'))
    order by o.created_at limit 1;
  select n.id into v_rx from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    where n.visit_id = p_visit.id and n.kind = 'consultation' and n.current_version > 0
      and jsonb_array_length(coalesce(cv.content -> 'prescriptions', '[]'::jsonb)) > 0
      and private.rx_dispensing_json(n.id) ->> 'state' <> 'done'
    order by cv.signed_at limit 1;
  v_due := exists (select 1 from public.invoices i where i.visit_id = p_visit.id and i.total_minor > i.paid_minor);
  if private.billing_in_use(p_visit.organization_id) then
    v_paid := case when private.visit_billing_state(p_visit.id) = 'paid' then 'paid' else 'unpaid' end;
  end if;
  v_journey := case
    when p_visit.status = 'cancelled' then 'cancelled'
    when p_visit.waiting_for = 'lab' and p_visit.status in ('checked_in', 'in_care') then 'after_doctor'
    when p_visit.status = 'checked_in' then case when p_visit.waiting_for = 'doctor' then 'waiting_doctor' else 'waiting_nurse' end
    when p_visit.status = 'in_care' then 'being_seen'
    when p_visit.left_queue_at is null and (v_lab is not null or v_rx is not null or v_due) then 'after_doctor'
    else 'done' end;
  return jsonb_build_object('journey', v_journey, 'lab_order_id', v_lab, 'rx_note_id', v_rx, 'to_pay', v_due,
    'payment_state', v_paid);
end $$;

create function private.visit_journey(p_visit public.visits) returns text
language sql stable set search_path = '' as $$
  select private.visit_flow(p_visit) ->> 'journey';
$$;

-- ---------------------------------------------------------------------------
-- 3. The queue: today's and earlier visits still waiting, in care or after the doctor
-- ---------------------------------------------------------------------------
drop function public.list_queue(uuid, uuid);
create function public.list_queue(p_organization_id uuid, p_facility_id uuid)
returns table (visit_id uuid, ticket_number integer, visit_type text, priority text, status text, waiting_for text,
               checked_in_at timestamptz, called_at timestamptz, row_version integer,
               patient_id uuid, patient_number text, family_name text, given_names text, sex text,
               date_of_birth date, dob_is_estimated boolean,
               department_id uuid, department_name text, assigned_membership_id uuid, assigned_name text,
               with_membership_id uuid, with_name text, payment_state text, payment_required boolean,
               journey text, ticket_date date, earlier boolean, closed_at timestamptz,
               lab_order_id uuid, rx_note_id uuid, to_pay boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_today date;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_today := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
  return query
    -- Candidates first, with cheap checks, so the full status (visit_flow) is worked out only for them: a visit still
    -- open, or ended but not yet off the queue with something left after the doctor (an open lab test, a signed
    -- consultation note that may hold medicines to give, a bill with money due). visit_flow then decides.
    with candidates as materialized (
      select v.id from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id
          and v.status in ('checked_in', 'in_care')
      union all
      select v.id from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id
          and v.status = 'clinically_closed' and v.left_queue_at is null
          and (exists (select 1 from public.lab_orders o join public.lab_order_items it on it.order_id = o.id
                        where o.visit_id = v.id and it.status in ('requested', 'collected', 'resulted'))
               or exists (select 1 from public.clinical_notes n
                        where n.visit_id = v.id and n.kind = 'consultation' and n.current_version > 0)
               or exists (select 1 from public.invoices i
                        where i.organization_id = v.organization_id and i.visit_id = v.id and i.total_minor > i.paid_minor))
    ),
    -- Kept apart so the planner cannot move visit_flow onto a scan of every visit.
    flows as materialized (
      select cand.id, private.visit_flow(v) as flow
      from candidates cand join public.visits v on v.id = cand.id
    )
    select v.id, v.ticket_number, v.visit_type, v.priority, v.status, v.waiting_for, v.checked_in_at, v.called_at,
           v.row_version, p.id, p.patient_number, p.family_name, p.given_names, p.sex, p.date_of_birth, p.dob_is_estimated,
           d.id, d.name, a.id, ap.full_name, w.id, wp.full_name,
           x.flow ->> 'payment_state', private.payment_required(v),
           x.flow ->> 'journey', v.ticket_date, v.ticket_date < v_today, v.closed_at,
           (x.flow ->> 'lab_order_id')::uuid, (x.flow ->> 'rx_note_id')::uuid, (x.flow ->> 'to_pay')::boolean
    from flows x
    join public.visits v on v.id = x.id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    left join public.departments d on d.organization_id = v.organization_id and d.id = v.department_id
    left join public.memberships a on a.organization_id = v.organization_id and a.id = v.assigned_membership_id
    left join public.profiles ap on ap.id = a.user_id
    left join public.memberships w on w.organization_id = v.organization_id and w.id = v.with_membership_id
    left join public.profiles wp on wp.id = w.user_id
    where x.flow ->> 'journey' in ('waiting_nurse', 'waiting_doctor', 'being_seen', 'after_doctor')
    order by (v.priority = 'urgent') desc, v.checked_in_at, v.ticket_number;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Today: the same status on every visit row (and "expected" on appointments)
-- ---------------------------------------------------------------------------
alter function public.today_board(uuid, uuid) rename to today_board_base;
alter function public.today_board_base(uuid, uuid) set schema private;
revoke execute on function private.today_board_base(uuid, uuid) from public, anon, authenticated;

create function public.today_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.today_board_base(p_organization_id, p_facility_id);
begin
  if v_board ? 'list' then
    v_board := jsonb_set(v_board, '{list}', coalesce((
      select jsonb_agg(case when e ->> 'kind' = 'visit'
                            then e || (select private.visit_flow(v) from public.visits v where v.id = (e ->> 'visit_id')::uuid)
                            else e || jsonb_build_object('journey', 'expected', 'rx_note_id', null, 'payment_state', null) end
                       order by x.ord)
      from jsonb_array_elements(v_board -> 'list') with ordinality x(e, ord)), '[]'::jsonb));
  end if;
  return v_board;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Leave the queue: the patient left, or the bill stays unpaid. The bill is not touched.
-- ---------------------------------------------------------------------------
create function public.leave_queue(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'reason', p_reason);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('leave_queue', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_reason is null or p_reason not in ('left', 'unpaid') then raise exception 'INVALID_REQUEST'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null then raise exception 'INVALID_TRANSITION'; end if;

  update public.visits v set left_queue_at = now(), updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'left_queue', v_user, jsonb_build_object('reason', p_reason));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.left_queue', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'reason', p_reason));

  v_response := private.visit_json(v_visit) || jsonb_build_object('left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('leave_queue', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 6. The nightly job: close what an earlier site day left open. Run every hour by .github/workflows/close-old-visits.yml,
--    so each site is closed soon after its midnight. Idempotent. Bills, lab requests and prescriptions are not touched.
-- ---------------------------------------------------------------------------
create function public.close_stale_visits() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
  v_closed integer := 0;
  v_left integer := 0;
begin
  for v_visit in
    select v.* from public.visits v
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where v.status in ('checked_in', 'in_care') and v.ticket_date < (now() at time zone f.timezone)::date
    order by v.checked_in_at
    for update of v skip locked
  loop
    update public.visits v set status = 'clinically_closed', with_membership_id = null, closed_at = now(), closed_by = null,
        outcome = 'left_open', updated_at = now(), row_version = v.row_version + 1
      where v.id = v_visit.id returning * into v_visit;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (v_visit.organization_id, v_visit.facility_id, v_visit.id, 'closed', null,
              jsonb_build_object('outcome', 'left_open', 'by', 'nightly'));
    perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'visit.closed', 'visit', v_visit.id,
      jsonb_build_object('ticket', v_visit.ticket_number, 'outcome', 'left_open', 'by', 'nightly'));
    v_closed := v_closed + 1;
  end loop;

  with gone as (
    update public.visits v set left_queue_at = now(), updated_at = now(), row_version = v.row_version + 1
      from public.facilities f
      where f.organization_id = v.organization_id and f.id = v.facility_id
        and v.status = 'clinically_closed' and v.left_queue_at is null
        and v.ticket_date < (now() at time zone f.timezone)::date
      returning v.id)
  select count(*) into v_left from gone;

  return jsonb_build_object('closed', v_closed, 'left_queue', v_left);
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.visits_left_queue(), private.visit_flow(public.visits), private.visit_journey(public.visits)
  from public;
revoke execute on function public.list_queue(uuid, uuid), public.today_board(uuid, uuid),
  public.leave_queue(uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.list_queue(uuid, uuid), public.today_board(uuid, uuid),
  public.leave_queue(uuid, uuid, integer, text, text) to authenticated;
revoke execute on function public.close_stale_visits() from public, anon, authenticated;
grant execute on function public.close_stale_visits() to service_role;
