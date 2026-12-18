-- Finish visit (docs/feature-specs/finish-visit.md), part C of the patient-flow request of 18 Dec 2026.
--   1. After the doctor, the Lab and Pharmacy tags get a number of the day (L-004, P-002), from the same counters as
--      the walk-ins of queue-services.md.
--   2. finish_visit: end_visit + those numbers + a follow-up booked at a real time with a doctor (an appointment), or a
--      date only (a follow-up to book, as before).
--   3. "Lab & meds": a tag is complete when the lab has finished the visit's tests, or the pharmacy has given out the
--      signed prescription; the card leaves the board only when every tag is complete (complete_after_visit), or when
--      the patient left (leave_queue, unchanged).
-- No clinical content in audit details or queue events.

-- ---------------------------------------------------------------------------
-- 1. The numbers after the doctor
-- ---------------------------------------------------------------------------
alter table public.visits
  add column after_lab_label text check (char_length(after_lab_label) <= 8),
  add column after_pharmacy_label text check (char_length(after_pharmacy_label) <= 8);

-- "L-004": the service's letter and its next number of the visit's day at the visit's site.
create function private.after_label(p_visit public.visits, p_service text) returns text
language sql set search_path = '' as $$
  select private.service_prefix(p_visit.organization_id, p_service) || '-'
         || lpad(private.next_number(p_visit.organization_id, p_visit.facility_id, 'service_ticket',
                                     p_visit.ticket_date::text || ':' || p_service)::text, 3, '0');
$$;

-- The visit has tests asked (not all cancelled) / a signed prescription with medicine.
create function private.has_lab_order(p_visit_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.lab_orders o join public.lab_order_items it on it.order_id = o.id
                 where o.visit_id = p_visit_id and it.status <> 'cancelled');
$$;
create function private.has_prescription(p_visit_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.clinical_notes n
                 join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
                 where n.visit_id = p_visit_id and n.kind = 'consultation' and n.current_version > 0
                   and jsonb_array_length(coalesce(cv.content -> 'prescriptions', '[]'::jsonb)) > 0);
$$;

-- ---------------------------------------------------------------------------
-- 2. One status for a visit (replaced from 20270222000001): + the after-visit numbers, lab_done and meds_done.
--    The board, Today and the queue list receive them.
-- ---------------------------------------------------------------------------
create or replace function private.visit_flow(p_visit public.visits) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_lab uuid;
  v_rx uuid;
  v_due boolean;
  v_today date;
  v_pay jsonb;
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
  v_due := exists (select 1 from public.invoices i where i.visit_id = p_visit.id and i.total_minor > i.paid_minor
                     and i.status <> 'void');
  v_pay := private.visit_payment(p_visit);
  if p_visit.status = 'clinically_closed' and p_visit.left_queue_at is null then
    v_today := (now() at time zone private.site_timezone(p_visit.organization_id, p_visit.facility_id))::date;
  end if;
  v_journey := case
    when p_visit.status = 'cancelled' then 'cancelled'
    when p_visit.waiting_for in ('lab', 'pharmacy', 'imaging') and p_visit.status in ('checked_in', 'in_care') then 'after_doctor'
    when p_visit.status = 'checked_in' then case when p_visit.waiting_for = 'doctor' then 'waiting_doctor' else 'waiting_nurse' end
    when p_visit.status = 'in_care' then 'being_seen'
    when p_visit.left_queue_at is null
         and (p_visit.ticket_date >= v_today or v_lab is not null or v_rx is not null or v_due) then 'after_doctor'
    else 'done' end;
  return jsonb_build_object('journey', v_journey, 'lab_order_id', v_lab, 'rx_note_id', v_rx, 'to_pay', v_due,
    'pay_tag', v_pay ->> 'pay_tag', 'due_minor', (v_pay ->> 'due_minor')::bigint,
    'invoiced_minor', (v_pay ->> 'invoiced_minor')::bigint, 'payer_kind', v_pay ->> 'payer_kind',
    'currency', v_pay ->> 'currency',
    'fee_missing', (v_pay ->> 'fee_missing')::boolean and p_visit.visit_type not in ('pharmacy_only', 'imaging_only'),
    'has_vitals', private.has_vitals(p_visit.id), 'payment_required', private.payment_required(p_visit),
    'service', p_visit.service, 'service_label', private.service_label(p_visit),
    'vitals_at', (select max(s.recorded_at) from public.vital_signs s where s.visit_id = p_visit.id and s.struck_at is null),
    'after_lab_label', p_visit.after_lab_label, 'after_pharmacy_label', p_visit.after_pharmacy_label,
    'doctor_membership_id', coalesce(p_visit.with_membership_id, p_visit.assigned_membership_id),
    'lab_done', v_lab is null and private.has_lab_order(p_visit.id),
    'meds_done', v_rx is null and private.has_prescription(p_visit.id));
