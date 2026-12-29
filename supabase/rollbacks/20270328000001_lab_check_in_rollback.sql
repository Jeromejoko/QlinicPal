-- Goes back from 20270328000001_lab_check_in.sql (ADR 0018) to the lab steps of 20270323000001: To pay first.
-- NOT a migration: run by hand, in one transaction, only to undo that release. Tested by tests/db/lab-check-in-upgrade.test.ts.
-- What was recorded meanwhile stays: payments, decisions, the check-in log (lab_check_ins) and the columns added. An unpaid
-- request that was not checked in is at To pay again; one that was settled moves on by itself, as before.
begin;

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

create or replace function private.lab_orders_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (tg_op = 'INSERT' and new.gate_outcome is not null)
     or (tg_op = 'UPDATE' and new.gate_outcome is distinct from old.gate_outcome) then
    if coalesce(current_setting('app.gate_write', true), '') <> 'on' then raise exception 'IMMUTABLE_RECORD'; end if;
  end if;
  return new;
end $$;

create or replace function private.lab_items_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'requested' and new.status = 'collected'
     and (select o.gate_outcome from public.lab_orders o where o.id = new.order_id) is null then
    raise exception 'PAYMENT_REQUIRED';
  end if;
  return new;
end $$;

create or replace function private.lab_request_gate(p_order_id uuid, p_user uuid) returns void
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

