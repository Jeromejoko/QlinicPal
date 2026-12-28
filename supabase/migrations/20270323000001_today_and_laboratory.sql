-- Screen standard, phase 2 (docs/feature-specs/screen-standard-phase-2.md, ADR 0012): Today and Laboratory.
-- Needs human review. No payment is invented and nothing is deleted.
--   1. A lab request starts at To pay (stage `payment`); "Requested" and "Send to payment" go. One already settled, or whose
--      consultation was billed to invoice or marked pay later, moves on by itself, as "Send to payment" did.
--   2. Requests waiting at Requested move the same way.
--   3. A result a doctor asked for leaves the board when that doctor opens it.
--   4. Check-in: Consultation and Laboratory. Imaging is off until a clinic turns it on; Pharmacy is never a check-in.
--   5. Finance > Unpaid says what each bill is for.
-- The app works before and after this migration.

-- ── 1. The laboratory's stages ──────────────────────────────────────────────────────────────────────────────────
-- No decision yet: To pay, whatever its age.
create or replace function private.lab_board_stage(p_order public.lab_orders) returns text
language sql stable set search_path = '' as $$
  select case
    when p_order.cancelled_at is not null
         or (count(it.id) > 0 and count(it.id) filter (where it.status <> 'cancelled') = 0) then 'cancelled'
    when p_order.gate_outcome is null then 'payment'
    when count(*) filter (where it.status = 'requested') > 0 then 'take_sample'
    when count(*) filter (where it.status = 'collected') > 0 then 'enter_result'
    when count(*) filter (where it.status = 'resulted') > 0 then 'check_result'
    when p_order.delivered_at is null then 'give_result'
    else 'done' end
  from public.lab_order_items it where it.order_id = p_order.id;
$$;

-- What "Send to payment" did, now done by itself for every new request: a consultation billed to invoice or marked pay
-- later passes its decision (and its payer) on to its tests; money already settled passes the gate. Anything else stays
-- at To pay. Called with the request and its visit locked or new.
create function private.lab_request_gate(p_order_id uuid, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_parent public.payment_decisions;
  v_ids uuid[];
  v_due bigint;
  v_invoice public.invoices;
begin
  select * into v_order from public.lab_orders o where o.id = p_order_id;
  if not found or v_order.gate_outcome is not null or v_order.cancelled_at is not null
     or private.lab_board_stage(v_order) <> 'payment' then
    return;
  end if;
  -- Its bill is complete from here on: before this, a bill still being written (0 due) must not pass as covered
  -- (private.gate_auto). The version the command returned stays valid.
  update public.lab_orders o set sent_to_payment_at = coalesce(o.sent_to_payment_at, now()),
      sent_to_payment_by = coalesce(o.sent_to_payment_by, p_user)
    where o.id = v_order.id;
  select * into v_parent from public.payment_decisions d where d.visit_id = v_order.visit_id and d.lab_order_id is null;
  if v_parent.outcome in ('invoiced', 'pay_later') then
    perform set_config('app.gate_explicit', 'on', true);
    perform 1 from public.invoices i where i.visit_id = v_order.visit_id and i.status in ('draft', 'issued', 'partially_paid')
      order by i.id for update;
    v_ids := private.gate_invoice_ids(v_order.visit_id, v_order.id);
    v_due := private.gate_due(v_ids);
    if v_due > 0 then
      for v_invoice in
        select * from public.invoices i where i.id = any (v_ids) and i.billed_later_at is null
          and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
        order by i.created_at
      loop
        if v_invoice.status = 'draft' then
          v_invoice := private.issue_visit_draft(v_invoice, p_user, 'bill_later');
        end if;
        update public.invoices i set payer_kind = v_parent.payer_kind, payer_name = v_parent.payer_name,
            due_on = v_parent.due_on, billed_later_at = now(), billed_later_by = p_user, updated_at = now(),
            row_version = i.row_version + 1
          where i.id = v_invoice.id;
        perform private.write_audit(v_order.organization_id, v_invoice.facility_id, 'invoice.bill_later', 'invoice', v_invoice.id,
          jsonb_build_object('invoice_number', v_invoice.invoice_number, 'payer_kind', v_parent.payer_kind,
            'due_on', v_parent.due_on, 'due_minor', v_invoice.total_minor - v_invoice.paid_minor,
            'currency', v_invoice.currency, 'pay_later', v_parent.outcome = 'pay_later'));
      end loop;
      insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, reason,
          payer_kind, payer_name, due_on, amount_minor, currency, invoice_ids, decided_by)
        values (v_order.organization_id, v_order.facility_id, v_order.visit_id, v_order.id, v_parent.outcome, 'auto',
          coalesce(v_parent.reason, case when v_parent.outcome = 'pay_later' then 'Pay later (consultation)' end),
          v_parent.payer_kind, v_parent.payer_name, v_parent.due_on, v_due, v_parent.currency, v_ids, p_user);
    end if;
    perform set_config('app.gate_explicit', '', true);
  end if;
  perform private.gate_auto(v_order.visit_id, v_order.id, 'auto');