end $$;

-- ---------------------------------------------------------------------------
-- 3. Finish visit. The doctor (visit.close_clinical) or, for a procedure or lab visit, the nurse (as close_visit).
--    p_follow_up_at: a time with p_follow_up_membership_id (or the doctor of the visit) → a booked appointment of type
--    follow_up, linked to the follow-up. Only p_follow_up_on: a follow-up to book, as before. Booking here does not need
--    appointment.manage: the doctor books the follow-up of the visit they end (the same checks as book_appointment).
-- ---------------------------------------------------------------------------
create function public.finish_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_outcome text, p_lab boolean, p_pharmacy boolean,
  p_follow_up_on date, p_follow_up_at timestamptz, p_follow_up_membership_id uuid, p_follow_up_note text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'outcome', p_outcome, 'lab', coalesce(p_lab, false), 'pharmacy', coalesce(p_pharmacy, false),
                       'follow_up_on', p_follow_up_on, 'follow_up_at', p_follow_up_at,
                       'follow_up_member', p_follow_up_membership_id, 'follow_up_note', p_follow_up_note);
  v_existing jsonb;
  v_visit public.visits;
  v_on date := p_follow_up_on;
  v_ended jsonb;
  v_follow_up public.follow_ups;
  v_member uuid;
  v_ends timestamptz;
  v_a public.appointments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('finish_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  -- Who may end a visit at all (end_visit then checks the doctor or, for procedure and lab-only visits, the nurse).
  if not (app.has_permission(p_organization_id, 'visit.close_clinical') or app.has_permission(p_organization_id, 'triage.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_follow_up_at is not null then
    v_on := (p_follow_up_at at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date;
    if p_follow_up_on is not null and p_follow_up_on <> v_on then raise exception 'INVALID_FOLLOW_UP_DATE'; end if;
  end if;

  -- Ends the visit (permission, outcome, follow-up date and the Lab / Pharmacy tags are checked there).
  v_ended := public.end_visit(p_organization_id, p_visit_id, p_row_version, p_outcome, p_lab, p_pharmacy, v_on,
                              p_follow_up_note, p_idempotency_key || ':end');

  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  update public.visits v set
      after_lab_label = case when v.after_lab then private.after_label(v, 'lab') end,
      after_pharmacy_label = case when v.after_pharmacy then private.after_label(v, 'pharmacy') end,
      updated_at = now()
    where v.id = p_visit_id returning * into v_visit;

  if p_follow_up_at is not null then
    select * into v_follow_up from public.follow_ups f where f.id = (v_ended -> 'follow_up' ->> 'id')::uuid for update;
    v_member := coalesce(p_follow_up_membership_id, v_follow_up.membership_id);
    if v_member is null or not private.is_site_clinician(p_organization_id, v_visit.facility_id, v_member) then
      raise exception 'UNKNOWN_CLINICIAN';
    end if;
    v_ends := private.check_booking(p_organization_id, v_visit.facility_id, v_member, v_visit.patient_id, p_follow_up_at, null);
    insert into public.appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at,
        appointment_type, note, booked_by)
      values (p_organization_id, v_visit.facility_id, v_visit.patient_id, v_member, p_follow_up_at, v_ends, 'follow_up',
              v_follow_up.note, v_user)
      returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (p_organization_id, v_a.facility_id, v_a.id, 'booked', v_user,
              jsonb_build_object('starts_at', v_a.starts_at, 'membership_id', v_a.membership_id, 'from_visit', v_visit.id));
    perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.book', 'appointment', v_a.id,
      private.appointment_audit(v_a));
    update public.follow_ups f set appointment_id = v_a.id, membership_id = v_member, updated_at = now(),
        row_version = f.row_version + 1
      where f.id = v_follow_up.id returning * into v_follow_up;
  end if;

  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.finish', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'lab', v_visit.after_lab_label,
                       'pharmacy', v_visit.after_pharmacy_label, 'follow_up_booked', v_a.id is not null));
  v_response := private.visit_json(v_visit) || jsonb_build_object('outcome', v_visit.outcome,
    'after_lab', v_visit.after_lab, 'after_pharmacy', v_visit.after_pharmacy,
    'after_lab_label', v_visit.after_lab_label, 'after_pharmacy_label', v_visit.after_pharmacy_label,
    'left_queue_at', v_visit.left_queue_at,
    'follow_up', case when v_follow_up.id is null then v_ended -> 'follow_up' else private.follow_up_json(v_follow_up) end,
    'appointment', case when v_a.id is null then null else private.appointment_json(v_a) end);
  perform private.idempotency_store('finish_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. "Lab & meds" Done: whoever works the board, once every tag is complete (NOT_COMPLETE otherwise). The lab and
--    the pharmacy may no longer clear a tag before their work is complete (clear_visit_tag replaced).
-- ---------------------------------------------------------------------------
create function private.after_incomplete(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select (p_visit.after_lab and not coalesce((private.visit_flow(p_visit) ->> 'lab_done')::boolean, false))
      or (p_visit.after_pharmacy and not coalesce((private.visit_flow(p_visit) ->> 'meds_done')::boolean, false));
$$;

create function public.complete_after_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('complete_after_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null
     or not (v_visit.after_lab or v_visit.after_pharmacy) then
    raise exception 'INVALID_TRANSITION';
  end if;
  if private.after_incomplete(v_visit) then raise exception 'NOT_COMPLETE'; end if;

  update public.visits v set after_lab = false, after_pharmacy = false, left_queue_at = now(), updated_at = now(),
      row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'tag_cleared', v_user, jsonb_build_object('tag', 'all'));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.after_done', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number));
  v_response := private.visit_json(v_visit) || jsonb_build_object('after_lab', false, 'after_pharmacy', false,
    'left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('complete_after_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The lab or the pharmacy clears its own tag (replaced from 20270216000001): only once its work is complete.
create or replace function public.clear_visit_tag(p_organization_id uuid, p_visit_id uuid, p_tag text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'tag', p_tag);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('clear_visit_tag', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_tag = 'lab' then
    perform private.require_permission(p_organization_id, 'lab.worklist.read');
  elsif p_tag = 'pharmacy' then
    perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  else
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null
     or not (case when p_tag = 'lab' then v_visit.after_lab else v_visit.after_pharmacy end) then
    raise exception 'INVALID_TRANSITION';
  end if;
  if (p_tag = 'lab' and not coalesce((private.visit_flow(v_visit) ->> 'lab_done')::boolean, false))
     or (p_tag = 'pharmacy' and not coalesce((private.visit_flow(v_visit) ->> 'meds_done')::boolean, false)) then
    raise exception 'NOT_COMPLETE';
  end if;

  update public.visits v set
      after_lab = case when p_tag = 'lab' then false else v.after_lab end,
      after_pharmacy = case when p_tag = 'pharmacy' then false else v.after_pharmacy end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  if not v_visit.after_lab and not v_visit.after_pharmacy then
    update public.visits v set left_queue_at = now() where v.id = p_visit_id returning * into v_visit;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'tag_cleared', v_user, jsonb_build_object('tag', p_tag));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.tag_cleared', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'tag', p_tag, 'left_board', v_visit.left_queue_at is not null));

  v_response := private.visit_json(v_visit) || jsonb_build_object('after_lab', v_visit.after_lab,
    'after_pharmacy', v_visit.after_pharmacy, 'left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('clear_visit_tag', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 5. The lab's worklist (replaced from 20270222000001): orders carry the L-number too.
-- ---------------------------------------------------------------------------
create or replace function public.list_lab_worklist(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_orders jsonb;
  v_waiting jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select f.timezone into v_tz from public.facilities f where f.id = p_facility_id;
  select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select o.urgent, o.created_at, private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id)
             || jsonb_build_object('service_label', (select coalesce(v.after_lab_label,
                                                        case when v.service = 'lab' then private.service_label(v) end)
                                                     from public.visits v where v.id = o.visit_id)) as j
    from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and (exists (select 1 from public.lab_order_items it where it.order_id = o.id
                   and it.status in ('requested', 'collected', 'resulted'))
           or (private.lab_order_stage(o.id) = 'done'
               and (o.delivered_at is null or (o.delivered_at at time zone v_tz)::date = (now() at time zone v_tz)::date)))
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('visit_id', v.id, 'ticket_number', v.ticket_number, 'checked_in_at', v.checked_in_at,
           'priority', v.priority, 'service_label', private.service_label(v)) || private.lab_patient_json(v.patient_id) order by v.checked_in_at), '[]'::jsonb) into v_waiting
  from public.visits v
  where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.visit_type = 'lab_only'
    and v.status in ('checked_in', 'in_care')
    and not exists (select 1 from public.lab_orders o where o.visit_id = v.id);
  perform private.write_audit(p_organization_id, p_facility_id, 'lab.worklist_open', 'facility', p_facility_id,
    jsonb_build_object('orders', jsonb_array_length(v_orders), 'waiting', jsonb_array_length(v_waiting)));
  return jsonb_build_object('orders', v_orders, 'waiting', v_waiting,
    'counts', jsonb_build_object(
      'to_sample', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'to_sample'),
      'in_progress', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'in_progress'),
      'to_validate', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'to_validate'),
      'done', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'done')));