create or replace function public.collect_lab_samples(
  p_organization_id uuid, p_order_id uuid, p_item_ids uuid[], p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'items', p_item_ids);
  v_existing jsonb;
  v_order public.lab_orders;
  v_year text;
  v_code text;
  v_type text;
  v_ids uuid[];
  v_specimen public.lab_specimens;
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('collect_lab_samples', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.specimen.manage');
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if p_item_ids is null or cardinality(p_item_ids) not between 1 and 20
     or cardinality(p_item_ids) <> (select count(distinct x) from unnest(p_item_ids) x) then
    raise exception 'INVALID_TESTS';
  end if;
  if (select count(*) from public.lab_order_items it where it.order_id = v_order.id and it.id = any (p_item_ids))
     <> cardinality(p_item_ids) then
    raise exception 'INVALID_TESTS';
  end if;
  perform 1 from public.lab_order_items it where it.id = any (p_item_ids) for update;
  if exists (select 1 from public.lab_order_items it where it.id = any (p_item_ids) and it.status <> 'requested') then
    raise exception 'INVALID_TRANSITION';
  end if;
  if v_order.gate_outcome is null then raise exception 'PAYMENT_REQUIRED'; end if;

  select f.code, to_char(now() at time zone f.timezone, 'YYYY') into v_code, v_year
    from public.facilities f where f.id = v_order.facility_id;
  for v_type, v_ids in
    select t.sample_type, array_agg(it.id order by it.created_at, it.id)
    from public.lab_order_items it join public.lab_tests t on t.id = it.test_id
    where it.id = any (p_item_ids)
    group by t.sample_type order by min(it.created_at), t.sample_type
  loop
    insert into public.lab_specimens (organization_id, facility_id, order_id, patient_id, specimen_number, sample_type,
        item_ids, collected_at, collected_by)
      values (p_organization_id, v_order.facility_id, v_order.id, v_order.patient_id,
        v_code || '-S-' || v_year || '-' || lpad(private.next_number(p_organization_id, v_order.facility_id, 'specimen', v_year)::text, 6, '0'),
        v_type, v_ids, clock_timestamp(), v_user)
      returning * into v_specimen;
    update public.lab_order_items it set status = 'collected', specimen_id = v_specimen.id, row_version = it.row_version + 1
      where it.id = any (v_ids);
    v_count := v_count + 1;
  end loop;
  update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_collect',
    jsonb_build_object('samples', v_count, 'tests', cardinality(p_item_ids)));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('collect_lab_samples', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function private.visit_lab_wait(p_visit public.visits) returns text
language sql stable set search_path = '' as $$
  select case
    when p_visit.at_lab_since is null then null
    when count(*) filter (where o.board_stage in ('payment', 'take_sample', 'enter_result', 'check_result')) > 0 then 'at_lab'
    when count(*) filter (where o.board_stage in ('give_result', 'done')) > 0 then 'results_ready' end
  from public.lab_orders o where o.visit_id = p_visit.id;
$$;

create or replace function private.sync_note_lab_orders(p_note public.clinical_notes, p_content jsonb, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_wanted jsonb;
  v_new jsonb;
  v_x jsonb;
  v_item public.lab_order_items;
  v_info text;
  v_urgent boolean;
  v_cancelled integer;
begin
  -- One entry per catalogue test (the first request for it wins).
  select coalesce(jsonb_agg(r.value order by r.ordinality), '[]'::jsonb) into v_wanted
  from jsonb_array_elements(coalesce(p_content -> 'requests', '[]'::jsonb)) with ordinality r
  where r.value ? 'test_id' and not exists (
    select 1 from jsonb_array_elements(p_content -> 'requests') with ordinality e
    where e.ordinality < r.ordinality and e.value ->> 'test_id' = r.value ->> 'test_id');
  perform 1 from public.lab_orders o where o.note_id = p_note.id order by o.created_at, o.id for update;

  -- Taken off the note, not sampled yet.
  for v_order in select * from public.lab_orders o where o.note_id = p_note.id order by o.created_at, o.id loop
    v_cancelled := 0;
    for v_item in select * from public.lab_order_items it where it.order_id = v_order.id and it.status = 'requested'
                  and not exists (select 1 from jsonb_array_elements(v_wanted) w where (w.value ->> 'test_id')::uuid = it.test_id)
                  for update loop
      perform private.cancel_lab_item_row(v_item, 'amended', p_user);
      v_cancelled := v_cancelled + 1;
    end loop;
    if v_cancelled > 0 then
      update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
      perform private.lab_order_audit(v_order, 'patient.lab_order', jsonb_build_object('added', 0, 'cancelled', v_cancelled));
    end if;
  end loop;

  select coalesce(jsonb_agg(w.value order by w.ordinality), '[]'::jsonb),
         coalesce(bool_or((w.value ->> 'urgent')::boolean), false)
    into v_new, v_urgent
    from jsonb_array_elements(v_wanted) with ordinality w
    where not exists (select 1 from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
                      where o.note_id = p_note.id and (it.status <> 'cancelled' or it.cancel_reason <> 'amended')
                        and it.test_id = (w.value ->> 'test_id')::uuid);
  if jsonb_array_length(v_new) = 0 then return; end if;

  -- The note's request, while nobody has decided its payment; otherwise a new one.
  select * into v_order from public.lab_orders o
    where o.note_id = p_note.id and o.gate_outcome is null and o.cancelled_at is null
    order by o.created_at desc, o.id desc limit 1;
  if v_order.id is null then
    select left(string_agg(coalesce(d.value ->> 'code' || ' ', '') || (d.value ->> 'label'), '; ' order by d.ordinality), 300)
      into v_info from jsonb_array_elements(coalesce(p_content -> 'diagnoses', '[]'::jsonb)) with ordinality d;
    insert into public.lab_orders (organization_id, facility_id, visit_id, patient_id, order_number, source, note_id, requested_by,
        clinical_info, urgent)
      values (p_note.organization_id, p_note.facility_id, p_note.visit_id, p_note.patient_id,
        private.lab_order_number(p_note.organization_id, p_note.facility_id), 'consultation', p_note.id, p_user,
        nullif(v_info, ''), v_urgent)
      returning * into v_order;
  end if;
  for v_x in select value from jsonb_array_elements(v_new) loop
    perform private.add_lab_item(v_order, (v_x ->> 'test_id')::uuid, v_x ->> 'note', p_user);
  end loop;
  update public.lab_orders o set urgent = o.urgent or v_urgent, row_version = o.row_version + 1
    where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_order',
    jsonb_build_object('added', jsonb_array_length(v_new), 'cancelled', 0));
end $$;

create or replace function public.finish_consultation(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_next text, p_outcome text, p_note jsonb, p_follow_up jsonb,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version, 'next', p_next,
                       'outcome', p_outcome, 'note', p_note, 'follow_up', p_follow_up);
  v_existing jsonb;
  v_visit public.visits;
  v_note public.clinical_notes;
  v_sign boolean := false;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('finish_consultation', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.close_clinical');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.visit_board(v_visit) not in ('consultation', 'follow_up') then raise exception 'NOT_A_CONSULTATION'; end if;
  if private.visit_stage(v_visit) <> 'with_doctor' then raise exception 'INVALID_TRANSITION'; end if;
  if p_next is null or p_next not in ('finished', 'tests_today', 'come_back')
     or (p_next = 'come_back') <> (p_follow_up is not null)
     or (p_note is not null and jsonb_typeof(p_note) <> 'object') then
    raise exception 'INVALID_REQUEST';
  end if;

  if p_note is not null then
    begin
      v_sign := p_next <> 'tests_today' and coalesce((p_note ->> 'sign')::boolean, false);
      select * into v_note from public.clinical_notes n
        where n.organization_id = p_organization_id and n.id = (p_note ->> 'id')::uuid and n.visit_id = p_visit_id
          and n.kind = 'consultation';
    exception when invalid_text_representation then
      raise exception 'INVALID_REQUEST';
    end;
    if v_note.id is null then raise exception 'NOT_FOUND'; end if;
    if v_sign then
      -- Signing sends the tests to the lab and the medicines to the pharmacy, as before.
      perform public.sign_note(p_organization_id, v_note.id, (p_note ->> 'row_version')::integer, p_note -> 'content',
                               p_idempotency_key || ':sign');
    else
      -- The draft stays its author's alone; only its tests go to the lab (save_note_draft checks lab.request).
      perform public.save_note_draft(p_organization_id, v_note.id, (p_note ->> 'row_version')::integer, p_note -> 'content',
                                     p_idempotency_key || ':save');
      select * into v_note from public.clinical_notes n where n.id = v_note.id for update;
      perform private.sync_note_lab_orders(v_note, v_note.draft, v_user);
    end if;
    select * into v_visit from public.visits v where v.id = p_visit_id;
  end if;

  if p_next = 'tests_today' then
    if not exists (select 1 from public.lab_orders o where o.visit_id = p_visit_id
                   and o.board_stage in ('payment', 'take_sample', 'enter_result', 'check_result')) then
      raise exception 'TESTS_REQUIRED';
    end if;
    update public.visits v set status = 'checked_in', waiting_for = 'doctor', at_lab_since = now(),
        assigned_membership_id = coalesce(v.with_membership_id, v.assigned_membership_id), with_membership_id = null,
        updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit_id returning * into v_visit;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (p_organization_id, v_visit.facility_id, p_visit_id, 'returned_to_queue', v_user, jsonb_build_object('at_lab', true));
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.moved', 'visit', p_visit_id,
      jsonb_build_object('ticket', private.service_label(v_visit), 'from', 'with_doctor', 'to', 'waiting', 'at_lab', true));
    v_response := private.visit_json(v_visit) || jsonb_build_object('stage', private.visit_stage(v_visit), 'follow_up', null);
  else
    v_response := public.close_consultation(p_organization_id, p_visit_id, v_visit.row_version, p_outcome, null, p_follow_up,
                                            p_idempotency_key || ':close');
  end if;
  v_response := v_response || jsonb_build_object('next', p_next, 'signed', v_sign);
  perform private.idempotency_store('finish_consultation', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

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
             || private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id)
             -- The visit's short number (C-007); the long request number stays on the request and its report.
             || jsonb_build_object('service_label', (select coalesce(private.service_label(vv), vv.after_lab_label)
                                                     from public.visits vv where vv.id = o.visit_id)) as j
      from public.lab_orders o
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id and o.board_stage = 'payment'
        and (o.created_at at time zone v_tz)::date < v_today
      order by o.created_at limit 500) x;
  end if;
  return jsonb_build_object('board', p_board, 'today', v_today, 'items', v_items, 'due_today', v_due,
                            'count', jsonb_array_length(v_items));
