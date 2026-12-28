-- 03.08d: one payment gate before the doctor and the sample, the stages of the three boards, and the log of every
-- stage change (docs/feature-specs/03.08d-payment-gate-and-boards.md, docs/adr/0011-payment-gate.md).
-- Needs human review: new tables, rules enforced by triggers on visits and lab tests, payment commands, data moved.
--
-- Part 1: backup of the state this migration changes.
-- Part 2: tables (payment_decisions, stage_moves) and columns.
-- Part 3: stages, and the rules in the database (no doctor, no sample without a decision).
-- Part 4: the gate's money helpers and the decision command.
-- Part 5: lab requests: Send to payment; Free approvals for lab requests; collect; step back.
-- Part 6: check-in paths, board and worklist data.
-- Part 7: existing data moved to the new stages.

-- ── Part 1: backup ──────────────────────────────────────────────────────────────────────────────────────────────
create table private.backup_20270319_visits as
  select v.id, v.organization_id, v.status, v.waiting_for, v.pay_choice, v.priority, v.left_queue_at, v.updated_at
  from public.visits v;
create table private.backup_20270319_lab_orders as
  select o.id, o.organization_id, o.urgent, o.delivered_at, o.cancelled_at,
         (select jsonb_agg(jsonb_build_object('id', it.id, 'status', it.status) order by it.created_at, it.id)
          from public.lab_order_items it where it.order_id = o.id) as items
  from public.lab_orders o;
revoke all on private.backup_20270319_visits, private.backup_20270319_lab_orders from public, anon, authenticated;

-- ── Part 2: tables and columns ──────────────────────────────────────────────────────────────────────────────────
alter table public.visits
  add column gate_outcome text check (gate_outcome in ('paid', 'free', 'invoiced', 'pay_later', 'covered', 'before_gate')),
  add column gate_at timestamptz,
  add constraint visits_gate_pair check ((gate_outcome is null) = (gate_at is null));

alter table public.lab_orders
  add column sent_to_payment_at timestamptz,
  add column sent_to_payment_by uuid references public.profiles (id),
  add column gate_outcome text check (gate_outcome in ('paid', 'free', 'invoiced', 'pay_later', 'covered', 'before_gate')),
  add column gate_at timestamptz,
  add column board_stage text default 'requested',
  add constraint lab_orders_gate_pair check ((gate_outcome is null) = (gate_at is null)),
  add constraint lab_orders_gate_after_send check (gate_outcome is null or sent_to_payment_at is not null);

-- One decision per visit (its own gate) and one per lab request. Never changed or deleted.
create table public.payment_decisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  lab_order_id uuid,
  outcome text not null check (outcome in ('paid', 'free', 'invoiced', 'pay_later', 'covered', 'before_gate')),
  source text not null check (source in ('board', 'check_in', 'auto', 'finance', 'migration')),
  reason text check (char_length(reason) between 3 and 300),
  payer_kind text check (payer_kind in ('patient', 'insurer', 'employer', 'family')),
  payer_name text check (char_length(payer_name) between 2 and 150),
  due_on date,
  amount_minor bigint not null default 0 check (amount_minor >= 0),
  currency text not null,
  method text check (method in ('cash', 'mobile_money', 'card', 'bank_transfer')),
  receipt_ids uuid[] not null default '{}',
  invoice_ids uuid[] not null default '{}',
  waiver_id uuid,
  requested_by uuid references public.profiles (id),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, lab_order_id) references public.lab_orders (organization_id, id),
  foreign key (organization_id, waiver_id) references public.visit_waivers (organization_id, id),
  check (source = 'migration' or outcome not in ('free', 'pay_later') or reason is not null),
  check (source = 'migration' or outcome <> 'invoiced' or payer_kind is not null),
  check (outcome <> 'before_gate' or source = 'migration'),
  check (outcome <> 'paid' or source <> 'board' or method is not null)
);
create unique index payment_decisions_visit on public.payment_decisions (visit_id) where lab_order_id is null;
create unique index payment_decisions_lab_order on public.payment_decisions (lab_order_id) where lab_order_id is not null;
create index payment_decisions_org on public.payment_decisions (organization_id, decided_at);
alter table public.payment_decisions enable row level security;
revoke all on public.payment_decisions from anon, authenticated;
create trigger payment_decisions_append_only before update or delete on public.payment_decisions
  for each row execute function private.forbid_change();

-- Every stage change of a ticket: who, when, from, to, reason.
create table public.stage_moves (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  lab_order_id uuid,
  board text not null check (board in ('consultation', 'follow_up', 'lab', 'service')),
  from_stage text,
  to_stage text not null,
  reason text check (char_length(reason) <= 300),
  via text not null check (via in ('button', 'menu', 'drag', 'system', 'migration')),
  actor_user_id uuid references public.profiles (id),
  occurred_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, lab_order_id) references public.lab_orders (organization_id, id)
);
create index stage_moves_visit on public.stage_moves (visit_id, occurred_at);
create index stage_moves_lab_order on public.stage_moves (lab_order_id, occurred_at) where lab_order_id is not null;
alter table public.stage_moves enable row level security;
revoke all on public.stage_moves from anon, authenticated;
create trigger stage_moves_append_only before update or delete on public.stage_moves
  for each row execute function private.forbid_change();

-- A discount approver's own Free (ADR 0011): asked and approved by the same person, in one step.
alter table public.visit_waivers
  add column lab_order_id uuid,
  add column direct boolean not null default false,
  add constraint visit_waivers_lab_order_fk foreign key (organization_id, lab_order_id)
    references public.lab_orders (organization_id, id);