end $$;

-- Every new request, however it was made (a signed note, Close consultation, the lab, the desk). At commit, once its tests
-- and their bill lines exist; a failure leaves the request at To pay, which is safe (as private.visits_gate_at_arrival).
create function private.lab_orders_gate_at_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform private.lab_request_gate(new.id, coalesce(auth.uid(), new.requested_by));
  exception when others then
    raise warning 'lab_request_gate(%) skipped: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger lab_orders_gate_at_request after insert on public.lab_orders
  deferrable initially deferred for each row execute function private.lab_orders_gate_at_request();

-- Kept for screens opened before the release: there is nothing to send any more, so it answers with the request as it is.
create or replace function public.send_lab_to_payment(p_organization_id uuid, p_lab_order_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_lab_order_id, 'version', p_row_version);
  v_existing jsonb;
  v_order public.lab_orders;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('send_lab_to_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'lab.specimen.manage') or app.has_permission(p_organization_id, 'lab.request')
          or app.has_permission(p_organization_id, 'lab.walk_in') or private.can_arrive(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_lab_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_order.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;
  perform private.lab_request_gate(v_order.id, v_user);
  v_response := private.lab_order_json(v_order.id);
  perform private.idempotency_store('send_lab_to_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- To pay is the first step: nothing comes before it.
create or replace function public.step_back(p_organization_id uuid, p_visit_id uuid, p_lab_order_id uuid, p_row_version integer,
  p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'order', p_lab_order_id,
                       'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_visit public.visits;
  v_order public.lab_orders;
  v_stage text;
  v_specimen public.lab_specimens;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('step_back', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if char_length(v_reason) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
  perform set_config('app.move_reason', v_reason, true);
  if p_lab_order_id is null then
    select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_stage := private.visit_stage(v_visit);
    if v_visit.service <> 'consultation' then raise exception 'NOT_A_CONSULTATION'; end if;
    -- move_visit_to checks the person, the site, the version and the doctor.
    if v_stage = 'with_doctor' then
      v_response := public.move_visit_to(p_organization_id, p_visit_id, p_row_version, 'waiting', null, 'menu',
                                         p_idempotency_key || ':move');
    elsif v_stage = 'done' and v_visit.status = 'clinically_closed' and v_visit.left_reason = 'finished'
          and v_visit.outcome is distinct from 'left_open'
          and (v_visit.closed_at at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date
              = (now() at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date then
      -- Closed today by mistake: back to the doctor (move_visit_to reopens it and withdraws follow-ups not booked).
      if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
      update public.visits v set left_queue_at = null, left_reason = null where v.id = p_visit_id;
      v_response := public.move_visit_to(p_organization_id, p_visit_id, p_row_version, 'with_doctor', null, 'menu',
                                         p_idempotency_key || ':move');
    else
      raise exception 'INVALID_TRANSITION';
    end if;
    select * into v_visit from public.visits v where v.id = p_visit_id;
    v_response := v_response || jsonb_build_object('stage', private.visit_stage(v_visit));
  else
    select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_lab_order_id
      for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    perform private.require_site_member(p_organization_id, v_order.facility_id);
    if v_order.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    v_stage := private.lab_board_stage(v_order);
    if v_stage = 'enter_result' then
      -- The samples go back with that reason (reject_lab_sample checks the person).
      for v_specimen in
        select s.* from public.lab_specimens s where s.order_id = v_order.id and s.rejected_at is null
          and exists (select 1 from public.lab_order_items it where it.specimen_id = s.id and it.status = 'collected')
          and not exists (select 1 from public.lab_order_items it where it.specimen_id = s.id and it.status <> 'collected')
        order by s.collected_at
      loop
        perform public.reject_lab_sample(p_organization_id, v_specimen.id, v_specimen.row_version, v_reason,
                                         p_idempotency_key || ':' || v_specimen.id);
      end loop;
    else
      raise exception 'INVALID_TRANSITION';
    end if;
    select * into v_order from public.lab_orders o where o.id = v_order.id;
    perform private.lab_order_audit(v_order, 'lab.step_back', jsonb_build_object('from', v_stage, 'to', v_order.board_stage));
    v_response := private.lab_order_json(v_order.id);
  end if;
  perform set_config('app.move_reason', '', true);
  perform private.idempotency_store('step_back', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Backlog, Laboratory: requests of an earlier day still at To pay.
create or replace function public.list_backlog(p_organization_id uuid, p_facility_id uuid, p_board text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_items jsonb;
  v_due jsonb := '[]'::jsonb;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.assign')
          or app.has_permission(p_organization_id, 'lab.worklist.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_board is null or p_board not in ('consultation', 'follow_up', 'lab') then raise exception 'INVALID_REQUEST'; end if;
  if p_board = 'lab' then
    perform private.require_permission(p_organization_id, 'lab.worklist.read');
  else
    perform private.require_appointment_view(p_organization_id);
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;

  if p_board = 'consultation' then
    select coalesce(jsonb_agg(x.j order by x.starts_at), '[]'::jsonb) into v_items from (
      select a.starts_at, jsonb_build_object('kind', 'appointment', 'board', 'consultation',
               'day', (a.starts_at at time zone v_tz)::date,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'doctor_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                               where m.id = a.membership_id)) || private.appointment_json(a) as j
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
        and a.appointment_type in ('consultation', 'procedure')
        and (a.starts_at at time zone v_tz)::date > v_today
      order by a.starts_at limit 500) x;
  elsif p_board = 'follow_up' then
    select coalesce(jsonb_agg(x.j order by x.sort_day nulls first, x.starts_at nulls last, x.created_at), '[]'::jsonb)
      into v_items from (
      select coalesce((a.starts_at at time zone v_tz)::date, f.due_on) as sort_day, a.starts_at, f.created_at,
             jsonb_build_object('kind', 'follow_up', 'board', 'follow_up',
               'day', coalesce((a.starts_at at time zone v_tz)::date, f.due_on),
               'overdue', coalesce((a.starts_at at time zone v_tz)::date, f.due_on) < v_today,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'visit_date', v.ticket_date,
               'asked_by', (select pr.full_name from public.profiles pr where pr.id = f.created_by))
             || private.follow_up_json(f) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      join public.visits v on v.organization_id = f.organization_id and v.id = f.visit_id
      left join public.appointments a on a.id = f.appointment_id and a.status = 'booked'
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id
        and private.follow_up_status(f) in ('to_book', 'booked')
        and (f.due_on is null or coalesce((a.starts_at at time zone v_tz)::date, f.due_on) <> v_today)
        and not exists (select 1 from public.walk_in_cards c where c.follow_up_id = f.id and c.removed_at is null)
      union all
      select (a.starts_at at time zone v_tz)::date, a.starts_at, a.created_at,
             jsonb_build_object('kind', 'appointment', 'board', 'follow_up', 'day', (a.starts_at at time zone v_tz)::date,
               'overdue', false, 'when', 'time',
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'doctor_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                               where m.id = a.membership_id)) || private.appointment_json(a)
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
        and a.appointment_type = 'follow_up' and (a.starts_at at time zone v_tz)::date > v_today
        and not exists (select 1 from public.follow_ups f where f.appointment_id = a.id)
      limit 500) x;
    select coalesce(jsonb_agg(x.j order by x.created_at), '[]'::jsonb) into v_due from (
      select f.created_at, jsonb_build_object('kind', 'follow_up', 'board', 'follow_up', 'day', f.due_on,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary)
             || private.follow_up_json(f) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id and f.due_on = v_today
        and private.follow_up_status(f) = 'to_book'
        and not exists (select 1 from public.walk_in_cards c where c.follow_up_id = f.id and c.removed_at is null)
      limit 500) x;
  else
    select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_items from (
      select o.urgent, o.created_at, jsonb_build_object('kind', 'lab_order', 'board', 'lab',
               'day', (o.created_at at time zone v_tz)::date)
             || private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) as j
      from public.lab_orders o
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id and o.board_stage = 'payment'
        and (o.created_at at time zone v_tz)::date < v_today
      order by o.created_at limit 500) x;
  end if;
  return jsonb_build_object('board', p_board, 'today', v_today, 'items', v_items, 'due_today', v_due,
                            'count', jsonb_array_length(v_items));
end $$;

-- + for_doctor: asked for in a consultation, so its result goes to the doctor; the others are walk-ins.
create or replace function private.lab_order_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'visit_id', o.visit_id, 'source', o.source,
    'urgent', o.urgent, 'clinical_info', o.clinical_info, 'created_at', o.created_at, 'row_version', o.row_version,
    'prescriber', coalesce(o.external_prescriber, (select pr.full_name from public.profiles pr where pr.id = o.requested_by)),
    'requested_by_me', o.requested_by = auth.uid(),
    'for_doctor', exists (select 1 from public.visits v where v.id = o.visit_id and v.service = 'consultation'),
    'stage', private.lab_order_stage(o.id),
    'facility_id', o.facility_id, 'board_stage', o.board_stage, 'gate_outcome', o.gate_outcome, 'gate_at', o.gate_at,
    'sent_to_payment_at', o.sent_to_payment_at,
    'waiver', (select w.status from public.visit_waivers w where w.lab_order_id = o.id order by w.requested_at desc limit 1),
    'due_minor', private.gate_due(private.gate_invoice_ids(o.visit_id, o.id)),
    'delivered_at', o.delivered_at,
    'pay_first', o.gate_outcome is null and o.cancelled_at is null,
    'bill', private.lab_bill_json(o.visit_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'test_id', it.test_id, 'test_name', it.test_name,
                 'note', it.note, 'status', it.status, 'price_minor', it.price_minor, 'cancel_reason', it.cancel_reason,
                 'billing', case
                   when it.price_minor is null then 'no_price'
                   when c.id is not null then private.credit_refund_state(c)
                   when it.invoice_item_id is null or i.status = 'void' then 'removed'
                   when i.status = 'draft' then 'draft'
                   when i.status = 'paid' then 'paid'
                   else 'to_pay' end,
                 'specimen_id', it.specimen_id, 'specimen_number', s.specimen_number, 'result_flag', it.result_flag,
                 'result_version', it.result_version, 'validated_version', it.validated_version,
                 'row_version', it.row_version) order by it.created_at, it.id)
               from public.lab_order_items it
               left join public.invoices i on i.id = it.invoice_id
               left join public.invoice_credits c on c.lab_order_item_id = it.id
               left join public.lab_specimens s on s.id = it.specimen_id
               where it.order_id = o.id), '[]'::jsonb))
  from public.lab_orders o where o.id = p_order_id;
$$;

create or replace function public.list_lab_worklist(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_orders jsonb;
  v_waiting jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  -- Urgent requests (or those of an urgent visit) first; they are tagged Urgent.
  select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select (o.urgent or vv.priority = 'urgent') as urgent, o.created_at,
           private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id)
             || jsonb_build_object('urgent', o.urgent or vv.priority = 'urgent',
                                   -- The number stays the same for the whole visit: C-007 at the doctor's and in the lab.
                                   'service_label', coalesce(private.service_label(vv), vv.after_lab_label)) as j
    from public.lab_orders o
    join public.visits vv on vv.id = o.visit_id
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and (exists (select 1 from public.lab_order_items it where it.order_id = o.id
                   and it.status in ('requested', 'collected', 'resulted'))
           or (private.lab_order_stage(o.id) = 'done' and o.delivered_at is null))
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
      'done', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'done')),
    'stage_counts', (select jsonb_object_agg(s.stage, (select count(*) from jsonb_array_elements(v_orders) e
                                                       where e ->> 'board_stage' = s.stage))
                     from unnest(array['payment', 'take_sample', 'enter_result', 'check_result',
                                       'give_result']) s(stage)));
end $$;

-- ── 2. A doctor's result leaves the board when that doctor opens it ─────────────────────────────────────────────
alter table public.lab_deliveries drop constraint lab_deliveries_method_check;
alter table public.lab_deliveries add constraint lab_deliveries_method_check
  check (method in ('print', 'given', 'sms', 'whatsapp', 'opened'));

-- Only the doctor who asked (lab.request), for a request of a consultation, and only once every test is checked. The
-- lab can still record "Given to patient" for the paper. Walk-ins are never marked this way.
create function private.lab_result_opened(p_order_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_order public.lab_orders;
begin
  update public.lab_orders o set delivered_at = now(), row_version = o.row_version + 1
    where o.id = p_order_id and o.delivered_at is null and o.cancelled_at is null and o.requested_by = auth.uid()
      and app.has_permission(o.organization_id, 'lab.request')
      and private.lab_order_stage(o.id) = 'done'
      and exists (select 1 from public.visits v where v.id = o.visit_id and v.service = 'consultation')
    returning * into v_order;
  if not found then return; end if;
  insert into public.lab_deliveries (organization_id, facility_id, order_id, method, status, delivered_by)
    values (v_order.organization_id, v_order.facility_id, v_order.id, 'opened', 'done', auth.uid());
  perform private.lab_order_audit(v_order, 'patient.lab_deliver', jsonb_build_object('method', 'opened'));
end $$;

create or replace function public.get_lab_report(p_organization_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_report jsonb;
begin
  perform private.require_user();
  if not private.can_read_lab_results(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_order.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select private.lab_order_reader_json(o.id) || private.lab_patient_json(o.patient_id) || jsonb_build_object(
      'clinic', jsonb_build_object('name', g.name),
      'site', jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone),
      'pending', coalesce((select jsonb_agg(it.test_name order by it.created_at, it.id) from public.lab_order_items it
                           where it.order_id = o.id and it.validated_version = 0 and it.status <> 'cancelled'), '[]'::jsonb),
      'language', coalesce(p.preferred_language, left(g.default_locale, 2)),
      'choice_normals', coalesce((
        select jsonb_object_agg(it.id, n.normals)
        from public.lab_order_items it
        join public.lab_tests t on t.id = it.test_id
        cross join lateral (
          select jsonb_object_agg(pp ->> 'key', coalesce((
                   select jsonb_agg(c order by ord) from jsonb_array_elements_text(pp -> 'choices') with ordinality x(c, ord)
                   where not coalesce(pp -> 'abnormal', '[]'::jsonb) ? c), '[]'::jsonb)) as normals
          from jsonb_array_elements(t.parameters) pp
          where pp ->> 'kind' = 'choice') n
        where it.order_id = o.id and it.validated_version > 0 and it.status <> 'cancelled' and n.normals is not null),
        '{}'::jsonb))
    into v_report
    from public.lab_orders o
    join public.facilities f on f.id = o.facility_id
    join public.organizations g on g.id = o.organization_id
    join public.patients p on p.id = o.patient_id
    where o.id = v_order.id;
  perform private.lab_order_audit(v_order, 'patient.lab_report',
    jsonb_build_object('tests', jsonb_array_length(v_report -> 'results')));
  perform private.lab_result_opened(v_order.id);
  return v_report;
end $$;

create or replace function public.get_lab_order(p_organization_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.lab_orders;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'lab.worklist.read')
          or app.has_permission(p_organization_id, 'lab.result.confirm_abnormal')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  perform private.lab_order_audit(v_order, 'patient.lab_open', '{}'::jsonb);
  perform private.lab_result_opened(v_order.id);
  return private.lab_order_detail(v_order.id);
end $$;

-- ── 3. Check-in: Consultation and Laboratory ────────────────────────────────────────────────────────────────────
-- Pharmacy is no longer a check-in: medicine without a consultation is a counter sale.
create or replace function public.check_in_service(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_service text, p_urgent boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'service', p_service, 'urgent', p_urgent);
  v_existing jsonb;
  v_tz text;
  v_date date;
  v_patient public.patients;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'lab.walk_in')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_service is null or p_service not in ('lab', 'pharmacy', 'imaging') then raise exception 'INVALID_REQUEST'; end if;
  if not (private.can_arrive(p_organization_id)
          or (p_service = 'lab' and app.has_permission(p_organization_id, 'lab.walk_in'))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if p_service = 'pharmacy' or not private.service_enabled(p_organization_id, p_service) then raise exception 'SERVICE_OFF'; end if;
  perform private.require_check_in_price(p_organization_id, p_service || '_only', p_urgent);
  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  v_date := (now() at time zone v_tz)::date;
  begin
    insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
        waiting_for, service, created_by)
      values (p_organization_id, p_facility_id, p_patient_id,
        private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date,
        p_service || '_only', case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, p_service, p_service, v_user)
      returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', p_service));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority, 'service', p_service,
                       'number', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('service', v_visit.service,
    'service_label', private.service_label(v_visit));
  perform private.idempotency_store('check_in_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Pharmacy keeps its letter (older P tickets) and is always off.
create or replace function public.set_queue_services(
  p_organization_id uuid, p_row_version integer, p_services jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'services', p_services);
  v_existing jsonb;
  v_org public.organizations;
  v_clean jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_queue_services', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_services is null or jsonb_typeof(p_services) <> 'array' then raise exception 'INVALID_REQUEST'; end if;
  select jsonb_agg(jsonb_build_object('service', s.service, 'prefix', upper(btrim(e ->> 'prefix')),
           'enabled', s.service = 'consultation'
             or (s.service <> 'pharmacy' and coalesce((e ->> 'enabled')::boolean, false))) order by s.n)
    into v_clean
    from unnest(array['consultation', 'lab', 'pharmacy', 'imaging']) with ordinality s(service, n)
    left join lateral (select x from jsonb_array_elements(p_services) x where x ->> 'service' = s.service limit 1) j(e) on true;
  if jsonb_array_length(p_services) <> 4
     or exists (select 1 from jsonb_array_elements(v_clean) c where coalesce(c ->> 'prefix', '') !~ '^[A-Z]{1,3}$')
     or (select count(distinct c ->> 'prefix') from jsonb_array_elements(v_clean) c) <> 4 then
    raise exception 'INVALID_SERVICES';
  end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.queue_services is distinct from v_clean then
    update public.organizations o set queue_services = v_clean, row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.queue_services', 'organization', p_organization_id,
      jsonb_build_object('services', v_clean));
  end if;
  v_response := jsonb_build_object('queue_services', v_org.queue_services, 'row_version', v_org.row_version);
  perform private.idempotency_store('set_queue_services', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Off for every clinic, the existing ones too (product owner, 28 December 2026). Open P and I tickets are not touched.
alter table public.organizations alter column queue_services set default
  '[{"service":"consultation","prefix":"C","enabled":true},{"service":"lab","prefix":"L","enabled":true},{"service":"pharmacy","prefix":"P","enabled":false},{"service":"imaging","prefix":"I","enabled":false}]'::jsonb;
do $$
declare
  v_org record;
  v_services jsonb;
begin
  for v_org in select o.id, o.queue_services from public.organizations o
               where exists (select 1 from jsonb_array_elements(o.queue_services) e
                             where e ->> 'service' in ('pharmacy', 'imaging') and (e ->> 'enabled')::boolean)
               order by o.id
  loop
    select jsonb_agg(case when e ->> 'service' in ('pharmacy', 'imaging') then e || '{"enabled": false}'::jsonb else e end order by n)
      into v_services from jsonb_array_elements(v_org.queue_services) with ordinality x(e, n);
    update public.organizations o set queue_services = v_services, row_version = o.row_version + 1 where o.id = v_org.id;
    perform private.write_audit(v_org.id, null, 'clinic.queue_services', 'organization', v_org.id,
      jsonb_build_object('services', v_services, 'source', 'migration'));
  end loop;
end $$;

-- ── 4. Finance > Unpaid: what each bill is for ──────────────────────────────────────────────────────────────────
-- The body of 20270321000001 with `bill_for` added at the end.
drop function public.list_unpaid_invoices(uuid, uuid);
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text, payer_kind text, payer_name text, due_on date, bill_open boolean,
               gate_outcome text, gate_reason text, bill_for text[])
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
                  where it.organization_id = i.organization_id and it.invoice_id = i.id) k)
    from private.owed_bills(p_organization_id, p_facility_id) o
    join public.invoices i on i.organization_id = p_organization_id and i.id = o.invoice_id
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    left join lateral private.bill_decision(i.id) d on true
    where app.can_access_facility(p_organization_id, i.facility_id)
    order by coalesce(i.issued_at, i.created_at), i.invoice_number nulls last, i.id
    limit 501;
end $$;
revoke execute on function public.list_unpaid_invoices(uuid, uuid) from public, anon;
grant execute on function public.list_unpaid_invoices(uuid, uuid) to authenticated;

-- ── 5. Requests at Requested ────────────────────────────────────────────────────────────────────────────────────
-- Requests given to the patient before the payment gate were left at Requested by 20270319000001 (they had no decision),
-- so the Laboratory backlog listed them. Any request whose tests are past the sample is marked before_gate, as that
-- migration did for the open ones: never an invented payment.
select set_config('app.gate_migrating', 'on', true);
insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, currency,
    invoice_ids, decided_at)
  select o.organization_id, o.facility_id, o.visit_id, o.id, 'before_gate', 'migration', org.default_currency,
         private.gate_invoice_ids(o.visit_id, o.id), o.created_at
  from public.lab_orders o
  join public.organizations org on org.id = o.organization_id
  where o.gate_outcome is null and o.cancelled_at is null
    and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status not in ('requested', 'cancelled'));

-- The others move to To pay, then on by themselves only where the consultation's own decision, or money already settled,
-- says so: the same rule as for a new request.
do $$
declare
  v_order record;
begin
  for v_order in select o.id, o.organization_id, o.facility_id, o.visit_id, private.lab_board_stage(o) as stage
                 from public.lab_orders o where o.board_stage = 'requested' order by o.created_at, o.id
  loop
    update public.lab_orders o set board_stage = v_order.stage where o.id = v_order.id;
    insert into public.stage_moves (organization_id, facility_id, visit_id, lab_order_id, board, from_stage, to_stage, reason, via)
      values (v_order.organization_id, v_order.facility_id, v_order.visit_id, v_order.id, 'lab', 'requested', v_order.stage,
              'migrated', 'migration');
  end loop;
  perform set_config('app.gate_migrating', '', true);
  for v_order in select o.id from public.lab_orders o
                 where o.board_stage = 'payment' and o.gate_outcome is null and o.sent_to_payment_at is null
                 order by o.created_at, o.id
  loop
    begin
      perform private.lab_request_gate(v_order.id, null);
    exception when others then
      raise warning 'lab_request_gate(%) skipped: %', v_order.id, sqlerrm;
    end;
  end loop;
end $$;

alter table public.lab_orders alter column board_stage set default 'payment',
  drop constraint lab_orders_board_stage,
  add constraint lab_orders_board_stage check (board_stage in ('payment', 'take_sample', 'enter_result', 'check_result',
                                                               'give_result', 'done', 'cancelled'));

-- ── Access ──────────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function private.lab_request_gate(uuid, uuid), private.lab_orders_gate_at_request(),
  private.lab_result_opened(uuid) from public, anon, authenticated;