end $$;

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

create or replace function private.payment_decision_json(p_decision public.payment_decisions) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_decision.id, 'lab_order_id', p_decision.lab_order_id,
    'lab_order_number', (select o.order_number from public.lab_orders o where o.id = p_decision.lab_order_id),
    'outcome', p_decision.outcome,
    'prepaid', p_decision.lab_order_id is null and private.visit_prepaid(p_decision.visit_id), 'source', p_decision.source, 'reason', p_decision.reason,
    'payer_kind', p_decision.payer_kind, 'payer_name', p_decision.payer_name, 'due_on', p_decision.due_on,
    'amount_minor', p_decision.amount_minor, 'currency', p_decision.currency, 'method', p_decision.method,
    'invoice_ids', to_jsonb(p_decision.invoice_ids),
    'decided_at', p_decision.decided_at,
    'decided_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.decided_by),
    'requested_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.requested_by));
$$;

create or replace function public.list_unbilled_visits(p_organization_id uuid, p_facility_id uuid default null)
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
    order by v.ticket_date, v.ticket_number, v.id
    limit 201;
end $$;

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

drop function if exists public.check_in_lab_order(uuid, uuid, integer, jsonb, text, text, text);
drop function if exists public.pay_lab_order(uuid, uuid, jsonb, text);
drop function if exists public.undo_lab_step(uuid, uuid, integer, text, text);
drop function if exists private.pay_lab_bills(public.lab_orders, jsonb, uuid);
drop function if exists private.can_check_in_lab(uuid);
drop function if exists private.lab_unpaid(uuid, uuid);
drop function if exists private.lab_in_clinic(uuid);
drop function if exists private.lab_usual_reason(uuid, uuid);

