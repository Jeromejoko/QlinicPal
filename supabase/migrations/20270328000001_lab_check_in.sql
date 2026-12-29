-- Laboratory: payment is a status, checked once, at check-in (docs/feature-specs/06.05-lab-check-in.md, ADR 0018).
-- Needs human review: payment and laboratory rules. No payment, result or audit record is changed, and nothing is deleted.
--   1. A request stays at Requested, paid or not, until someone checks it in (lab_orders.checked_in_at). No sample before.
--   2. check_in_lab_order: paid or nothing to pay moves on; unpaid needs the payment or a reason, or it is refused.
--      pay_lab_order takes the money at any time. undo_lab_step takes back a check-in or a sample just taken.
--   3. lab_check_ins: every check-in and undo, never changed: who, when, the amount left to pay and why.
--   4. Requests at To pay move to Requested, still unpaid. All others keep their step.
--   5. Finance > Unpaid says why a bill was left unpaid and who let it.
-- The app works before and after this migration. To go back: supabase/rollbacks/20270328000001_lab_check_in_rollback.sql.
-- It can be run again after that, so what it adds is only added once.

-- ── 1. Data ─────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists private.backup_20270328_lab_orders as
  select o.id, o.organization_id, o.board_stage, o.gate_outcome, o.gate_at, o.row_version, now() as saved_at from public.lab_orders o;
revoke all on private.backup_20270328_lab_orders from public, anon, authenticated;

alter table public.lab_orders
  add column if not exists checked_in_at timestamptz,
  add column if not exists checked_in_by uuid references public.profiles (id);

-- Why a request went on unpaid, chosen from a list. The command sets it for the decision it records (app.unpaid_reason).
alter table public.payment_decisions
  add column if not exists reason_code text default nullif(current_setting('app.unpaid_reason', true), '')
    check (reason_code in ('urgent', 'insurance', 'pay_later', 'other'));

create table if not exists public.lab_check_ins (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  order_id uuid not null,
  action text not null check (action in ('check_in', 'undo_check_in', 'undo_sample')),
  -- Left to pay when it went on, and why. Only for a check-in without the money.
  unpaid_minor bigint not null default 0 check (unpaid_minor >= 0),
  currency text not null,
  reason_code text check (reason_code in ('urgent', 'insurance', 'pay_later', 'other')),
  note text check (char_length(note) between 3 and 300),
  invoice_ids uuid[] not null default '{}',
  actor_user_id uuid not null references public.profiles (id),
  occurred_at timestamptz not null default clock_timestamp(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, order_id) references public.lab_orders (organization_id, id),
  check (action <> 'check_in' or (unpaid_minor > 0) = (reason_code is not null)),
  check (reason_code is distinct from 'other' or note is not null)
);
create index if not exists lab_check_ins_order on public.lab_check_ins (order_id, occurred_at);
create index if not exists lab_check_ins_unpaid on public.lab_check_ins using gin (invoice_ids) where reason_code is not null;
alter table public.lab_check_ins enable row level security;
revoke all on public.lab_check_ins from anon, authenticated;
drop trigger if exists lab_check_ins_append_only on public.lab_check_ins;
create trigger lab_check_ins_append_only before update or delete on public.lab_check_ins
  for each row execute function private.forbid_change();

-- ── 2. The steps and their rules ────────────────────────────────────────────────────────────────────────────────
-- Requested until checked in, whatever the payment.
create or replace function private.lab_board_stage(p_order public.lab_orders) returns text
language sql stable set search_path = '' as $$
  select case
    when p_order.cancelled_at is not null
         or (count(it.id) > 0 and count(it.id) filter (where it.status <> 'cancelled') = 0) then 'cancelled'
    when p_order.checked_in_at is null then 'requested'
    when count(*) filter (where it.status = 'requested') > 0 then 'take_sample'
    when count(*) filter (where it.status = 'collected') > 0 then 'enter_result'
    when count(*) filter (where it.status = 'resulted') > 0 then 'check_result'
    when p_order.delivered_at is null then 'give_result'
    else 'done' end
  from public.lab_order_items it where it.order_id = p_order.id;