end $$;

-- ---------------------------------------------------------------------------
-- 6. The pharmacy's queue (replaced from 20270119000001): each prescription carries the P-number.
-- ---------------------------------------------------------------------------
create or replace function public.list_pharmacy_queue(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  if not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((
    select jsonb_agg(x.j || jsonb_build_object('service_label', x.label) order by (x.j ->> 'signed_at')::timestamptz)
    from (select private.rx_dispensing_json(n.id) as j, vi.after_pharmacy_label as label
          from public.clinical_notes n
          join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
          left join public.visits vi on vi.id = n.visit_id
          where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.kind = 'consultation'
            and n.current_version > 0 and v.signed_at > now() - interval '30 days'
            and jsonb_array_length(coalesce(v.content -> 'prescriptions', '[]'::jsonb)) > 0) x
    where x.j ->> 'state' <> 'done'), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- 7. Free times (replaced from 20261220000001): the doctor reads them too, to book the follow-up at Finish visit.
-- ---------------------------------------------------------------------------
create or replace function public.list_free_slots(p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_date date)
returns setof timestamptz
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'appointment.manage')
          or app.has_permission(p_organization_id, 'visit.close_clinical')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not private.is_site_clinician(p_organization_id, p_facility_id, p_membership_id) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  return query select * from private.free_slots(p_organization_id, p_facility_id, p_membership_id, p_date);
end $$;

revoke execute on function private.after_label(public.visits, text), private.has_lab_order(uuid),
  private.has_prescription(uuid), private.after_incomplete(public.visits) from public, anon, authenticated;
revoke execute on function public.finish_visit(uuid, uuid, integer, text, boolean, boolean, date, timestamptz, uuid, text, text),
  public.complete_after_visit(uuid, uuid, integer, text) from public, anon;
grant execute on function public.finish_visit(uuid, uuid, integer, text, boolean, boolean, date, timestamptz, uuid, text, text),
  public.complete_after_visit(uuid, uuid, integer, text) to authenticated;