alter table public.lab_orders drop constraint if exists lab_orders_board_stage;
do $$
declare
  v_order record;
begin
  perform set_config('app.gate_migrating', 'on', true);
  -- Checked in while a Free was still asked for: the old steps need a decision to let a sample stand.
  insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, currency)
    select o.organization_id, o.facility_id, o.visit_id, o.id, 'pay_later', 'migration', g.default_currency
    from public.lab_orders o join public.organizations g on g.id = o.organization_id
    where o.checked_in_at is not null and o.gate_outcome is null and o.cancelled_at is null;
  for v_order in select o.id, o.organization_id, o.facility_id, o.visit_id, o.board_stage as was, private.lab_board_stage(o) as stage
                 from public.lab_orders o where o.board_stage is distinct from private.lab_board_stage(o) order by o.created_at, o.id
  loop
    update public.lab_orders o set board_stage = v_order.stage where o.id = v_order.id;
    insert into public.stage_moves (organization_id, facility_id, visit_id, lab_order_id, board, from_stage, to_stage, reason, via)
      values (v_order.organization_id, v_order.facility_id, v_order.visit_id, v_order.id, 'lab', v_order.was, v_order.stage,
              'rolled back', 'migration');
  end loop;
  perform set_config('app.gate_migrating', '', true);
end $$;
alter table public.lab_orders alter column board_stage set default 'payment',
  add constraint lab_orders_board_stage check (board_stage in ('payment', 'take_sample', 'enter_result', 'check_result',
                                                               'give_result', 'done', 'cancelled'));
commit;
