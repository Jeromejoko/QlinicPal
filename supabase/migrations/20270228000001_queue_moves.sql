-- Queue moves (docs/feature-specs/03.08b-queue-moves.md): Move back and Move to… from the card's menu or by dragging,
-- a history of every move, a clear message when a doctor already has a patient, stale and end-of-day flags (never a
-- silent close), a Pay tag from the bill, one ticket format for every visit, and doctor names stored without "Dr".

-- ---------------------------------------------------------------------------
-- 1. Tickets: every visit has a service number. Older visits that only had a plain number get one, after any number
--    already used that day for the service at the site, in arrival order; the day's counter moves past them.
-- ---------------------------------------------------------------------------
with todo as (
  select v.id, private.service_prefix(v.organization_id, v.service) as prefix,
         coalesce((select max(x.service_number) from public.visits x
                   where x.facility_id = v.facility_id and x.ticket_date = v.ticket_date and x.service = v.service), 0)
           + row_number() over (partition by v.facility_id, v.ticket_date, v.service order by v.checked_in_at, v.id) as n
  from public.visits v
  where v.service_number is null)
update public.visits v set service_prefix = t.prefix, service_number = t.n
  from todo t where v.id = t.id;

insert into private.number_sequences (organization_id, facility_id, kind, period, next_value)
  select v.organization_id, v.facility_id, 'service_ticket', v.ticket_date::text || ':' || v.service,
         max(v.service_number) + 1
  from public.visits v
  group by v.organization_id, v.facility_id, v.ticket_date, v.service
on conflict (organization_id, facility_id, kind, period)
  do update set next_value = greatest(private.number_sequences.next_value, excluded.next_value);

alter table public.visits
  alter column service_prefix set not null,
  alter column service_number set not null;

-- ---------------------------------------------------------------------------
-- 2. Names are stored without a title; the screen adds "Dr" in one place.
-- ---------------------------------------------------------------------------
create function private.strip_title(p_name text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(btrim(regexp_replace(coalesce(p_name, ''), '^\s*((dr|docteur|doctor)(\.\s*|\s+))+', '', 'i')), ''),
                  btrim(coalesce(p_name, '')));
$$;

create function private.profiles_strip_title() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.full_name := private.strip_title(new.full_name);
  return new;
end $$;
create trigger profiles_strip_title before insert or update of full_name on public.profiles
  for each row execute function private.profiles_strip_title();

update public.profiles p set full_name = private.strip_title(p.full_name)
  where p.full_name is distinct from private.strip_title(p.full_name);

-- ---------------------------------------------------------------------------
-- 3. Settings: how long a patient may stay with the doctor before the card says so.
-- ---------------------------------------------------------------------------
alter table public.organizations
  add column queue_stale_hours integer not null default 2 check (queue_stale_hours between 1 and 24);