do $$
declare r record;
begin
  for r in select c.conname from pg_constraint c
           where c.conrelid = 'public.visit_waivers'::regclass and c.contype = 'c'
             and pg_get_constraintdef(c.oid) like '%requested_by%'
  loop
    execute format('alter table public.visit_waivers drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.visit_waivers
  add constraint visit_waivers_other_approver check (direct or approver_id <> requested_by),
  add constraint visit_waivers_other_decider check (direct or decided_by is null or decided_by <> requested_by),
  add constraint visit_waivers_direct_self check (not direct or approver_id = requested_by);
drop index public.visit_waivers_one_pending;
create unique index visit_waivers_one_pending on public.visit_waivers (visit_id) where status = 'pending' and lab_order_id is null;
create unique index visit_waivers_one_pending_lab on public.visit_waivers (lab_order_id)
  where status = 'pending' and lab_order_id is not null;

-- ── Part 3: stages and the rules ────────────────────────────────────────────────────────────────────────────────
-- Which board a visit belongs to. Lab-only visits are followed through their lab requests.
create function private.visit_board(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.service = 'consultation' and p_visit.visit_type = 'follow_up' then 'follow_up'
              when p_visit.service = 'consultation' then 'consultation'
              when p_visit.service = 'lab' then 'lab'
              else 'service' end;
$$;

-- Consultations and Follow-up: payment → waiting → with_doctor → done ("expected" is the appointment or walk-in card
-- before arrival). Only consultation visits have a gate; other services keep their own pages.
create function private.visit_stage(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.status in ('cancelled', 'clinically_closed') or p_visit.left_queue_at is not null then 'done'
              when p_visit.status = 'in_care' then 'with_doctor'
              when p_visit.service = 'consultation' and p_visit.gate_outcome is null then 'payment'
              else 'waiting' end;
$$;

-- Laboratory: requested → payment → take_sample → enter_result → check_result → give_result → done.
create function private.lab_board_stage(p_order public.lab_orders) returns text
language sql stable set search_path = '' as $$
  select case
    when p_order.cancelled_at is not null
         or (count(it.id) > 0 and count(it.id) filter (where it.status <> 'cancelled') = 0) then 'cancelled'
    when p_order.gate_outcome is null and p_order.sent_to_payment_at is null then 'requested'
    when p_order.gate_outcome is null then 'payment'
    when count(*) filter (where it.status = 'requested') > 0 then 'take_sample'
    when count(*) filter (where it.status = 'collected') > 0 then 'enter_result'
    when count(*) filter (where it.status = 'resulted') > 0 then 'check_result'
    when p_order.delivered_at is null then 'give_result'
    else 'done' end
  from public.lab_order_items it where it.order_id = p_order.id;
$$;

-- No doctor without a decision (any command, old or new); the decision columns change only through a decision.
create function private.visits_gate_rules() returns trigger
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
create trigger visits_zz_gate_rules before insert or update on public.visits
  for each row execute function private.visits_gate_rules();

create function private.lab_orders_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (tg_op = 'INSERT' and new.gate_outcome is not null)
     or (tg_op = 'UPDATE' and new.gate_outcome is distinct from old.gate_outcome) then
    if coalesce(current_setting('app.gate_write', true), '') <> 'on' then raise exception 'IMMUTABLE_RECORD'; end if;
  end if;
  return new;
end $$;
create trigger lab_orders_gate_rules before insert or update on public.lab_orders
  for each row execute function private.lab_orders_gate_rules();

-- No sample without a decision on its request.
create function private.lab_items_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'requested' and new.status = 'collected'
     and (select o.gate_outcome from public.lab_orders o where o.id = new.order_id) is null then
    raise exception 'PAYMENT_REQUIRED';
  end if;
  return new;
end $$;
create trigger lab_items_gate_rules before update of status on public.lab_order_items
  for each row execute function private.lab_items_gate_rules();

-- A decision moves its ticket on: the visit or the request records it (only here, see the rules above).
create function private.payment_decision_applied() returns trigger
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
create trigger payment_decisions_applied after insert on public.payment_decisions
  for each row execute function private.payment_decision_applied();

-- The log of stage changes. The reason of a step back comes from the command (app.move_reason).
create function private.log_stage_move(p_org uuid, p_facility uuid, p_visit uuid, p_order uuid, p_board text,
  p_from text, p_to text) returns void
language plpgsql set search_path = '' as $$
declare
  v_via text := coalesce(nullif(current_setting('app.move_via', true), ''), '');
begin
  if coalesce(current_setting('app.gate_migrating', true), '') = 'on' then return; end if;
  insert into public.stage_moves (organization_id, facility_id, visit_id, lab_order_id, board, from_stage, to_stage, reason, via,
      actor_user_id)
    values (p_org, p_facility, p_visit, p_order, p_board, p_from, p_to,
            nullif(left(btrim(coalesce(current_setting('app.move_reason', true), '')), 300), ''),
            case when v_via in ('menu', 'drag', 'migration') then v_via when auth.uid() is null then 'system' else 'button' end,
            auth.uid());
end $$;

create function private.visits_stage_moves() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_from text := case when tg_op = 'INSERT' then 'expected' else private.visit_stage(old) end;
  v_to text := private.visit_stage(new);
begin
  if v_from is distinct from v_to and private.visit_board(new) in ('consultation', 'follow_up') then
    perform private.log_stage_move(new.organization_id, new.facility_id, new.id, null, private.visit_board(new), v_from, v_to);
  end if;
  return null;
end $$;
create trigger visits_stage_moves after insert or update on public.visits
  for each row execute function private.visits_stage_moves();

-- A lab request's stage depends on its tests, its decision and its hand-over: recomputed after each of them changes.
create function private.sync_lab_stage(p_order_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_stage text;
begin
  select * into v_order from public.lab_orders o where o.id = p_order_id;
  if not found then return; end if;
  v_stage := private.lab_board_stage(v_order);
  if v_stage is distinct from v_order.board_stage then
    update public.lab_orders o set board_stage = v_stage where o.id = p_order_id;
    perform private.log_stage_move(v_order.organization_id, v_order.facility_id, v_order.visit_id, v_order.id, 'lab',
                                   v_order.board_stage, v_stage);
  end if;
end $$;

create function private.lab_stage_from_order() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform private.log_stage_move(new.organization_id, new.facility_id, new.visit_id, new.id, 'lab', null, new.board_stage);
  end if;
  if tg_op = 'INSERT' or new.board_stage is not distinct from old.board_stage then
    perform private.sync_lab_stage(new.id);
  end if;
  return null;
end $$;
create trigger lab_orders_stage after insert or update on public.lab_orders
  for each row execute function private.lab_stage_from_order();

create function private.lab_stage_from_item() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform private.sync_lab_stage(new.order_id);
  return null;
end $$;
create trigger lab_order_items_stage after insert or update of status on public.lab_order_items
  for each row execute function private.lab_stage_from_item();

-- ── Part 4: the gate's money ────────────────────────────────────────────────────────────────────────────────────
-- The bills a gate settles: all of the visit's for its own gate, or those holding the request's tests.
create function private.gate_invoice_ids(p_visit_id uuid, p_order_id uuid) returns uuid[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(i.id order by i.created_at), '{}') from public.invoices i
  where i.visit_id = p_visit_id and i.status <> 'void'
    and (p_order_id is null
         or i.id in (select it.invoice_id from public.lab_order_items it
                     where it.order_id = p_order_id and it.status <> 'cancelled' and it.invoice_id is not null));
$$;

-- What is left to pay now on those bills (bills already billed later are not due now).
create function private.gate_due(p_invoice_ids uuid[]) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(case when i.status = 'draft' then i.total_minor
                           when i.status in ('issued', 'partially_paid') then i.total_minor - i.paid_minor else 0 end), 0)
  from public.invoices i where i.id = any (p_invoice_ids) and i.billed_later_at is null;
$$;

-- The outcome the money already shows, or null while something is still due or a Free request waits.
create function private.gate_money_outcome(p_visit_id uuid, p_order_id uuid) returns text
language plpgsql stable set search_path = '' as $$
declare
  v_ids uuid[] := private.gate_invoice_ids(p_visit_id, p_order_id);
  v_waiver text;
begin
  select w.status into v_waiver from public.visit_waivers w
    where w.visit_id = p_visit_id and w.lab_order_id is not distinct from p_order_id
    order by w.requested_at desc limit 1;
  if v_waiver = 'pending' or private.gate_due(v_ids) > 0 then return null; end if;
  if v_waiver = 'approved' then return 'free'; end if;
  if exists (select 1 from public.invoices i where i.id = any (v_ids) and i.billed_later_at is not null
               and i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor) then
    return 'invoiced';
  end if;
  if exists (select 1 from public.invoices i where i.id = any (v_ids) and i.status = 'paid' and i.total_minor > 0) then
    return 'paid';
  end if;
  return 'covered';
end $$;

-- Passes a gate when the money already settles it: nothing due (paid in advance, price 0, billing not in use), or
-- paid or billed later elsewhere (Finance, the cashier, the lab's payment panel). Never during an explicit decision.
create function private.gate_auto(p_visit_id uuid, p_order_id uuid, p_source text) returns text
language plpgsql set search_path = '' as $$
declare
  v_visit public.visits;
  v_order public.lab_orders;
  v_outcome text;
  v_ids uuid[];
  v_bill public.invoices;
  v_waiver public.visit_waivers;
begin
  if coalesce(current_setting('app.gate_explicit', true), '') = 'on' then return null; end if;
  select * into v_visit from public.visits v where v.id = p_visit_id;
  if not found or v_visit.status = 'cancelled' then return null; end if;
  if p_order_id is null then
    if v_visit.service <> 'consultation' or v_visit.gate_outcome is not null or v_visit.status <> 'checked_in' then
      return null;
    end if;
  else
    select * into v_order from public.lab_orders o where o.id = p_order_id;
    if not found or v_order.gate_outcome is not null or v_order.cancelled_at is not null then return null; end if;
  end if;
  v_outcome := private.gate_money_outcome(p_visit_id, p_order_id);
  if v_outcome is null then return null; end if;
  -- A request still at Requested passes only on money actually settled for it (it is then sent to payment too).
  if p_order_id is not null and v_order.sent_to_payment_at is null and (p_source <> 'finance' or v_outcome = 'covered') then
    return null;
  end if;
  v_ids := private.gate_invoice_ids(p_visit_id, p_order_id);
  select * into v_bill from public.invoices i where i.id = any (v_ids) and i.billed_later_at is not null
    order by i.billed_later_at desc limit 1;
  select * into v_waiver from public.visit_waivers w
    where w.visit_id = p_visit_id and w.lab_order_id is not distinct from p_order_id and w.status = 'approved'
    order by w.decided_at desc limit 1;
  insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, reason,
      payer_kind, payer_name, due_on, amount_minor, currency, invoice_ids, waiver_id, requested_by, decided_by)
    values (v_visit.organization_id, v_visit.facility_id, v_visit.id, p_order_id, v_outcome, p_source,
      case when v_outcome = 'free' then v_waiver.reason end,
      case when v_outcome = 'invoiced' then v_bill.payer_kind end, case when v_outcome = 'invoiced' then v_bill.payer_name end,
      case when v_outcome = 'invoiced' then v_bill.due_on end,
      coalesce((select sum(i.total_minor) from public.invoices i where i.id = any (v_ids)), 0),
      (select o.default_currency from public.organizations o where o.id = v_visit.organization_id),
      v_ids, v_waiver.id, v_waiver.requested_by, auth.uid());
  perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'payment.gate', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'outcome', v_outcome, 'source', p_source,
                       'lab_order_id', p_order_id));
  return v_outcome;
end $$;

-- A new consultation that owes nothing passes at once (checked when the arrival is complete).
-- Deferred, so it runs at commit, after the command: security definer like private.auto_finish_trigger. A failure
-- leaves the ticket at Payment, which is safe.
create function private.visits_gate_at_arrival() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform private.gate_auto(new.id, null, 'auto');
  exception when others then
    raise warning 'gate_auto(%) skipped: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger visits_gate_at_arrival after insert on public.visits
  deferrable initially deferred for each row execute function private.visits_gate_at_arrival();

-- Money settled elsewhere passes the gates of that visit, so nobody is asked twice.
create function private.invoices_gate_auto() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_order uuid;
begin
  if new.visit_id is null then return null; end if;
  if (new.status in ('paid', 'void') and old.status is distinct from new.status)
     or (new.billed_later_at is not null and old.billed_later_at is null) then
    perform private.gate_auto(new.visit_id, null, 'finance');
    for v_order in select o.id from public.lab_orders o
                   where o.visit_id = new.visit_id and o.gate_outcome is null and o.cancelled_at is null
    loop
      perform private.gate_auto(new.visit_id, v_order, 'finance');
    end loop;
  end if;
  return null;
end $$;
create trigger invoices_zz_gate_auto after update on public.invoices
  for each row execute function private.invoices_gate_auto();

-- Free on some bills only (a lab request's); waive_visit_bills does a whole visit.
create function private.waive_gate_bills(p_visit public.visits, p_invoice_ids uuid[], p_user uuid, p_reason text)
returns integer
language plpgsql set search_path = '' as $$
declare
  v_invoice public.invoices;
  v_count integer := 0;
  v_subtotal bigint;
begin
  for v_invoice in
    select * from public.invoices i where i.id = any (p_invoice_ids) and i.status in ('draft', 'issued', 'partially_paid')
      and i.billed_later_at is null and i.total_minor > i.paid_minor order by i.created_at
  loop
    if v_invoice.paid_minor > 0 then raise exception 'NOT_WAIVABLE'; end if;
    if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
      raise exception 'ADJUSTMENT_PENDING';
    end if;
    if v_invoice.status = 'draft' then
      v_subtotal := v_invoice.total_minor + v_invoice.discount_minor;
      update public.invoices i set discount_minor = v_subtotal, total_minor = 0, discount_reason = left(p_reason, 300),
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id returning * into v_invoice;
      perform private.write_audit(p_visit.organization_id, v_invoice.facility_id, 'invoice.discount', 'invoice', v_invoice.id,
        jsonb_build_object('discount_minor', v_subtotal, 'subtotal_minor', v_subtotal, 'approval', true, 'waiver', true));
      perform private.issue_visit_draft(v_invoice, p_user, 'waiver');
    else
      update public.invoices i set status = 'void', voided_at = now(), void_reason = left(p_reason, 300),
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
      perform private.write_audit(p_visit.organization_id, v_invoice.facility_id, 'invoice.void', 'invoice', v_invoice.id,
        jsonb_build_object('invoice_number', v_invoice.invoice_number, 'total_minor', v_invoice.total_minor,
                           'currency', v_invoice.currency, 'waiver', true));
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- A 0 receipt marks a Free outcome in Finance.
create function private.waiver_receipt(p_visit public.visits, p_waiver_id uuid, p_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_number text := private.next_billing_number(p_visit.organization_id, p_visit.facility_id, 'receipt');
  v_currency text := (select o.default_currency from public.organizations o where o.id = p_visit.organization_id);
  v_receipt uuid;
begin
  insert into public.receipts (organization_id, facility_id, patient_id, receipt_number, currency, total_minor,
      received_by, visit_id, waiver_id)
    values (p_visit.organization_id, p_visit.facility_id, p_visit.patient_id, v_number, v_currency, 0, p_user, p_visit.id,
            p_waiver_id)
    returning id into v_receipt;
  perform private.write_audit(p_visit.organization_id, p_visit.facility_id, 'payment.waived', 'receipt', v_receipt,
    jsonb_build_object('receipt_number', v_number, 'total_minor', 0, 'currency', v_currency, 'waiver_id', p_waiver_id));
  return v_receipt;
end $$;

-- The gate's decision (one outcome), shared by the board, the check-in and the lab.
create function private.gate_decide(
  p_visit public.visits, p_order public.lab_orders, p_outcome text, p_amount_minor bigint, p_method text,
  p_provider text, p_reference text, p_reason text, p_approver uuid, p_payer_kind text, p_payer_name text,
  p_due_on date, p_source text, p_user uuid
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_org uuid := p_visit.organization_id;
  v_lab boolean := p_order.id is not null;
  v_ids uuid[];
  v_due bigint;
  v_outcome text := p_outcome;
  v_invoice public.invoices;
  v_receipts uuid[] := '{}';
  v_paid jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_name text := nullif(btrim(coalesce(p_payer_name, '')), '');
  v_kind text := p_payer_kind;
  v_today date;
  v_waiver public.visit_waivers;
  v_direct boolean;
  v_decision uuid;
  v_currency text := (select o.default_currency from public.organizations o where o.id = p_visit.organization_id);
begin
  if p_outcome is null or p_outcome not in ('paid', 'free', 'invoiced', 'pay_later') then raise exception 'INVALID_REQUEST'; end if;
  if p_visit.status = 'cancelled' then raise exception 'INVALID_TRANSITION'; end if;
  if v_lab then
    if p_order.gate_outcome is not null then raise exception 'ALREADY_DECIDED'; end if;
    if p_order.cancelled_at is not null or private.lab_board_stage(p_order) not in ('requested', 'payment') then
      raise exception 'INVALID_TRANSITION';
    end if;
  else
    if p_visit.service <> 'consultation' then raise exception 'NOT_A_CONSULTATION'; end if;
    if p_visit.gate_outcome is not null then raise exception 'ALREADY_DECIDED'; end if;
    if p_visit.status <> 'checked_in' then raise exception 'INVALID_TRANSITION'; end if;
  end if;

  -- Who may choose what (docs/04): Paid needs the till; Billed to invoice, invoice.bill_later; Emergency, whoever works
  -- the desk, the clinic or the lab; Free, a discount approver at once, or the desk asking one.
  if p_outcome = 'paid' then
    if not (app.has_permission(v_org, 'payment.record') or (v_lab and app.has_permission(v_org, 'lab.payment.record'))) then
      raise exception 'PERMISSION_DENIED';
    end if;
  elsif p_outcome = 'invoiced' then
    if not app.has_permission(v_org, 'invoice.bill_later') then raise exception 'PERMISSION_DENIED'; end if;
  elsif p_outcome = 'pay_later' then
    if not (private.can_arrive(v_org) or app.has_permission(v_org, 'triage.record')
            or app.has_permission(v_org, 'visit.close_clinical')
            or (v_lab and (app.has_permission(v_org, 'lab.specimen.manage') or app.has_permission(v_org, 'lab.walk_in')
                           or app.has_permission(v_org, 'lab.payment.record')))) then
      raise exception 'PERMISSION_DENIED';
    end if;
    if v_reason is null or char_length(v_reason) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
  else
    v_direct := app.has_permission(v_org, 'discount.approve');
    if not (v_direct or private.can_arrive(v_org)
            or (v_lab and (app.has_permission(v_org, 'lab.specimen.manage') or app.has_permission(v_org, 'lab.walk_in')))) then
      raise exception 'PERMISSION_DENIED';
    end if;
    if v_reason is null or char_length(v_reason) not between 3 and 300 then raise exception 'WAIVER_REASON_REQUIRED'; end if;
  end if;
  if exists (select 1 from public.visit_waivers w where w.visit_id = p_visit.id and w.status = 'pending'
               and w.lab_order_id is not distinct from p_order.id) then
    raise exception 'WAIVER_PENDING';
  end if;

  perform set_config('app.gate_explicit', 'on', true);
  if v_lab and p_order.sent_to_payment_at is null then
    -- Deciding at Requested sends the request to Payment first.
    update public.lab_orders o set sent_to_payment_at = now(), sent_to_payment_by = p_user, row_version = o.row_version + 1
      where o.id = p_order.id;
  end if;
  perform 1 from public.invoices i where i.visit_id = p_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  v_ids := private.gate_invoice_ids(p_visit.id, p_order.id);
  v_due := private.gate_due(v_ids);
  if p_amount_minor is not null and p_amount_minor <> v_due then raise exception 'AMOUNT_CHANGED'; end if;
  if v_due = 0 then
    -- Nothing to settle: the gate passes as Already covered, whatever was chosen.
    v_outcome := 'covered';
  elsif p_outcome = 'paid' then
    if p_method = 'cash' and not exists (select 1 from public.cash_sessions s
         where s.organization_id = v_org and s.facility_id = p_visit.facility_id and s.cashier_id = p_user
           and s.status = 'open') then
      raise exception 'NO_OPEN_REGISTER';
    end if;
    for v_invoice in
      select * from public.invoices i where i.id = any (v_ids) and i.billed_later_at is null
        and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
      order by i.created_at
    loop
      if v_invoice.status = 'draft' then
        v_invoice := private.issue_visit_draft(v_invoice, p_user, case when v_lab then 'lab' else 'queue' end);
      end if;
      v_paid := private.pay_invoice(v_org, v_invoice,
        jsonb_build_array(jsonb_build_object('method', p_method, 'provider', p_provider, 'reference', p_reference,
                                             'amount_minor', v_invoice.total_minor - v_invoice.paid_minor)), p_user);
      v_receipts := v_receipts || (v_paid ->> 'receipt_id')::uuid;
    end loop;
  elsif p_outcome in ('invoiced', 'pay_later') then
    if p_outcome = 'pay_later' then
      v_kind := 'patient';
      v_name := null;
    else
      if v_kind is null or v_kind not in ('patient', 'insurer', 'employer', 'family') then raise exception 'INVALID_PAYER'; end if;
      if v_kind <> 'patient' and v_name is null then raise exception 'PAYER_NAME_REQUIRED'; end if;
      if v_name is not null and char_length(v_name) not between 2 and 150 then raise exception 'INVALID_PAYER'; end if;
      v_today := (now() at time zone private.site_timezone(v_org, p_visit.facility_id))::date;
      if p_due_on is not null and (p_due_on < v_today or p_due_on > v_today + 366) then raise exception 'INVALID_DUE_DATE'; end if;
    end if;
    for v_invoice in
      select * from public.invoices i where i.id = any (v_ids) and i.billed_later_at is null
        and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
      order by i.created_at
    loop
      if v_invoice.status = 'draft' then
        v_invoice := private.issue_visit_draft(v_invoice, p_user, 'bill_later');
      end if;
      update public.invoices i set payer_kind = v_kind, payer_name = v_name,
          due_on = case when p_outcome = 'invoiced' then p_due_on end,
          billed_later_at = now(), billed_later_by = p_user, updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
      perform private.write_audit(v_org, v_invoice.facility_id, 'invoice.bill_later', 'invoice', v_invoice.id,
        jsonb_build_object('invoice_number', v_invoice.invoice_number, 'payer_kind', v_kind, 'due_on', p_due_on,
          'due_minor', v_invoice.total_minor - v_invoice.paid_minor, 'currency', v_invoice.currency,
          'pay_later', p_outcome = 'pay_later'));
    end loop;
  else
    if exists (select 1 from public.invoices i where i.id = any (v_ids) and i.status = 'partially_paid') then
      raise exception 'NOT_WAIVABLE';
    end if;
    if v_direct then
      insert into public.visit_waivers (organization_id, facility_id, visit_id, lab_order_id, reason, requested_by,
          approver_id, direct)
        values (v_org, p_visit.facility_id, p_visit.id, p_order.id, v_reason, p_user, p_user, true)
        returning * into v_waiver;
      if v_lab then
        perform private.waive_gate_bills(p_visit, v_ids, p_user, v_reason);
      else
        perform private.waive_visit_bills(p_visit, p_user, v_reason);
      end if;
      v_receipts := array[private.waiver_receipt(p_visit, v_waiver.id, p_user)];
      update public.visit_waivers w set status = 'approved', decided_by = p_user, decided_at = now(), receipt_id = v_receipts[1]
        where w.id = v_waiver.id returning * into v_waiver;
    else
      -- The desk asks an approver; the ticket stays at Payment until they decide.
      if p_approver is null then raise exception 'WAIVER_APPROVER_REQUIRED'; end if;
      if p_approver = p_user then raise exception 'SELF_APPROVAL'; end if;
      if not private.member_has_permission(v_org, p_approver, 'discount.approve') then raise exception 'NOT_AN_APPROVER'; end if;
      insert into public.visit_waivers (organization_id, facility_id, visit_id, lab_order_id, reason, requested_by, approver_id)
        values (v_org, p_visit.facility_id, p_visit.id, p_order.id, v_reason, p_user, p_approver)
        returning * into v_waiver;
      if not v_lab then
        update public.visits v set pay_choice = 'waived', updated_at = now(), row_version = v.row_version + 1
          where v.id = p_visit.id;
      end if;
      perform private.write_audit(v_org, p_visit.facility_id, 'visit.waiver_request', 'visit', p_visit.id,
        jsonb_build_object('ticket', private.service_label(p_visit), 'waiver_id', v_waiver.id, 'lab_order_id', p_order.id));
      perform set_config('app.gate_explicit', '', true);
      return jsonb_build_object('outcome', null, 'requested', 'free', 'waiver_id', v_waiver.id, 'status', 'pending',
                                'amount_minor', v_due, 'currency', v_currency);
    end if;
  end if;

  insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, reason,
      payer_kind, payer_name, due_on, amount_minor, currency, method, receipt_ids, invoice_ids, waiver_id, requested_by,
      decided_by)
    values (v_org, p_visit.facility_id, p_visit.id, p_order.id, v_outcome, p_source,
      case when v_outcome in ('free', 'pay_later') then v_reason end,
      case when v_outcome in ('invoiced', 'pay_later') then v_kind end,
      case when v_outcome = 'invoiced' then v_name end,
      case when v_outcome = 'invoiced' then p_due_on end,
      v_due, v_currency, case when v_outcome = 'paid' then p_method end, v_receipts, v_ids, v_waiver.id,
      p_user, p_user)
    returning id into v_decision;
  perform private.write_audit(v_org, p_visit.facility_id, 'payment.gate', 'visit', p_visit.id,
    jsonb_build_object('ticket', private.service_label(p_visit), 'outcome', v_outcome, 'source', p_source,
                       'amount_minor', v_due, 'currency', v_currency, 'lab_order_id', p_order.id));
  perform set_config('app.gate_explicit', '', true);
  return jsonb_build_object('outcome', v_outcome, 'decision_id', v_decision, 'amount_minor', v_due, 'currency', v_currency,
                            'receipt_ids', to_jsonb(v_receipts), 'waiver_id', v_waiver.id);
end $$;

create function public.record_payment_decision(
  p_organization_id uuid, p_visit_id uuid, p_lab_order_id uuid, p_outcome text, p_amount_minor bigint, p_method text,
  p_provider text, p_reference text, p_reason text, p_approver uuid, p_payer_kind text, p_payer_name text, p_due_on date,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'order', p_lab_order_id,
                       'outcome', p_outcome, 'amount', p_amount_minor, 'method', p_method, 'provider', p_provider,
                       'reference', p_reference, 'reason', p_reason, 'approver', p_approver, 'payer_kind', p_payer_kind,
                       'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_visit public.visits;
  v_order public.lab_orders;
  v_result jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_payment_decision', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_lab_order_id is not null then
    select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_lab_order_id
      for update;
    if not found or (p_visit_id is not null and v_order.visit_id <> p_visit_id) then raise exception 'NOT_FOUND'; end if;
  elsif p_visit_id is null then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_visit from public.visits v
    where v.organization_id = p_organization_id and v.id = coalesce(v_order.visit_id, p_visit_id) for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  v_result := private.gate_decide(v_visit, v_order, p_outcome, p_amount_minor, p_method, p_provider, p_reference, p_reason,
                                  p_approver, p_payer_kind, p_payer_name, p_due_on, 'board', v_user);
  select * into v_visit from public.visits v where v.id = v_visit.id;
  if v_order.id is not null then
    select * into v_order from public.lab_orders o where o.id = v_order.id;
  end if;
  v_response := v_result || jsonb_build_object('visit_id', v_visit.id, 'row_version', v_visit.row_version,
    'stage', private.visit_stage(v_visit), 'pay_choice', v_visit.pay_choice,
    'lab_order_id', v_order.id, 'lab_row_version', v_order.row_version, 'board_stage', v_order.board_stage);
  perform private.idempotency_store('record_payment_decision', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The approver's answer to a Free request: approved, the bills are waived and the gate passes; rejected, the bills are
-- issued and the ticket stays at Payment. Replaces the version of 20270225000001 (lab requests, the gate).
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

-- ── Part 5: lab requests ────────────────────────────────────────────────────────────────────────────────────────
-- Requested → Payment. Tests of a consultation billed to invoice or marked pay later pass with the same payer; a
-- request that owes nothing passes as Already covered.
create function public.send_lab_to_payment(p_organization_id uuid, p_lab_order_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_lab_order_id, 'version', p_row_version);
  v_existing jsonb;
  v_order public.lab_orders;
  v_visit public.visits;
  v_parent public.payment_decisions;
  v_ids uuid[];
  v_due bigint;
  v_invoice public.invoices;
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
  if private.lab_board_stage(v_order) <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;

  update public.lab_orders o set sent_to_payment_at = now(), sent_to_payment_by = v_user, row_version = o.row_version + 1
    where o.id = v_order.id returning * into v_order;

  select * into v_parent from public.payment_decisions d where d.visit_id = v_visit.id and d.lab_order_id is null;
  if v_parent.outcome in ('invoiced', 'pay_later') then
    perform set_config('app.gate_explicit', 'on', true);
    perform 1 from public.invoices i where i.visit_id = v_visit.id and i.status in ('draft', 'issued', 'partially_paid')
      order by i.id for update;
    v_ids := private.gate_invoice_ids(v_visit.id, v_order.id);
    v_due := private.gate_due(v_ids);
    if v_due > 0 then
      for v_invoice in
        select * from public.invoices i where i.id = any (v_ids) and i.billed_later_at is null
          and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
        order by i.created_at
      loop
        if v_invoice.status = 'draft' then
          v_invoice := private.issue_visit_draft(v_invoice, v_user, 'bill_later');
        end if;
        update public.invoices i set payer_kind = v_parent.payer_kind, payer_name = v_parent.payer_name,
            due_on = v_parent.due_on, billed_later_at = now(), billed_later_by = v_user, updated_at = now(),
            row_version = i.row_version + 1
          where i.id = v_invoice.id;
        perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.bill_later', 'invoice', v_invoice.id,
          jsonb_build_object('invoice_number', v_invoice.invoice_number, 'payer_kind', v_parent.payer_kind,
            'due_on', v_parent.due_on, 'due_minor', v_invoice.total_minor - v_invoice.paid_minor,
            'currency', v_invoice.currency, 'pay_later', v_parent.outcome = 'pay_later'));
      end loop;
      insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, reason,
          payer_kind, payer_name, due_on, amount_minor, currency, invoice_ids, decided_by)
        values (p_organization_id, v_visit.facility_id, v_visit.id, v_order.id, v_parent.outcome, 'auto',
          coalesce(v_parent.reason, case when v_parent.outcome = 'pay_later' then 'Pay later (consultation)' end),
          v_parent.payer_kind, v_parent.payer_name, v_parent.due_on, v_due, v_parent.currency, v_ids, v_user);
    end if;
    perform set_config('app.gate_explicit', '', true);
  end if;
  perform private.gate_auto(v_visit.id, v_order.id, 'auto');

  select * into v_order from public.lab_orders o where o.id = v_order.id;
  perform private.lab_order_audit(v_order, 'lab.send_to_payment', jsonb_build_object('gate', v_order.gate_outcome));
  v_response := private.lab_order_json(v_order.id);
  perform private.idempotency_store('send_lab_to_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- No sample without a decision on the request (20270210000001 held only unpaid, non-urgent requests).
create or replace function private.lab_unpaid_before_sample(p_order public.lab_orders, p_item_ids uuid[]) returns boolean
language sql stable set search_path = '' as $$
  select p_order.gate_outcome is null and p_order.cancelled_at is null;
$$;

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

-- Go back one step, with a reason (logged in stage_moves). Payment is never left backwards once decided.
create function public.step_back(p_organization_id uuid, p_visit_id uuid, p_lab_order_id uuid, p_row_version integer,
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
    elsif v_stage = 'after' then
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
    if v_stage = 'payment' then
      if not (app.has_permission(p_organization_id, 'lab.specimen.manage') or app.has_permission(p_organization_id, 'lab.request')
              or app.has_permission(p_organization_id, 'lab.walk_in') or private.can_arrive(p_organization_id)) then
        raise exception 'PERMISSION_DENIED';
      end if;
      if exists (select 1 from public.visit_waivers w where w.lab_order_id = v_order.id and w.status = 'pending') then
        raise exception 'WAIVER_PENDING';
      end if;
      update public.lab_orders o set sent_to_payment_at = null, sent_to_payment_by = null, row_version = o.row_version + 1
        where o.id = v_order.id;
    elsif v_stage = 'enter_result' then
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

-- ── Part 6: check-in and board data ─────────────────────────────────────────────────────────────────────────────
-- Arrival: 'emergency' (pay later, with p_waive_reason as the reason) joins pay, bill, waive and none; every choice
-- goes through the gate. Replaces the version of 20270225000001; the signature is unchanged.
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

-- The gate and the stage on every queue card; the lab stage of the patient's open request on this visit.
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

create or replace function private.lab_order_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'visit_id', o.visit_id, 'source', o.source,
    'urgent', o.urgent, 'clinical_info', o.clinical_info, 'created_at', o.created_at, 'row_version', o.row_version,
    'prescriber', coalesce(o.external_prescriber, (select pr.full_name from public.profiles pr where pr.id = o.requested_by)),
    'requested_by_me', o.requested_by = auth.uid(),
    'stage', private.lab_order_stage(o.id),
    'board_stage', o.board_stage, 'gate_outcome', o.gate_outcome, 'gate_at', o.gate_at,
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
                                   'service_label', coalesce(vv.after_lab_label,
                                                       case when vv.service = 'lab' then private.service_label(vv) end)) as j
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
                     from unnest(array['requested', 'payment', 'take_sample', 'enter_result', 'check_result',
                                       'give_result']) s(stage)));
end $$;

-- ── Part 7: existing data ───────────────────────────────────────────────────────────────────────────────────────
-- Open tickets get a stage and, where the money already shows it, a decision; tickets already past the doctor or the
-- sample are marked before_gate (never an invented outcome). Unpaid ones still waiting go to Payment.
select set_config('app.gate_migrating', 'on', true);
select set_config('app.gate_write', 'on', true);

update public.lab_orders o set sent_to_payment_at = o.created_at
  where o.cancelled_at is null
    and (exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status in ('requested', 'collected', 'resulted'))
         or (private.lab_order_stage(o.id) = 'done' and o.delivered_at is null));

insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, currency,
    invoice_ids, decided_at)
  select o.organization_id, o.facility_id, o.visit_id, o.id,
         case when exists (select 1 from public.lab_order_items it where it.order_id = o.id
                             and it.status not in ('requested', 'cancelled'))
                   or o.urgent or v.priority = 'urgent' then 'before_gate'
              else private.gate_money_outcome(o.visit_id, o.id) end,
         'migration', org.default_currency, private.gate_invoice_ids(o.visit_id, o.id), o.created_at
  from public.lab_orders o
  join public.visits v on v.id = o.visit_id
  join public.organizations org on org.id = o.organization_id
  where o.sent_to_payment_at is not null
    and (exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status not in ('requested', 'cancelled'))
         or o.urgent or v.priority = 'urgent' or private.gate_money_outcome(o.visit_id, o.id) is not null);

