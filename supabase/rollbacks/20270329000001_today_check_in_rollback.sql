-- Goes back from 20270329000001_today_check_in.sql (ADR 0019) to To pay on Today (20270319000001).
-- NOT a migration: run by hand, in one transaction, only to undo that release. Tested by tests/db/gate-upgrade.test.ts.
-- What was recorded meanwhile stays: payments, decisions, the check-in log (visit_check_ins) and the event of an undone check-in.
-- A patient in Waiting whose payment was never decided is at To pay again; the others stay where they are.
begin;

insert into public.stage_moves (organization_id, facility_id, visit_id, board, from_stage, to_stage, reason, via)
  select v.organization_id, v.facility_id, v.id, private.visit_board(v), 'waiting', 'payment', 'rolled back', 'migration'
  from public.visits v where v.status = 'checked_in' and v.left_queue_at is null and v.service = 'consultation'
    and v.gate_outcome is null;

create or replace function private.visit_stage(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.status in ('cancelled', 'clinically_closed') or p_visit.left_queue_at is not null then 'done'
              when p_visit.status = 'in_care' then 'with_doctor'
              when p_visit.service = 'consultation' and p_visit.gate_outcome is null then 'payment'
              else 'waiting' end;
$$;

create or replace function private.visits_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.gate_outcome is distinct from old.gate_outcome
     and coalesce(current_setting('app.gate_write', true), '') <> 'on' then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if tg_op = 'INSERT' and new.gate_outcome is not null and coalesce(current_setting('app.gate_write', true), '') <> 'on' then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  -- The doctor takes a consultation (in_care) only once its gate is decided. Its stage stays Payment until then,
  -- whatever line (waiting_for) a command puts it in.
  if new.service = 'consultation' and new.gate_outcome is null and new.status = 'in_care'
     and (tg_op = 'INSERT' or old.status is distinct from 'in_care') then
    raise exception 'PAYMENT_REQUIRED';
  end if;
  return new;
end $$;

create or replace function private.payment_required(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select p_visit.priority <> 'urgent'
     and private.billing_in_use(p_visit.organization_id)
     and coalesce(private.visit_payment(p_visit) ->> 'pay_tag' = 'to_pay', false);
$$;

create or replace function private.board_visit_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
      'visit_id', p_visit.id, 'row_version', p_visit.row_version, 'ticket_number', p_visit.ticket_number,
      'pay_choice', p_visit.pay_choice, 'visit_type', p_visit.visit_type, 'priority', p_visit.priority,
      'status', p_visit.status, 'waiting_for', p_visit.waiting_for, 'ticket_date', p_visit.ticket_date,
      'checked_in_at', p_visit.checked_in_at, 'called_at', p_visit.called_at, 'closed_at', p_visit.closed_at,
      'left_queue_at', p_visit.left_queue_at, 'left_reason', p_visit.left_reason,
      'column', private.board_column(p_visit),
      'board', private.visit_board(p_visit), 'stage', private.visit_stage(p_visit),
      'gate_outcome', p_visit.gate_outcome, 'gate_at', p_visit.gate_at,
      'gate_prepaid', private.visit_prepaid(p_visit.id),
      'lab_stage', (select o.board_stage from public.lab_orders o where o.visit_id = p_visit.id
                      and o.board_stage not in ('done', 'cancelled') order by o.created_at desc limit 1),
      'next_stop', case when p_visit.status in ('checked_in', 'in_care') and p_visit.waiting_for in ('lab', 'pharmacy', 'imaging')
                          then p_visit.waiting_for
                        when p_visit.next_stop is not null then p_visit.next_stop
                        when p_visit.after_lab then 'lab' when p_visit.after_pharmacy then 'pharmacy'
                        when p_visit.status = 'clinically_closed' then 'cashier' end,
      'after_lab', p_visit.after_lab, 'after_pharmacy', p_visit.after_pharmacy,
      'settled', private.visit_settled(p_visit),
      'waiver', (select w.status from public.visit_waivers w where w.visit_id = p_visit.id and w.lab_order_id is null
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
  v_board jsonb := private.reception_board_uat(p_organization_id, p_facility_id);
  v_fee bigint := private.visit_type_fee(p_organization_id, 'follow_up');
begin
  -- Expected: a follow-up's card or appointment carries its follow-up (and, for a card, its type, doctor and price).
  v_board := jsonb_set(v_board, '{booked}', coalesce((
    select jsonb_agg(case
        when f.id is null then x.e
        when c.id is null then x.e || jsonb_build_object('follow_up_id', f.id, 'lab_results', private.follow_up_json(f) -> 'lab_results')
        else x.e || jsonb_build_object('appointment_type', 'follow_up', 'follow_up_id', f.id, 'membership_id', c.membership_id,
               'doctor_name', (select pr.full_name from public.memberships m
                               join public.profiles pr on pr.id = m.user_id where m.id = c.membership_id),
               'fee_minor', coalesce(v_fee, 0), 'pay_first', private.pay_first(p_organization_id, v_fee),
               'price_missing', private.billing_in_use(p_organization_id) and v_fee is null,
               'lab_results', private.follow_up_json(f) -> 'lab_results') end
      order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'booked', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.walk_in_cards c on c.id = nullif(x.e ->> 'walk_in_id', '')::uuid
    left join public.follow_ups f on f.organization_id = p_organization_id
      and (f.id = c.follow_up_id or (c.id is null and f.appointment_id = nullif(x.e ->> 'appointment_id', '')::uuid))),
    '[]'::jsonb));
  -- Today's visits that came from a follow-up: Results not ready / ready (it never blocks).
  v_board := jsonb_set(v_board, '{visits}', coalesce((
    select jsonb_agg(case when f.id is null then x.e
                          else x.e || jsonb_build_object('follow_up_id', f.id,
                                 'lab_results', private.follow_up_json(f) -> 'lab_results') end order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'visits', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.follow_ups f on f.organization_id = p_organization_id
      and f.arrived_visit_id = nullif(x.e ->> 'visit_id', '')::uuid), '[]'::jsonb));
  -- Sent for tests today and back in Waiting: "At lab" until every result is checked, then "Results ready".
  v_board := jsonb_set(v_board, '{visits}', coalesce((
    select jsonb_agg(case when v.id is null then x.e
                          else x.e || jsonb_build_object('at_lab_since', v.at_lab_since, 'lab_wait', private.visit_lab_wait(v)) end
                     order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'visits', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.visits v on v.organization_id = p_organization_id and v.at_lab_since is not null
      and v.id = nullif(x.e ->> 'visit_id', '')::uuid), '[]'::jsonb));
  -- The Laboratory tab: every request still on the Laboratory board, whoever asked for it and whatever its day.
  return v_board || jsonb_build_object('lab_open', (
    select count(*) from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and o.board_stage not in ('done', 'cancelled')));
end $$;

create or replace function public.check_in_patient(
  p_organization_id uuid,
  p_facility_id uuid,
  p_patient_id uuid,
  p_visit_type text,
  p_priority text,
  p_waiting_for text,
  p_department_id uuid,
  p_assigned_membership_id uuid,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'type', p_visit_type, 'priority', p_priority, 'waiting_for', p_waiting_for,
                       'department', p_department_id, 'assigned', p_assigned_membership_id);
  v_existing jsonb;
  v_patient public.patients;
  v_timezone text;
  v_date date;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.checkin');
  perform private.require_site_member(p_organization_id, p_facility_id);

  select f.timezone into v_timezone from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one check-in at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if coalesce(p_priority, 'normal') not in ('normal', 'urgent') or coalesce(p_waiting_for, 'triage') not in ('triage', 'doctor') then
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.check_assignment(p_organization_id, p_facility_id, p_department_id, p_assigned_membership_id);
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;

  -- The ticket counts per site and per day in the site's own timezone.
  v_date := (now() at time zone v_timezone)::date;
  begin
  insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
      waiting_for, department_id, assigned_membership_id, created_by)
    values (p_organization_id, p_facility_id, p_patient_id,
      private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, p_visit_type,
      coalesce(p_priority, 'normal'), coalesce(p_waiting_for, 'triage'), p_department_id, p_assigned_membership_id, v_user)
    returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';  -- checked in at the same moment at another site
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', v_visit.waiting_for));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority));

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('check_in_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function public.arrive_visit(
  p_organization_id uuid, p_facility_id uuid, p_appointment_id uuid, p_appointment_row_version integer,
  p_walk_in_id uuid, p_urgent boolean, p_settle text, p_method text, p_provider text, p_reference text,
  p_payer_kind text, p_payer_name text, p_due_on date, p_idempotency_key text,
  p_waive_reason text default null, p_waive_approver uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'appointment', p_appointment_id,
                       'version', p_appointment_row_version, 'walk_in', p_walk_in_id, 'urgent', coalesce(p_urgent, false),
                       'settle', p_settle, 'method', p_method, 'provider', p_provider, 'reference', p_reference,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on,
                       'waive_reason', p_waive_reason, 'waive_approver', p_waive_approver);
  v_existing jsonb;
  v_a public.appointments;
  v_card public.walk_in_cards;
  v_facility uuid;
  v_patient uuid;
  v_type text := 'consultation';
  v_assigned uuid;
  v_visit public.visits;
  v_tz text;
  v_used bigint := 0;
  v_gate jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('arrive_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_settle is null or p_settle not in ('pay', 'bill', 'waive', 'emergency', 'none') then raise exception 'INVALID_REQUEST'; end if;
  if p_settle = 'pay' then
    perform private.require_permission(p_organization_id, 'payment.record');
  elsif p_settle = 'bill' then
    perform private.require_permission(p_organization_id, 'invoice.bill_later');
  elsif not private.can_arrive(p_organization_id) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if (p_appointment_id is null) = (p_walk_in_id is null) then raise exception 'INVALID_REQUEST'; end if;

  if p_appointment_id is not null then
    v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_appointment_row_version);
    if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
    v_tz := private.site_timezone(p_organization_id, v_a.facility_id);
    if (v_a.starts_at at time zone v_tz)::date <> (now() at time zone v_tz)::date then raise exception 'NOT_TODAY'; end if;
    v_facility := v_a.facility_id;
    v_patient := v_a.patient_id;
    v_type := v_a.appointment_type;
    v_assigned := v_a.membership_id;
  else
    select * into v_card from public.walk_in_cards c where c.organization_id = p_organization_id and c.id = p_walk_in_id
      for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_card.visit_id is not null or v_card.removed_at is not null then raise exception 'INVALID_TRANSITION'; end if;
    v_facility := v_card.facility_id;
    v_patient := v_card.patient_id;
    -- A follow-up's card (add_follow_up_card): a follow-up visit with its doctor.
    v_type := coalesce(v_card.visit_type, 'consultation');
    v_assigned := v_card.membership_id;
  end if;
  perform private.require_site_member(p_organization_id, v_facility);
  -- Prepaid appointments already hold their money; an emergency never waits for a price.
  if private.appointment_prepaid(v_a.id) = 0 and p_settle <> 'emergency' then
    perform private.require_check_in_price(p_organization_id, v_type, p_urgent);
  end if;

  v_visit := private.open_visit(p_organization_id, v_facility, v_patient, v_type,
                                case when coalesce(p_urgent, false) or p_settle = 'emergency' then 'urgent' else 'normal' end,
                                v_assigned, v_user);
  update public.visits v set line_number = private.next_line_number(v_visit),
      appointment_id = v_a.id,
      pay_choice = case p_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'emergency' then 'invoiced'
                                 when 'waive' then 'waived' else 'unpaid' end
    where v.id = v_visit.id returning * into v_visit;
  if v_a.id is not null then
    update public.appointments a set status = 'checked_in', visit_id = v_visit.id, updated_at = now(),
        row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (p_organization_id, v_a.facility_id, v_a.id, 'checked_in', v_user, jsonb_build_object('visit_id', v_visit.id));
    perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.check_in', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('ticket', v_visit.ticket_number, 'settle', p_settle)));
  else
    update public.walk_in_cards c set visit_id = v_visit.id, updated_at = now(), row_version = c.row_version + 1
      where c.id = v_card.id;
    if v_card.follow_up_id is not null then
      update public.follow_ups f set arrived_visit_id = v_visit.id, updated_at = now(), row_version = f.row_version + 1
        where f.id = v_card.follow_up_id and f.arrived_visit_id is null and f.closed_at is null;
      if not found then raise exception 'FOLLOW_UP_CLOSED'; end if;
    end if;
  end if;

  v_used := private.use_prepayments(v_visit, v_a.id, v_user);
  select * into v_visit from public.visits v where v.id = v_visit.id;
  if p_settle = 'none' then
    perform private.issue_visit_bills(v_visit, v_user);
  else
    v_gate := private.gate_decide(v_visit, null::public.lab_orders,
      case p_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'emergency' then 'pay_later' else 'free' end,
      null, p_method, p_provider, p_reference, p_waive_reason, p_waive_approver, p_payer_kind, p_payer_name, p_due_on,
      'check_in', v_user);
    if v_gate ->> 'status' = 'pending' then
      -- A Free request: the bill stays a draft until the approver decides (a rejection issues it).
      null;
    end if;
  end if;
  perform private.gate_auto(v_visit.id, null, 'check_in');
  if v_used > 0 and (private.visit_payment(v_visit) ->> 'due_minor')::bigint = 0 and p_settle in ('pay', 'none') then
    update public.visits v set pay_choice = 'paid' where v.id = v_visit.id;
  end if;
  select * into v_visit from public.visits v where v.id = v_visit.id;
  perform private.write_audit(p_organization_id, v_facility, 'visit.arrived', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice,
                       'gate', v_visit.gate_outcome));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'appointment_id', v_a.id, 'service_label', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice,
    'line_number', v_visit.line_number, 'stage', private.visit_stage(v_visit), 'gate_outcome', v_visit.gate_outcome);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text, payer_kind text, payer_name text, due_on date, bill_open boolean,
               gate_outcome text, gate_reason text, bill_for text[],
               unpaid_reason text, unpaid_note text, approved_by text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select i.id, i.invoice_number, i.status, coalesce(i.issued_at, i.created_at), v.id, v.ticket_date, v.ticket_number,
           f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names, i.total_minor,
           case when o.bill_open then 0::bigint else i.paid_minor end, o.due_minor, i.currency::text, i.kind,
           i.buyer_name, i.payer_kind, i.payer_name, i.due_on, o.bill_open,
           d.outcome, d.reason,
           (select array_agg(k.kind order by array_position(array['consultation', 'tests', 'medicines', 'other'], k.kind))
            from (select distinct case s.category when 'consultation' then 'consultation' when 'laboratory' then 'tests'
                                   when 'medication' then 'medicines' else 'other' end as kind
                  from public.invoice_items it
                  join public.services s on s.organization_id = it.organization_id and s.id = it.service_id
                  where it.organization_id = i.organization_id and it.invoice_id = i.id) k),
           coalesce(c.reason_code, d.reason_code), case when c.id is not null then c.note else d.reason end,
           (select nullif(pr.full_name, '') from public.profiles pr where pr.id = coalesce(c.actor_user_id, d.decided_by))
    from private.owed_bills(p_organization_id, p_facility_id) o
    join public.invoices i on i.organization_id = p_organization_id and i.id = o.invoice_id
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    left join lateral private.bill_decision(i.id) d on true
    -- The lab check-in that went on without this bill's money says why, and who let it (ADR 0018).
    left join lateral (select x.* from public.lab_check_ins x
                       where x.reason_code is not null and i.id = any (x.invoice_ids)
                       order by x.occurred_at desc, x.id limit 1) c on true
    where app.can_access_facility(p_organization_id, i.facility_id)
    order by coalesce(i.issued_at, i.created_at), i.invoice_number nulls last, i.id
    limit 501;
end $$;

create or replace function public.decide_visit_waiver(p_organization_id uuid, p_waiver_id uuid, p_approve boolean, p_note text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'waiver', p_waiver_id, 'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_waiver public.visit_waivers;
  v_visit public.visits;
  v_order public.lab_orders;
  v_ids uuid[];
  v_receipt uuid;
  v_invoice public.invoices;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_visit_waiver', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'discount.approve');
  if p_approve is null or char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  select * into v_waiver from public.visit_waivers w where w.organization_id = p_organization_id and w.id = p_waiver_id
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_waiver.facility_id);
  if v_waiver.status <> 'pending' then raise exception 'ALREADY_DECIDED'; end if;
  if v_waiver.requested_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  select * into v_visit from public.visits v where v.id = v_waiver.visit_id for update;
  if v_waiver.lab_order_id is not null then
    select * into v_order from public.lab_orders o where o.id = v_waiver.lab_order_id for update;
  end if;
  perform set_config('app.gate_explicit', 'on', true);
  perform 1 from public.invoices i where i.visit_id = v_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  v_ids := private.gate_invoice_ids(v_visit.id, v_order.id);

  if p_approve then
    if v_order.id is not null then
      perform private.waive_gate_bills(v_visit, v_ids, v_user, v_waiver.reason);
    else
      perform private.waive_visit_bills(v_visit, v_user, v_waiver.reason);
    end if;
    v_receipt := private.waiver_receipt(v_visit, v_waiver.id, v_user);
    update public.visit_waivers w set status = 'approved', decided_by = v_user, decided_at = now(), decision_note = v_note,
        receipt_id = v_receipt
      where w.id = v_waiver.id;
    if (v_order.id is not null and v_order.gate_outcome is null and v_order.cancelled_at is null)
       or (v_order.id is null and v_visit.service = 'consultation' and v_visit.gate_outcome is null) then
      insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, reason,
          amount_minor, currency, receipt_ids, invoice_ids, waiver_id, requested_by, decided_by)
        values (p_organization_id, v_visit.facility_id, v_visit.id, v_order.id, 'free', 'board', v_waiver.reason,
          coalesce((select sum(i.total_minor + i.discount_minor) from public.invoices i where i.id = any (v_ids)), 0),
          (select o.default_currency from public.organizations o where o.id = p_organization_id),
          array[v_receipt], v_ids, v_waiver.id, v_waiver.requested_by, v_user);
    end if;
  else
    update public.visit_waivers w set status = 'rejected', decided_by = v_user, decided_at = now(), decision_note = v_note
      where w.id = v_waiver.id;
    if v_order.id is not null then
      for v_invoice in select * from public.invoices i where i.id = any (v_ids) and i.status = 'draft' and i.total_minor > 0
                       order by i.created_at
      loop
        perform private.issue_visit_draft(v_invoice, v_user, 'unpaid_at_arrival');
      end loop;
    else
      perform private.issue_visit_bills(v_visit, v_user);
      update public.visits v set pay_choice = 'unpaid' where v.id = v_visit.id;
    end if;
  end if;
  update public.visits v set updated_at = now(), row_version = v.row_version + 1 where v.id = v_visit.id;
  perform set_config('app.gate_explicit', '', true);
  perform private.write_audit(p_organization_id, v_visit.facility_id,
    case when p_approve then 'visit.waiver_approve' else 'visit.waiver_reject' end, 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'waiver_id', v_waiver.id, 'lab_order_id', v_order.id));

  v_response := jsonb_build_object('waiver_id', v_waiver.id, 'status', case when p_approve then 'approved' else 'rejected' end,
    'receipt_id', v_receipt,
    'receipt_number', (select r.receipt_number from public.receipts r where r.id = v_receipt));
  perform private.idempotency_store('decide_visit_waiver', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function private.payment_decision_applied() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform set_config('app.gate_write', 'on', true);
  if coalesce(current_setting('app.gate_migrating', true), '') = 'on' then
    -- Data moved by this migration: only the gate is recorded; the tickets are not touched otherwise.
    if new.lab_order_id is null then
      update public.visits v set gate_outcome = new.outcome, gate_at = new.decided_at where v.id = new.visit_id;
    else
      update public.lab_orders o set gate_outcome = new.outcome, gate_at = new.decided_at,
          sent_to_payment_at = coalesce(o.sent_to_payment_at, new.decided_at)
        where o.id = new.lab_order_id;
    end if;
  elsif new.lab_order_id is null then
    -- Payment → Waiting for doctor. A pass recorded by the database itself in the command's own transaction (at
    -- arrival) keeps the version the command returned.
    update public.visits v set gate_outcome = new.outcome, gate_at = new.decided_at,
        pay_choice = case new.outcome when 'paid' then 'paid' when 'covered' then case when v.pay_choice = 'unpaid' then 'paid' else v.pay_choice end
                                      when 'free' then 'waived' when 'invoiced' then 'invoiced' when 'pay_later' then 'invoiced'
                                      else v.pay_choice end,
        updated_at = now(), row_version = v.row_version + case when new.source in ('auto', 'check_in') then 0 else 1 end
      where v.id = new.visit_id;
  else
    update public.lab_orders o set gate_outcome = new.outcome, gate_at = new.decided_at,
        sent_to_payment_at = coalesce(o.sent_to_payment_at, new.decided_at), row_version = o.row_version + 1
      where o.id = new.lab_order_id;
  end if;
  perform set_config('app.gate_write', '', true);
  return null;
end $$;

drop function public.list_unbilled_visits(uuid, uuid);
create function public.list_unbilled_visits(p_organization_id uuid, p_facility_id uuid default null)
returns table (visit_id uuid, ticket_date date, service_label text, facility_id uuid, facility_name text, patient_id uuid,
               patient_number text, family_name text, given_names text, visit_type text, gate_reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select v.id, v.ticket_date, private.service_label(v), f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names,
           v.visit_type, d.reason
    from public.payment_decisions d
    join public.visits v on v.organization_id = d.organization_id and v.id = d.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where d.organization_id = p_organization_id and d.lab_order_id is null and d.amount_minor = 0
      and (d.outcome = 'pay_later' or (d.outcome = 'covered' and v.pay_choice = 'invoiced'))
      -- The clinic was billing: a bill was opened at check-in.
      and cardinality(d.invoice_ids) > 0
      and v.status <> 'cancelled'
      and (p_facility_id is null or v.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, v.facility_id)
      and not private.visit_prepaid(v.id)
      and not exists (select 1 from public.invoices i
                      join public.invoice_items it on it.organization_id = i.organization_id and it.invoice_id = i.id
                      join public.services s on s.organization_id = it.organization_id and s.id = it.service_id
                      where i.organization_id = v.organization_id and i.visit_id = v.id and i.status <> 'void'
                        and s.category not in ('laboratory', 'medication'))
    union
    -- A lab request checked in (an urgent one) with a test that has no price: no amount is known yet (ADR 0018).
    select v.id, v.ticket_date, private.service_label(v), f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names,
           -- The same reason as above, so that a visit without any price is one row.
           v.visit_type, (select d.reason from public.payment_decisions d where d.visit_id = v.id and d.lab_order_id is null)
    from public.lab_orders o
    join public.visits v on v.organization_id = o.organization_id and v.id = o.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where o.organization_id = p_organization_id and o.checked_in_at is not null and o.cancelled_at is null
      and private.billing_in_use(p_organization_id)
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status <> 'cancelled'
                  and it.price_minor is null and it.invoice_item_id is null)
      -- Not the requests from before the check-in existed: nobody continued those unpaid.
      and exists (select 1 from public.lab_check_ins c where c.order_id = o.id)
      and v.status <> 'cancelled'
      and (p_facility_id is null or v.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, v.facility_id)
    order by 2, 3, 1
    limit 201;
end $$;
revoke execute on function public.list_unbilled_visits(uuid, uuid) from public, anon;
grant execute on function public.list_unbilled_visits(uuid, uuid) to authenticated;


drop function if exists public.check_in_visit(uuid, uuid, jsonb, boolean, jsonb, text);
drop function if exists public.pay_visit(uuid, uuid, jsonb, text);
drop function if exists public.undo_visit_check_in(uuid, uuid, integer, text);
drop function if exists private.arrive(uuid, uuid, uuid, integer, uuid, jsonb, boolean, text, bigint, text, text, text, text, text, date,
  text, text, uuid, boolean, text, uuid);
drop function if exists private.check_in_result(public.visits, uuid, uuid[], boolean);
drop function if exists private.settle_check_in(public.visits, uuid);
drop function if exists private.log_check_in(public.visits, text, text, uuid);
drop function if exists private.visit_unpaid(uuid);
drop function if exists private.visit_bill_ids(uuid);

commit;