$$;

-- The check-in changes only through its commands.
create or replace function private.lab_orders_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (tg_op = 'INSERT' and new.gate_outcome is not null)
     or (tg_op = 'UPDATE' and new.gate_outcome is distinct from old.gate_outcome) then
    if coalesce(current_setting('app.gate_write', true), '') <> 'on' then raise exception 'IMMUTABLE_RECORD'; end if;
  end if;
  if (tg_op = 'INSERT' and new.checked_in_at is not null)
     or (tg_op = 'UPDATE' and new.checked_in_at is distinct from old.checked_in_at) then
    if coalesce(current_setting('app.lab_check_in_write', true), '') <> 'on' then raise exception 'IMMUTABLE_RECORD'; end if;
  end if;
  return new;
end $$;

-- No sample before the check-in, whatever the command.
create or replace function private.lab_items_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'requested' and new.status = 'collected'
     and (select o.checked_in_at from public.lab_orders o where o.id = new.order_id) is null then
    raise exception 'CHECK_IN_REQUIRED';
  end if;
  return new;
end $$;

-- A consultation billed to invoice or marked pay later still passes its payer on to its tests' bill; the request itself now
-- waits at Requested like any other.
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
     or private.lab_board_stage(v_order) <> 'requested' then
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
  if v_order.checked_in_at is null then raise exception 'CHECK_IN_REQUIRED'; end if;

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
    when count(*) filter (where o.board_stage in ('requested', 'take_sample', 'enter_result', 'check_result')) > 0 then 'at_lab'
    when count(*) filter (where o.board_stage in ('give_result', 'done')) > 0 then 'results_ready' end
  from public.lab_orders o where o.visit_id = p_visit.id;
$$;

-- A test added to a note joins its request only while that request is not checked in.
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
    where o.note_id = p_note.id and o.gate_outcome is null and o.checked_in_at is null and o.cancelled_at is null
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
                   and o.board_stage in ('requested', 'take_sample', 'enter_result', 'check_result')) then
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
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id and o.board_stage = 'requested'
        and (o.created_at at time zone v_tz)::date < v_today
      order by o.created_at limit 500) x;
  end if;
  return jsonb_build_object('board', p_board, 'today', v_today, 'items', v_items, 'due_today', v_due,
                            'count', jsonb_array_length(v_items));
end $$;

-- ── 3. What is left to pay, and what the screens need to know ───────────────────────────────────────────────────
-- Everything still owed on the request's bills, also when it was billed later: Unpaid shows until the money is there.
create or replace function private.lab_unpaid(p_visit_id uuid, p_order_id uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(case when i.status = 'draft' then i.total_minor else i.total_minor - i.paid_minor end), 0)::bigint
  from public.invoices i
  where i.id = any (private.gate_invoice_ids(p_visit_id, p_order_id)) and i.status in ('draft', 'issued', 'partially_paid');
$$;

-- The patient has a visit open today: the button says "Send to sample".
create or replace function private.lab_in_clinic(p_visit_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.visits v where v.id = p_visit_id and v.status in ('checked_in', 'in_care')
    and v.ticket_date = (now() at time zone private.site_timezone(v.organization_id, v.facility_id))::date);
$$;

-- What was already decided for the request, or else its consultation, as the reason the sheet selects first.
create or replace function private.lab_usual_reason(p_visit_id uuid, p_order_id uuid) returns text
language sql stable set search_path = '' as $$
  select case when d.outcome = 'pay_later' then coalesce(nullif(d.reason_code, 'other'), 'pay_later')
              when d.outcome = 'invoiced' and d.payer_kind = 'insurer' then 'insurance'
              when d.outcome = 'invoiced' then 'pay_later' end
  from public.payment_decisions d
  where d.visit_id = p_visit_id and (d.lab_order_id = p_order_id or d.lab_order_id is null)
    and d.outcome in ('pay_later', 'invoiced')
  order by d.lab_order_id nulls last limit 1;