update public.lab_orders o set board_stage = private.lab_board_stage(o);

insert into public.payment_decisions (organization_id, facility_id, visit_id, outcome, source, currency, invoice_ids,
    decided_at)
  select v.organization_id, v.facility_id, v.id,
         case when v.status in ('in_care', 'clinically_closed') or v.waiting_for not in ('triage', 'doctor')
                   or v.priority = 'urgent' then 'before_gate'
              else coalesce(private.gate_money_outcome(v.id, null), 'before_gate') end,
         'migration', org.default_currency, private.gate_invoice_ids(v.id, null), v.checked_in_at
  from public.visits v
  join public.organizations org on org.id = v.organization_id
  where v.service = 'consultation' and v.left_queue_at is null
    and v.status in ('checked_in', 'in_care', 'clinically_closed')
    and (v.status <> 'checked_in' or v.waiting_for not in ('triage', 'doctor') or v.priority = 'urgent'
         or private.gate_money_outcome(v.id, null) is not null
         or (v.waiting_for = 'doctor'
             and not exists (select 1 from public.visit_waivers w where w.visit_id = v.id and w.status = 'pending')));

insert into public.stage_moves (organization_id, facility_id, visit_id, board, from_stage, to_stage, reason, via)
  select v.organization_id, v.facility_id, v.id, private.visit_board(v), null, private.visit_stage(v), 'migrated', 'migration'
  from public.visits v
  where v.service = 'consultation' and v.left_queue_at is null and v.status in ('checked_in', 'in_care', 'clinically_closed');