create function public.set_queue_stale_hours(
  p_organization_id uuid, p_row_version integer, p_hours integer, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'hours', p_hours);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_queue_stale_hours', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_hours is null or p_hours not between 1 and 24 then raise exception 'INVALID_REQUEST'; end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.queue_stale_hours <> p_hours then
    update public.organizations o set queue_stale_hours = p_hours, row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.queue_stale_hours', 'organization', p_organization_id,
      jsonb_build_object('hours', p_hours));
  end if;
  v_response := jsonb_build_object('queue_stale_hours', v_org.queue_stale_hours, 'row_version', v_org.row_version);
  perform private.idempotency_store('set_queue_stale_hours', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. The board column of a visit (one rule, used by the board and the history).
-- ---------------------------------------------------------------------------
create function private.board_column(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.left_queue_at is not null or p_visit.status = 'cancelled' then 'done'
              when p_visit.status = 'checked_in' and p_visit.waiting_for in ('triage', 'doctor') then 'waiting'
              when p_visit.status = 'in_care' and p_visit.waiting_for in ('triage', 'doctor') then 'with_doctor'
              else 'after' end;
$$;

-- ---------------------------------------------------------------------------
-- 5. History: every change of column, by any path, is a "moved" event: who, when, from, to, how.
-- ---------------------------------------------------------------------------
alter table public.queue_events drop constraint queue_events_event_check;
alter table public.queue_events add constraint queue_events_event_check
  check (event in ('checked_in', 'called', 'sent_to_doctor', 'returned_to_queue', 'closed', 'cancelled',
                   'assignment_changed', 'reopened', 'left_queue', 'sent_back', 'tag_cleared', 'next_stop', 'moved'));

create function private.visits_board_moves() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_from text := case when tg_op = 'INSERT' then 'booked' else private.board_column(old) end;
  v_to text := private.board_column(new);
  v_via text := coalesce(nullif(current_setting('app.move_via', true), ''), 'button');
begin
  if v_from is distinct from v_to then
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (new.organization_id, new.facility_id, new.id, 'moved', auth.uid(),
              jsonb_build_object('from', v_from, 'to', v_to,
                                 'via', case when v_via in ('menu', 'drag') then v_via
                                             when auth.uid() is null then 'system' else 'button' end));
  end if;
  return null;
end $$;
create trigger visits_board_moves after insert or update on public.visits
  for each row execute function private.visits_board_moves();

-- The moves of one visit, oldest first, with the person's name. No clinical content.
create function public.list_visit_moves(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_visit public.visits;
begin
  perform private.require_user();
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', e.occurred_at, 'from', e.details ->> 'from', 'to', e.details ->> 'to',
                       'via', e.details ->> 'via', 'by', pr.full_name) order by e.occurred_at, e.id)
    from public.queue_events e
    left join public.profiles pr on pr.id = e.actor_user_id
    where e.organization_id = p_organization_id and e.visit_id = p_visit_id and e.event = 'moved'), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- 6. One patient per doctor, with the doctor and the patient in the message (detail: {doctor, ticket, patient}).
--    The patient's name only when the busy visit is at the same site.
-- ---------------------------------------------------------------------------
create function private.require_doctor_free(p_membership_id uuid, p_visit_id uuid, p_facility_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_busy public.visits;
  v_detail jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('doctor-room:' || p_membership_id::text, 0));
  select * into v_busy from public.visits v
    where v.with_membership_id = p_membership_id and v.id <> p_visit_id and v.status = 'in_care' and v.waiting_for = 'doctor'
    limit 1;
  if found then
    select jsonb_build_object(
             'doctor', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                        where m.id = p_membership_id),
             'ticket', private.service_label(v_busy),
             'patient', case when v_busy.facility_id = p_facility_id then
                          (select btrim(p.family_name || ' ' || coalesce(p.given_names, '')) from public.patients p
                           where p.id = v_busy.patient_id) end)
      into v_detail;
    raise exception 'DOCTOR_BUSY' using detail = v_detail::text;
  end if;
end $$;

-- Replaced from 20270225000001: the busy check goes through require_doctor_free.
create or replace function private.visits_queue_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'in_care' and new.waiting_for = 'doctor' and new.with_membership_id is not null
     and (old.status is distinct from 'in_care' or old.waiting_for is distinct from 'doctor'
          or old.with_membership_id is distinct from new.with_membership_id) then
    perform private.require_doctor_free(new.with_membership_id, new.id, new.facility_id);
  end if;

  if old.left_queue_at is null and new.left_queue_at is not null and new.status = 'clinically_closed'
     and new.left_reason is null and new.outcome is distinct from 'left_open' and auth.uid() is not null then
    if private.visit_settled(new) then
      new.left_reason := 'finished';
    elsif old.status <> 'clinically_closed' or old.closed_at = now() or old.after_lab or old.after_pharmacy then
      new.left_queue_at := null;
      new.next_stop := coalesce(new.next_stop, 'cashier');
    else
      raise exception 'NOT_SETTLED';
    end if;
  end if;
  return new;
end $$;