$$;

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
    'pay_first', o.checked_in_at is null and o.cancelled_at is null,
    'checked_in_at', o.checked_in_at,
    'unpaid_minor', private.lab_unpaid(o.visit_id, o.id),
    'in_clinic', private.lab_in_clinic(o.visit_id),
    'usual_reason', private.lab_usual_reason(o.visit_id, o.id),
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
                     from unnest(array['requested', 'take_sample', 'enter_result', 'check_result',
                                       'give_result']) s(stage)));
end $$;

create or replace function private.payment_decision_json(p_decision public.payment_decisions) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_decision.id, 'lab_order_id', p_decision.lab_order_id,
    'lab_order_number', (select o.order_number from public.lab_orders o where o.id = p_decision.lab_order_id),
    'outcome', p_decision.outcome,
    'prepaid', p_decision.lab_order_id is null and private.visit_prepaid(p_decision.visit_id), 'source', p_decision.source, 'reason', p_decision.reason, 'reason_code', p_decision.reason_code,
    'payer_kind', p_decision.payer_kind, 'payer_name', p_decision.payer_name, 'due_on', p_decision.due_on,
    'amount_minor', p_decision.amount_minor, 'currency', p_decision.currency, 'method', p_decision.method,
    'invoice_ids', to_jsonb(p_decision.invoice_ids),
    'decided_at', p_decision.decided_at,
    'decided_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.decided_by),
    'requested_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.requested_by));
$$;

-- ── 4. The commands ─────────────────────────────────────────────────────────────────────────────────────────────
-- The people who could already record "Emergency, pay later" on a request (docs/04): the desk and the lab.
create or replace function private.can_check_in_lab(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'lab.specimen.manage')
      or app.has_permission(p_organization_id, 'lab.walk_in') or app.has_permission(p_organization_id, 'lab.payment.record');
$$;

-- Takes everything left to pay on the request's bills. All or nothing: any error undoes the whole command.
create or replace function private.pay_lab_bills(p_order public.lab_orders, p_payment jsonb, p_user uuid) returns uuid[]
language plpgsql set search_path = '' as $$
declare
  v_org uuid := p_order.organization_id;
  v_method text := p_payment ->> 'method';
  v_ids uuid[] := private.gate_invoice_ids(p_order.visit_id, p_order.id);
  v_due bigint := private.lab_unpaid(p_order.visit_id, p_order.id);
  v_invoice public.invoices;
  v_receipts uuid[] := '{}';