insert into public.stage_moves (organization_id, facility_id, visit_id, lab_order_id, board, from_stage, to_stage, reason, via)
  select o.organization_id, o.facility_id, o.visit_id, o.id, 'lab', null, o.board_stage, 'migrated', 'migration'
  from public.lab_orders o where o.board_stage not in ('done', 'cancelled');

select set_config('app.gate_write', '', true);
select set_config('app.gate_migrating', '', true);

alter table public.lab_orders alter column board_stage set not null,
  add constraint lab_orders_board_stage check (board_stage in ('requested', 'payment', 'take_sample', 'enter_result',
                                                               'check_result', 'give_result', 'done', 'cancelled'));

-- ── Access ──────────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function private.visit_board(public.visits), private.visit_stage(public.visits),
  private.lab_board_stage(public.lab_orders), private.visits_gate_rules(), private.lab_orders_gate_rules(),
  private.lab_items_gate_rules(), private.payment_decision_applied(),
  private.log_stage_move(uuid, uuid, uuid, uuid, text, text, text), private.visits_stage_moves(),
  private.sync_lab_stage(uuid), private.lab_stage_from_order(), private.lab_stage_from_item(),
  private.gate_invoice_ids(uuid, uuid), private.gate_due(uuid[]), private.gate_money_outcome(uuid, uuid),
  private.gate_auto(uuid, uuid, text), private.visits_gate_at_arrival(), private.invoices_gate_auto(),
  private.waive_gate_bills(public.visits, uuid[], uuid, text), private.waiver_receipt(public.visits, uuid, uuid),
  private.gate_decide(public.visits, public.lab_orders, text, bigint, text, text, text, text, uuid, text, text, date, text, uuid)
  from public, anon, authenticated;
revoke execute on function public.record_payment_decision(uuid, uuid, uuid, text, bigint, text, text, text, text, uuid, text, text, date, text),
  public.send_lab_to_payment(uuid, uuid, integer, text),
  public.step_back(uuid, uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.record_payment_decision(uuid, uuid, uuid, text, bigint, text, text, text, text, uuid, text, text, date, text),
  public.send_lab_to_payment(uuid, uuid, integer, text),
  public.step_back(uuid, uuid, uuid, integer, text, text) to authenticated;