-- Call in (replaced from 20270225000001): the same rules, the busy check with the detail.
create or replace function public.start_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text, p_doctor_membership_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'doctor', p_doctor_membership_id);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_doctor boolean;
  v_target uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_doctor := app.has_permission(p_organization_id, 'visit.close_clinical');
  if not (v_doctor or app.has_permission(p_organization_id, 'triage.record') or private.can_arrive(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'checked_in' or v_visit.waiting_for not in ('triage', 'doctor') then
    raise exception 'INVALID_TRANSITION';
  end if;
  v_target := case when p_doctor_membership_id is not null then p_doctor_membership_id
                   when v_doctor then v_me else v_visit.assigned_membership_id end;
  if v_target is null then raise exception 'DOCTOR_REQUIRED'; end if;
  if not private.is_site_clinician(p_organization_id, v_visit.facility_id, v_target) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  perform private.require_doctor_free(v_target, p_visit_id, v_visit.facility_id);

  update public.visits v set status = 'in_care', waiting_for = 'doctor', with_membership_id = v_target,
      called_at = now(), updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'called', v_user,
            jsonb_build_object('vitals', private.has_vitals(p_visit_id), 'unpaid', v_visit.pay_choice = 'unpaid',
                               'sent', v_target <> v_me));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.called', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'status', v_visit.status, 'sent', v_target <> v_me));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('start_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Move back / Move to… (the menu and a drop): Waiting ↔ With doctor, and After consultation back to the doctor or
--    the line. Moves that need answers (Send on, Finish, Patient left, Check in) keep their own commands.
-- ---------------------------------------------------------------------------
create function public.move_visit_to(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_to text, p_doctor_membership_id uuid, p_via text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'to', p_to, 'doctor', p_doctor_membership_id, 'via', p_via);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_doctor boolean;
  v_from text;
  v_target uuid;
  v_closer uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('move_visit_to', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_via is null or p_via not in ('menu', 'drag') then raise exception 'INVALID_REQUEST'; end if;
  if p_to = 'booked' then raise exception 'ALREADY_CHECKED_IN_VISIT'; end if;
  if p_to is null or p_to not in ('waiting', 'with_doctor') then raise exception 'INVALID_TRANSITION'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_from := private.board_column(v_visit);
  if v_from = 'done' then raise exception 'VISIT_DONE'; end if;
  if v_visit.service <> 'consultation' or (v_from = 'after' and v_visit.status <> 'clinically_closed') then
    raise exception 'NOT_A_CONSULTATION';
  end if;
  v_doctor := app.has_permission(p_organization_id, 'visit.close_clinical');

  if v_from = p_to then
    return private.visit_json(v_visit) || jsonb_build_object('column', v_from);
  end if;

  if v_from = 'after' then
    -- Taking a consultation up again: a clinician, or someone who manages the queue.
    if not (v_doctor or app.has_permission(p_organization_id, 'triage.record')
            or app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
      raise exception 'PERMISSION_DENIED';
    end if;
    if exists (select 1 from public.visits v where v.patient_id = v_visit.patient_id and v.id <> v_visit.id
                 and v.status in ('checked_in', 'in_care')) then
      raise exception 'ALREADY_CHECKED_IN';
    end if;
    select m.id into v_closer from public.memberships m
      where m.organization_id = p_organization_id and m.user_id = v_visit.closed_by and m.status = 'active';
  elsif not (v_doctor or app.has_permission(p_organization_id, 'triage.record') or private.can_arrive(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;

  if p_to = 'with_doctor' then
    v_target := coalesce(p_doctor_membership_id, v_closer, case when v_doctor then v_me end, v_visit.assigned_membership_id);
    if v_target is null then raise exception 'DOCTOR_REQUIRED'; end if;
    if not private.is_site_clinician(p_organization_id, v_visit.facility_id, v_target) then raise exception 'UNKNOWN_CLINICIAN'; end if;
    perform private.require_doctor_free(v_target, p_visit_id, v_visit.facility_id);
  end if;

  perform set_config('app.move_via', p_via, true);
  update public.visits v set
      status = case p_to when 'with_doctor' then 'in_care' else 'checked_in' end,
      waiting_for = case when v_from = 'after' or p_to = 'with_doctor' then 'doctor' else v.waiting_for end,
      with_membership_id = case p_to when 'with_doctor' then v_target end,
      assigned_membership_id = coalesce(v.assigned_membership_id, v.with_membership_id, v_closer),
      called_at = case p_to when 'with_doctor' then now() else v.called_at end,
      closed_at = null, closed_by = null, outcome = null,
      next_stop = case when v_from = 'after' then null else v.next_stop end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  perform set_config('app.move_via', '', true);

  if v_from = 'after' then
    -- Follow-ups asked for at that closure and not booked yet are withdrawn; the doctor asks again when ending.
    update public.follow_ups f set closed_at = now(), closed_by = v_user, close_reason = 'visit_reopened', updated_at = now(),
        row_version = f.row_version + 1
      where f.visit_id = p_visit_id and f.closed_at is null and private.follow_up_status(f) = 'to_book';
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id,
            case when v_from = 'after' then 'reopened' when p_to = 'with_doctor' then 'called' else 'returned_to_queue' end,
            v_user, jsonb_build_object('via', p_via));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.moved', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'from', v_from, 'to', p_to, 'via', p_via));

  v_response := private.visit_json(v_visit) || jsonb_build_object('column', p_to, 'flow', private.visit_flow(v_visit));
  perform private.idempotency_store('move_visit_to', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 8. The Pay tag from the visit's bills (not void): none, waiver_pending, waived, unpaid, partly_paid, invoiced, paid.
-- ---------------------------------------------------------------------------
create function private.visit_bill_tag(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  with b as (
    select i.billed_later_at is not null as later,
           case when i.status = 'draft' then i.total_minor
                when i.status in ('issued', 'partially_paid') then i.total_minor - i.paid_minor else 0 end as due,
           case when i.status = 'draft' then 0 else i.paid_minor end as paid,
           exists (select 1 from public.invoice_items it where it.invoice_id = i.id) as has_lines
    from public.invoices i
    where i.organization_id = p_visit.organization_id and i.visit_id = p_visit.id and i.status <> 'void'),
  s as (
    select coalesce(sum(b.due) filter (where not b.later), 0) as due_now,
           coalesce(sum(b.due) filter (where b.later), 0) as due_later,
           coalesce(sum(b.paid), 0) as paid,
           coalesce(bool_or(b.has_lines), false) as lines,
           exists (select 1 from public.prepayment_uses u where u.visit_id = p_visit.id) as prepaid,
           (select w.status from public.visit_waivers w where w.visit_id = p_visit.id
            order by w.requested_at desc limit 1) as waiver
    from b)
  select jsonb_build_object(
    'bill_tag', case
      when s.waiver = 'pending' then 'waiver_pending'
      when s.waiver = 'approved' and s.due_now = 0 then 'waived'
      when s.due_now > 0 and (s.paid > 0 or s.prepaid) then 'partly_paid'
      when s.due_now > 0 then 'unpaid'
      when s.due_later > 0 then 'invoiced'
      when not s.lines and not s.prepaid then 'none'
      else 'paid' end,
    'paid_minor', s.paid)
  from s;
$$;

-- ---------------------------------------------------------------------------
-- 9. The board (replaced from 20270225000001): open visits of earlier days stay (flagged "to close"); each card has
--    its Pay tag, "stale" (with the doctor too long) and "to_close"; in_room has the ticket and, at the site, the name.
-- ---------------------------------------------------------------------------
create or replace function private.board_visit_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
      'visit_id', p_visit.id, 'row_version', p_visit.row_version, 'ticket_number', p_visit.ticket_number,
      'pay_choice', p_visit.pay_choice, 'visit_type', p_visit.visit_type, 'priority', p_visit.priority,
      'status', p_visit.status, 'waiting_for', p_visit.waiting_for, 'ticket_date', p_visit.ticket_date,
      'checked_in_at', p_visit.checked_in_at, 'called_at', p_visit.called_at, 'closed_at', p_visit.closed_at,
      'left_queue_at', p_visit.left_queue_at, 'left_reason', p_visit.left_reason,
      'column', private.board_column(p_visit),
      'next_stop', case when p_visit.status in ('checked_in', 'in_care') and p_visit.waiting_for in ('lab', 'pharmacy', 'imaging')
                          then p_visit.waiting_for
                        when p_visit.next_stop is not null then p_visit.next_stop
                        when p_visit.after_lab then 'lab' when p_visit.after_pharmacy then 'pharmacy'
                        when p_visit.status = 'clinically_closed' then 'cashier' end,
      'after_lab', p_visit.after_lab, 'after_pharmacy', p_visit.after_pharmacy,
      'settled', private.visit_settled(p_visit),
      'waiver', (select w.status from public.visit_waivers w where w.visit_id = p_visit.id
                 order by w.requested_at desc limit 1),
      'stale', private.board_column(p_visit) = 'with_doctor' and p_visit.called_at is not null
               and p_visit.called_at < now() - make_interval(hours => o.queue_stale_hours),
      'to_close', private.board_column(p_visit) <> 'done'
                  and (p_visit.ticket_date < (now() at time zone f.timezone)::date or private.site_day_over(f)),
      'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
      'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
      'dob_is_estimated', p.dob_is_estimated,
      'assigned_membership_id', p_visit.assigned_membership_id, 'assigned_name', ap.full_name,
      'with_membership_id', p_visit.with_membership_id, 'with_name', wp.full_name,
      'department_id', p_visit.department_id,
      'department_name', (select d.name from public.departments d where d.id = p_visit.department_id),
      'appointment_id', p_visit.appointment_id)
    || (private.visit_flow(p_visit) - 'journey' - 'to_pay')
    || private.visit_bill_tag(p_visit)
  from public.patients p
  join public.organizations o on o.id = p_visit.organization_id
  join public.facilities f on f.organization_id = p_visit.organization_id and f.id = p_visit.facility_id
  left join public.memberships am on am.organization_id = p_visit.organization_id and am.id = p_visit.assigned_membership_id
  left join public.profiles ap on ap.id = am.user_id
  left join public.memberships wm on wm.organization_id = p_visit.organization_id and wm.id = p_visit.with_membership_id
  left join public.profiles wp on wp.id = wm.user_id
  where p.id = p_visit.patient_id;
$$;

create or replace function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_currency text;
  v_walk_in_fee bigint;
begin
  perform private.require_user();
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  v_walk_in_fee := private.visit_type_fee(p_organization_id, 'consultation');
  return jsonb_build_object(
    'today', v_today, 'timezone', v_tz, 'currency', v_currency,
    'closes_at', (select o ->> 'end' from public.facilities f, jsonb_array_elements(coalesce(f.opening_hours, '[]'::jsonb)) o
                  where f.id = p_facility_id and (o ->> 'day')::int = extract(isodow from v_today)::int limit 1),
    'stale_hours', (select o.queue_stale_hours from public.organizations o where o.id = p_organization_id),
    'walk_in_pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
    'billing_in_use', private.billing_in_use(p_organization_id),
    'services', (select coalesce(jsonb_agg(e || jsonb_build_object(
                   'price_minor', case e ->> 'service' when 'consultation' then v_walk_in_fee
                                    when 'imaging' then private.visit_type_fee(p_organization_id, 'imaging_only') end)), '[]'::jsonb)
                 from public.organizations o, jsonb_array_elements(o.queue_services) e
                 where o.id = p_organization_id and (e ->> 'enabled')::boolean),
    -- Doctors with a patient in the room (any site of the clinic): Call in is not offered for them.
    'in_room', coalesce((select jsonb_agg(jsonb_build_object('membership_id', v.with_membership_id, 'name', pr.full_name,
                   'ticket', private.service_label(v), 'visit_id', v.id,
                   'patient', case when v.facility_id = p_facility_id then
                                btrim(pa.family_name || ' ' || coalesce(pa.given_names, '')) end))
                 from public.visits v
                 join public.memberships m on m.organization_id = v.organization_id and m.id = v.with_membership_id
                 join public.profiles pr on pr.id = m.user_id
                 join public.patients pa on pa.id = v.patient_id
                 where v.organization_id = p_organization_id and v.status = 'in_care' and v.waiting_for = 'doctor'
                   and v.with_membership_id is not null), '[]'::jsonb),
    'booked', coalesce((
      select jsonb_agg(x.j order by x.at, x.id) from (
        select a.starts_at as at, a.id, jsonb_build_object(
                 'appointment_id', a.id, 'walk_in_id', null, 'row_version', a.row_version, 'starts_at', a.starts_at,
                 'appointment_type', a.appointment_type, 'membership_id', a.membership_id, 'doctor_name', pr.full_name,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
                 'pay_choice', a.pay_choice, 'payer_kind', a.payer_kind, 'payer_name', a.payer_name,
                 'payer_due_on', a.payer_due_on, 'prepaid_minor', private.appointment_prepaid(a.id),
                 'credit_minor', private.patient_credit(p_organization_id, p.id),
                 'fee_minor', coalesce(fee.minor, 0), 'pay_first', private.pay_first(p_organization_id, fee.minor),
                 'price_missing', private.billing_in_use(p_organization_id) and fee.minor is null,
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.appointments a
        join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
        left join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
        left join public.profiles pr on pr.id = m.user_id
        cross join lateral (select private.visit_type_fee(p_organization_id, a.appointment_type) as minor) fee
        where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
          and (a.starts_at at time zone v_tz)::date = v_today
        union all
        select c.created_at as at, c.id, jsonb_build_object(
                 'appointment_id', null, 'walk_in_id', c.id, 'row_version', c.row_version, 'starts_at', c.created_at,
                 'appointment_type', 'consultation', 'membership_id', null, 'doctor_name', null,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
                 'pay_choice', null, 'prepaid_minor', 0, 'credit_minor', private.patient_credit(p_organization_id, p.id),
                 'fee_minor', coalesce(v_walk_in_fee, 0), 'pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
                 'price_missing', private.billing_in_use(p_organization_id) and v_walk_in_fee is null,
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.walk_in_cards c
        join public.patients p on p.organization_id = c.organization_id and p.id = c.patient_id
        where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.card_date = v_today
          and c.visit_id is null and c.removed_at is null) x), '[]'::jsonb),
    -- Today's open visits, and open visits of earlier days (they stay until someone closes them).
    'visits', coalesce((
      select jsonb_agg(x.j order by x.urgent desc, x.ticket_date, x.checked_in_at, x.ticket) from (
        select v.priority = 'urgent' as urgent, v.ticket_date, v.checked_in_at, v.service_number as ticket,
               private.board_visit_json(v) as j
        from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date <= v_today
          and ((v.status in ('checked_in', 'in_care'))
               or (v.status = 'clinically_closed' and v.left_queue_at is null and v.outcome is distinct from 'left_open'))) x),
      '[]'::jsonb),
    'done', coalesce((
      select jsonb_agg(private.board_visit_json(v) order by coalesce(v.left_queue_at, v.cancelled_at) desc)
      from public.visits v
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
        and ((v.status = 'clinically_closed' and v.left_queue_at is not null)
             or (v.status = 'cancelled' and v.left_reason is not null))), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 10. End of day (replaced from 20270216000001): appointments that never arrived become "Did not come". Visits are
--     never closed or taken off the board by the job; the board flags them "to close".
-- ---------------------------------------------------------------------------
create or replace function public.close_stale_visits() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.appointments;
  v_missed integer := 0;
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
  return jsonb_build_object('closed', 0, 'left_queue', 0, 'no_show', v_missed,
    'to_close', (select count(*) from public.visits v
                 join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
                 where private.board_column(v) <> 'done' and v.outcome is distinct from 'left_open'
                   and (v.ticket_date < (now() at time zone f.timezone)::date
                        or (v.ticket_date = (now() at time zone f.timezone)::date and private.site_day_over(f)))));
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.strip_title(text), private.profiles_strip_title(), private.board_column(public.visits),
  private.visits_board_moves(), private.require_doctor_free(uuid, uuid, uuid), private.visit_bill_tag(public.visits)
  from public, anon, authenticated;
revoke execute on function public.set_queue_stale_hours(uuid, integer, integer, text), public.list_visit_moves(uuid, uuid),
  public.move_visit_to(uuid, uuid, integer, text, uuid, text, text) from public, anon;
grant execute on function public.set_queue_stale_hours(uuid, integer, integer, text), public.list_visit_moves(uuid, uuid),
  public.move_visit_to(uuid, uuid, integer, text, uuid, text, text) to authenticated;
revoke execute on function public.close_stale_visits() from public, anon, authenticated;
grant execute on function public.close_stale_visits() to service_role;