begin
  if not (app.has_permission(v_org, 'payment.record') or app.has_permission(v_org, 'lab.payment.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if v_due = 0 then raise exception 'NOTHING_TO_PAY'; end if;
  -- The amount the person saw and took; refused when the bill changed meanwhile.
  if jsonb_typeof(p_payment -> 'amount_minor') is distinct from 'number' or (p_payment ->> 'amount_minor')::numeric <> v_due then
    raise exception 'AMOUNT_CHANGED';
  end if;
  if exists (select 1 from public.visit_waivers w where w.visit_id = p_order.visit_id and w.status = 'pending'
             and (w.lab_order_id = p_order.id or w.lab_order_id is null)) then
    raise exception 'WAIVER_PENDING';
  end if;
  if v_method = 'cash' and not exists (select 1 from public.cash_sessions s where s.organization_id = v_org
       and s.facility_id = p_order.facility_id and s.cashier_id = p_user and s.status = 'open') then
    raise exception 'NO_OPEN_REGISTER';
  end if;
  for v_invoice in select * from public.invoices i where i.id = any (v_ids)
      and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
    order by i.created_at, i.id
  loop
    if v_invoice.status = 'draft' then v_invoice := private.issue_visit_draft(v_invoice, p_user, 'lab'); end if;
    v_receipts := v_receipts || (private.pay_invoice(v_org, v_invoice, jsonb_build_array(jsonb_build_object('method', v_method,
      'provider', p_payment ->> 'provider', 'reference', p_payment ->> 'reference',
      'amount_minor', v_invoice.total_minor - v_invoice.paid_minor)), p_user) ->> 'receipt_id')::uuid;
  end loop;
  return v_receipts;
end $$;

-- Checks a request in. p_payment {amount_minor, method, provider, reference} takes the money first; p_reason_code goes on
-- unpaid. With neither, an unpaid request is refused (PAYMENT_NOT_RECEIVED) and stays at Requested.
create or replace function public.check_in_lab_order(p_organization_id uuid, p_order_id uuid, p_row_version integer,
  p_payment jsonb, p_reason_code text, p_note text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version,
                       'payment', p_payment, 'reason', p_reason_code, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_order public.lab_orders;
  v_visit public.visits;
  v_ids uuid[];
  v_unpaid bigint;
  v_invoice public.invoices;
  v_receipts uuid[] := '{}';
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_lab_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_check_in_lab(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  -- The visit before the request, as every other payment command locks them.
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;
  select * into v_order from public.lab_orders o where o.id = p_order_id for update;
  if v_order.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.lab_board_stage(v_order) <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  if p_payment is not null and p_reason_code is not null then raise exception 'INVALID_REQUEST'; end if;
  perform 1 from public.invoices i where i.visit_id = v_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;

  if p_payment is not null then v_receipts := private.pay_lab_bills(v_order, p_payment, v_user); end if;
  v_ids := private.gate_invoice_ids(v_visit.id, v_order.id);
  v_unpaid := private.lab_unpaid(v_visit.id, v_order.id);
  if v_unpaid > 0 then
    if p_reason_code is null then raise exception 'PAYMENT_NOT_RECEIVED'; end if;
    if p_reason_code not in ('urgent', 'insurance', 'pay_later', 'other') then raise exception 'INVALID_REASON'; end if;
    if (p_reason_code = 'other' and v_note is null) or char_length(v_note) not between 3 and 300 then
      raise exception 'REASON_REQUIRED';
    end if;
    select * into v_order from public.lab_orders o where o.id = p_order_id;
    if exists (select 1 from public.visit_waivers w where w.visit_id = v_visit.id and w.lab_order_id = v_order.id
               and w.status = 'pending') then
      -- A Free asked for is still open: care goes on, its approver decides later. The bill is opened, so Finance lists it.
      for v_invoice in select * from public.invoices i where i.id = any (v_ids) and i.status = 'draft' and i.total_minor > 0
        order by i.created_at, i.id
      loop
        perform private.issue_visit_draft(v_invoice, v_user, 'bill_later');
      end loop;
    elsif v_order.gate_outcome is null then
      perform set_config('app.unpaid_reason', p_reason_code, true);
      perform private.gate_decide(v_visit, v_order, 'pay_later', null, null, null, null,
        coalesce(v_note, case p_reason_code when 'urgent' then 'Urgent' when 'insurance' then 'Insurance' else 'Pay later' end),
        null, null, null, null, 'board', v_user);
      perform set_config('app.unpaid_reason', '', true);
    end if;
  else
    -- Nothing left to pay: the decision is recorded by itself when there is none yet.
    perform private.gate_auto(v_visit.id, v_order.id, 'auto');
  end if;

  perform set_config('app.lab_check_in_write', 'on', true);
  update public.lab_orders o set checked_in_at = clock_timestamp(), checked_in_by = v_user, row_version = o.row_version + 1
    where o.id = p_order_id returning * into v_order;
  perform set_config('app.lab_check_in_write', '', true);
  insert into public.lab_check_ins (organization_id, facility_id, visit_id, order_id, action, unpaid_minor, currency, reason_code,
      note, invoice_ids, actor_user_id)
    values (p_organization_id, v_order.facility_id, v_order.visit_id, v_order.id, 'check_in', v_unpaid,
      (select g.default_currency from public.organizations g where g.id = p_organization_id),
      case when v_unpaid > 0 then p_reason_code end, case when v_unpaid > 0 then v_note end, v_ids, v_user);
  perform private.lab_order_audit(v_order, 'lab.check_in', jsonb_build_object('unpaid_minor', v_unpaid,
    'reason', case when v_unpaid > 0 then p_reason_code end, 'paid_now', cardinality(v_receipts) > 0));
  v_response := private.lab_order_json(v_order.id) || jsonb_build_object('receipt_ids', to_jsonb(v_receipts));
  perform private.idempotency_store('check_in_lab_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Takes the payment of a request at any step, without moving it.
create or replace function public.pay_lab_order(p_organization_id uuid, p_order_id uuid, p_payment jsonb, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'payment', p_payment);
  v_existing jsonb;
  v_order public.lab_orders;
  v_receipts uuid[];
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('pay_lab_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'payment.record') or app.has_permission(p_organization_id, 'lab.payment.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  perform 1 from public.visits v where v.id = v_order.visit_id for update;
  select * into v_order from public.lab_orders o where o.id = p_order_id for update;
  if v_order.cancelled_at is not null then raise exception 'INVALID_TRANSITION'; end if;
  perform 1 from public.invoices i where i.visit_id = v_order.visit_id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  v_receipts := private.pay_lab_bills(v_order, p_payment, v_user);
  v_response := private.lab_order_json(v_order.id) || jsonb_build_object('receipt_ids', to_jsonb(v_receipts));
  perform private.idempotency_store('pay_lab_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Undo, for two minutes: a check-in (back to Requested; a payment taken stays taken, and an unpaid request asks again), or the
-- samples just taken (their numbers are kept as rejected and never used again). Logged each time.
create or replace function public.undo_lab_step(p_organization_id uuid, p_order_id uuid, p_row_version integer, p_step text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version, 'step', p_step);
  v_existing jsonb;
  v_since timestamptz := clock_timestamp() - interval '2 minutes';
  v_order public.lab_orders;
  v_specimen public.lab_specimens;
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('undo_lab_step', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_check_in_lab(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_step = 'sample' then perform private.require_permission(p_organization_id, 'lab.specimen.manage'); end if;
  if p_step is null or p_step not in ('check_in', 'sample') then raise exception 'INVALID_REQUEST'; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_order.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  perform set_config('app.move_reason', 'Undo', true);
  if p_step = 'check_in' then
    if private.lab_board_stage(v_order) <> 'take_sample'
       or exists (select 1 from public.lab_specimens s where s.order_id = v_order.id and s.collected_at >= v_order.checked_in_at) then
      raise exception 'INVALID_TRANSITION';
    end if;
    if v_order.checked_in_at < v_since then raise exception 'UNDO_TOO_LATE'; end if;
    perform set_config('app.lab_check_in_write', 'on', true);
    update public.lab_orders o set checked_in_at = null, checked_in_by = null, row_version = o.row_version + 1
      where o.id = v_order.id;
    perform set_config('app.lab_check_in_write', '', true);
  else
    if private.lab_board_stage(v_order) not in ('take_sample', 'enter_result') then raise exception 'INVALID_TRANSITION'; end if;
    for v_specimen in select s.* from public.lab_specimens s
      where s.order_id = v_order.id and s.rejected_at is null and s.collected_at >= v_since
        and exists (select 1 from public.lab_order_items it where it.specimen_id = s.id and it.status = 'collected')
        and not exists (select 1 from public.lab_order_items it where it.specimen_id = s.id and it.status <> 'collected')
      order by s.collected_at, s.id
    loop
      perform public.reject_lab_sample(p_organization_id, v_specimen.id, v_specimen.row_version, 'Undo',
                                       p_idempotency_key || ':' || v_specimen.id);
      v_count := v_count + 1;
    end loop;
    if v_count = 0 then raise exception 'UNDO_TOO_LATE'; end if;
  end if;
  perform set_config('app.move_reason', '', true);
  select * into v_order from public.lab_orders o where o.id = p_order_id;
  insert into public.lab_check_ins (organization_id, facility_id, visit_id, order_id, action, currency, actor_user_id)
    values (p_organization_id, v_order.facility_id, v_order.visit_id, v_order.id,
      case p_step when 'check_in' then 'undo_check_in' else 'undo_sample' end,
      (select g.default_currency from public.organizations g where g.id = p_organization_id), v_user);
  perform private.lab_order_audit(v_order, 'lab.undo', jsonb_build_object('step', p_step));
  v_response := private.lab_order_json(v_order.id);
  perform private.idempotency_store('undo_lab_step', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 5. Finance ──────────────────────────────────────────────────────────────────────────────────────────────────
drop function public.list_unpaid_invoices(uuid, uuid);
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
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
revoke execute on function public.list_unpaid_invoices(uuid, uuid) from public, anon;
grant execute on function public.list_unpaid_invoices(uuid, uuid) to authenticated;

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

-- ── 6. Requests already there ───────────────────────────────────────────────────────────────────────────────────
-- A request past To pay was let through then: it counts as checked in at that moment, by nobody in particular. Bills,
-- decisions, results, versions and the audit log are not touched.
alter table public.lab_orders drop constraint if exists lab_orders_board_stage;
do $$
declare
  v_order record;
begin
  perform set_config('app.gate_migrating', 'on', true);
  perform set_config('app.lab_check_in_write', 'on', true);
  update public.lab_orders o set checked_in_at = coalesce(o.gate_at, o.created_at)
    where o.gate_outcome is not null and o.checked_in_at is null
      and o.board_stage not in ('payment', 'requested')
      -- After a rollback and a second run: a request undone or never checked in stays at Requested.
      and not exists (select 1 from public.lab_check_ins c where c.order_id = o.id);
  for v_order in select o.id, o.organization_id, o.facility_id, o.visit_id, o.board_stage as was, private.lab_board_stage(o) as stage
                 from public.lab_orders o where o.board_stage is distinct from private.lab_board_stage(o) order by o.created_at, o.id
  loop
    update public.lab_orders o set board_stage = v_order.stage where o.id = v_order.id;
    insert into public.stage_moves (organization_id, facility_id, visit_id, lab_order_id, board, from_stage, to_stage, reason, via)
      values (v_order.organization_id, v_order.facility_id, v_order.visit_id, v_order.id, 'lab', v_order.was, v_order.stage,
              'migrated', 'migration');
  end loop;
  perform set_config('app.lab_check_in_write', '', true);
  perform set_config('app.gate_migrating', '', true);
end $$;
alter table public.lab_orders alter column board_stage set default 'requested',
  add constraint lab_orders_board_stage check (board_stage in ('requested', 'take_sample', 'enter_result', 'check_result',
                                                               'give_result', 'done', 'cancelled'));

-- ── Access ──────────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function private.lab_unpaid(uuid, uuid), private.lab_in_clinic(uuid), private.lab_usual_reason(uuid, uuid),
  private.can_check_in_lab(uuid), private.pay_lab_bills(public.lab_orders, jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.check_in_lab_order(uuid, uuid, integer, jsonb, text, text, text),
  public.pay_lab_order(uuid, uuid, jsonb, text), public.undo_lab_step(uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.check_in_lab_order(uuid, uuid, integer, jsonb, text, text, text),
  public.pay_lab_order(uuid, uuid, jsonb, text), public.undo_lab_step(uuid, uuid, integer, text, text) to authenticated;
