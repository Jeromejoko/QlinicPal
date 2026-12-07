-- Finance group 15: cash registers: opening (07.05), closing (07.06), reconciliation (07.07), discrepancies (07.08).
-- Spec: docs/feature-specs/07.05-07.08-cash-sessions.md. Needs human review (financial logic).

create table public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  cashier_id uuid not null references public.profiles (id),
  status text not null default 'open' check (status in ('open', 'closed', 'reconciled')),
  currency char(3) not null,
  opening_float_minor bigint not null check (opening_float_minor >= 0),
  opened_at timestamptz not null default now(),
  open_note text check (char_length(open_note) <= 300),
  -- Frozen at closing.
  closed_at timestamptz,
  counted_minor bigint check (counted_minor >= 0),
  cash_in_minor bigint check (cash_in_minor >= 0),
  cash_out_minor bigint check (cash_out_minor >= 0),
  expected_minor bigint,
  difference_minor bigint generated always as (counted_minor - expected_minor) stored,
  close_note text check (char_length(close_note) <= 300),
  -- The owner's check.
  reconciled_at timestamptz,
  reconciled_by uuid references public.profiles (id),
  reconcile_note text check (char_length(reconcile_note) <= 300),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  check ((status = 'open') = (closed_at is null)),
  check (status = 'open' or (counted_minor is not null and cash_in_minor is not null and cash_out_minor is not null
                             and expected_minor is not null)),
  check ((status = 'reconciled') = (reconciled_at is not null and reconciled_by is not null))
);
-- docs/03: one open register per cashier per site.
create unique index cash_sessions_one_open on public.cash_sessions (organization_id, facility_id, cashier_id)
  where status = 'open';
create index cash_sessions_org_opened on public.cash_sessions (organization_id, opened_at desc);

alter table public.cash_sessions enable row level security;
revoke all on public.cash_sessions from anon, authenticated;

-- open -> closed -> reconciled only. What was opened never changes; the closing figures never change.
create function private.protect_cash_session() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'IMMUTABLE_RECORD'; end if;
  if new.id <> old.id or new.organization_id <> old.organization_id or new.facility_id <> old.facility_id
     or new.cashier_id <> old.cashier_id or new.currency <> old.currency
     or new.opening_float_minor <> old.opening_float_minor or new.opened_at <> old.opened_at
     or new.open_note is distinct from old.open_note then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if old.status = 'reconciled' then raise exception 'IMMUTABLE_RECORD'; end if;
  if old.status = 'closed' and (new.status <> 'reconciled' or new.closed_at <> old.closed_at
     or new.counted_minor <> old.counted_minor or new.expected_minor <> old.expected_minor
     or new.cash_in_minor <> old.cash_in_minor or new.cash_out_minor <> old.cash_out_minor
     or new.close_note is distinct from old.close_note) then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if old.status = 'open' and new.status not in ('open', 'closed') then raise exception 'INVALID_TRANSITION'; end if;
  return new;
end $$;
create trigger cash_sessions_protect before update or delete on public.cash_sessions
  for each row execute function private.protect_cash_session();

-- ---------------------------------------------------------------------------
-- Receipts and cash refunds join the open register of the person who handles the money.
-- ---------------------------------------------------------------------------
alter table public.receipts add column cash_session_id uuid;
alter table public.receipts add foreign key (organization_id, cash_session_id)
  references public.cash_sessions (organization_id, id);
create index receipts_cash_session on public.receipts (cash_session_id) where cash_session_id is not null;
create index receipts_outside_session on public.receipts (organization_id, received_at) where cash_session_id is null;

alter table public.refunds add column cash_session_id uuid;
alter table public.refunds add foreign key (organization_id, cash_session_id)
  references public.cash_sessions (organization_id, id);
create index refunds_cash_session on public.refunds (cash_session_id) where cash_session_id is not null;

-- The share lock waits for a closing in progress; once it commits the register is no longer open (rule 6).
create function private.attach_receipt_to_session() returns trigger
language plpgsql set search_path = '' as $$
begin
  select s.id into new.cash_session_id from public.cash_sessions s
    where s.organization_id = new.organization_id and s.facility_id = new.facility_id
      and s.cashier_id = new.received_by and s.status = 'open'
    for share;
  return new;
end $$;
create trigger receipts_attach_session before insert on public.receipts
  for each row execute function private.attach_receipt_to_session();

-- A cash refund leaves the drawer of the cashier who asked for it.
create function private.attach_refund_to_session() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.method = 'cash' then
    select s.id into new.cash_session_id from public.cash_sessions s
      join public.billing_adjustments a on a.id = new.adjustment_id
      where s.organization_id = new.organization_id and s.facility_id = new.facility_id
        and s.cashier_id = a.requested_by and s.status = 'open'
      for share of s;
  else
    new.cash_session_id := null;
  end if;
  return new;
end $$;
create trigger refunds_attach_session before insert on public.refunds
  for each row execute function private.attach_refund_to_session();

-- ---------------------------------------------------------------------------
-- Figures of a register up to a moment: cash in, cash out, expected, and other methods for information.
-- ---------------------------------------------------------------------------
create function private.cash_figures(p_session_id uuid, p_until timestamptz) returns jsonb
language sql stable set search_path = '' as $$
  with s as (select * from public.cash_sessions where id = p_session_id),
  r as (
    select rc.id, rc.received_at,
      coalesce((select sum(p.amount_minor) from public.payments p where p.receipt_id = rc.id and p.method = 'cash'), 0) as cash,
      (select rr.amount_minor from public.receipt_reversals rr where rr.receipt_id = rc.id and rr.reversed_at <= p_until) as reversed
    from public.receipts rc where rc.cash_session_id = p_session_id and rc.received_at <= p_until
  ),
  f as (
    select coalesce((select sum(r.cash) from r), 0) as cash_in,
      coalesce((select sum(least(r.reversed, r.cash)) from r where r.reversed is not null), 0) as reversed,
      coalesce((select sum(x.amount_minor) from public.refunds x
                where x.cash_session_id = p_session_id and x.refunded_at <= p_until), 0) as refunded
  )
  select jsonb_build_object(
    'receipts', (select count(*) from r),
    'cash_in_minor', f.cash_in,
    'reversed_minor', f.reversed,
    'refunded_minor', f.refunded,
    'cash_out_minor', f.reversed + f.refunded,
    'expected_minor', s.opening_float_minor + f.cash_in - f.reversed - f.refunded,
    'other_methods', (
      select coalesce(jsonb_object_agg(m.method, m.total), '{}'::jsonb) from (
        select p.method, sum(p.amount_minor) as total from public.payments p
        join public.receipts rc on rc.id = p.receipt_id
        where rc.cash_session_id = p_session_id and rc.received_at <= p_until and p.method <> 'cash'
        group by p.method) m))
  from s, f;
$$;

-- p_full: the expected cash and receipts may be shown (never to the cashier while their register is open, rule 3).
create function private.cash_session_json(p_session_id uuid, p_full boolean) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_s public.cash_sessions;
  v_figures jsonb;
  v_out jsonb;
begin
  select * into v_s from public.cash_sessions s where s.id = p_session_id;
  v_figures := private.cash_figures(v_s.id, coalesce(v_s.closed_at, now()));
  v_out := jsonb_build_object(
    'id', v_s.id, 'facility_id', v_s.facility_id,
    'site_name', (select f.name from public.facilities f where f.id = v_s.facility_id),
    'timezone', (select f.timezone from public.facilities f where f.id = v_s.facility_id),
    'cashier_name', (select pr.full_name from public.profiles pr where pr.id = v_s.cashier_id),
    'mine', v_s.cashier_id = auth.uid(),
    'status', v_s.status, 'currency', v_s.currency, 'opening_float_minor', v_s.opening_float_minor,
    'opened_at', v_s.opened_at, 'open_note', v_s.open_note, 'closed_at', v_s.closed_at,
    'counted_minor', v_s.counted_minor, 'close_note', v_s.close_note,
    'reconciled_at', v_s.reconciled_at,
    'reconciled_by_name', (select pr.full_name from public.profiles pr where pr.id = v_s.reconciled_by),
    'reconcile_note', v_s.reconcile_note, 'row_version', v_s.row_version,
    'receipts', v_figures -> 'receipts');
  if v_s.status <> 'open' then
    -- The frozen figures.
    v_out := v_out || jsonb_build_object('cash_in_minor', v_s.cash_in_minor, 'cash_out_minor', v_s.cash_out_minor,
      'expected_minor', v_s.expected_minor, 'difference_minor', v_s.difference_minor,
      'other_methods', v_figures -> 'other_methods');
  elsif p_full then
    v_out := v_out || jsonb_build_object('cash_in_minor', v_figures -> 'cash_in_minor',
      'cash_out_minor', v_figures -> 'cash_out_minor', 'expected_minor', v_figures -> 'expected_minor',
      'difference_minor', null, 'other_methods', v_figures -> 'other_methods');
  else
    v_out := v_out || jsonb_build_object('cash_in_minor', null, 'cash_out_minor', null, 'expected_minor', null,
      'difference_minor', null, 'other_methods', null);
  end if;
  return v_out;
end $$;

-- The owner's view of registers (rule 5).
create function private.can_oversee_cash(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'cash_session.reconcile')
      or app.has_permission(p_organization_id, 'finance.reports.read');
$$;

-- ---------------------------------------------------------------------------
-- 07.05: open my register at a site.
-- ---------------------------------------------------------------------------
create function public.open_cash_session(
  p_organization_id uuid, p_facility_id uuid, p_opening_float_minor bigint, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id,
                       'float', p_opening_float_minor, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(private.clean_label(p_note), '');
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('open_cash_session', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'cash_session.open');
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if p_opening_float_minor is null or p_opening_float_minor < 0 or p_opening_float_minor > 1000000000000 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from public.cash_sessions s where s.organization_id = p_organization_id
             and s.facility_id = p_facility_id and s.cashier_id = v_user and s.status = 'open') then
    raise exception 'SESSION_ALREADY_OPEN';
  end if;
  begin
    insert into public.cash_sessions (organization_id, facility_id, cashier_id, currency, opening_float_minor, open_note)
      values (p_organization_id, p_facility_id, v_user,
              (select g.default_currency from public.organizations g where g.id = p_organization_id),
              p_opening_float_minor, v_note)
      returning id into v_id;
  exception when unique_violation then
    raise exception 'SESSION_ALREADY_OPEN';
  end;
  perform private.write_audit(p_organization_id, p_facility_id, 'cash_session.open', 'cash_session', v_id,
    jsonb_build_object('opening_float_minor', p_opening_float_minor));
  v_response := private.cash_session_json(v_id, false);
  perform private.idempotency_store('open_cash_session', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- My open register at a site (blind: no expected cash), and my last closed one there.
create function public.get_my_cash_session(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_open uuid;
  v_last uuid;
begin
  perform private.require_permission(p_organization_id, 'cash_session.open');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select s.id into v_open from public.cash_sessions s where s.organization_id = p_organization_id
    and s.facility_id = p_facility_id and s.cashier_id = v_user and s.status = 'open';
  select s.id into v_last from public.cash_sessions s where s.organization_id = p_organization_id
    and s.facility_id = p_facility_id and s.cashier_id = v_user and s.status <> 'open'
    order by s.closed_at desc limit 1;
  return jsonb_build_object(
    'open', case when v_open is not null then private.cash_session_json(v_open, false) end,
    'last', case when v_last is not null then private.cash_session_json(v_last, true) end);
end $$;

-- ---------------------------------------------------------------------------
-- 07.06: close my register with the counted cash.
-- ---------------------------------------------------------------------------
create function public.close_cash_session(
  p_organization_id uuid, p_session_id uuid, p_row_version integer, p_counted_minor bigint, p_note text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'session', p_session_id, 'version', p_row_version,
                       'counted', p_counted_minor, 'note', p_note);
  v_existing jsonb;
  v_s public.cash_sessions;
  v_note text := nullif(private.clean_label(p_note), '');
  v_now timestamptz := now();
  v_figures jsonb;
  v_expected bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('close_cash_session', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'cash_session.close');
  select * into v_s from public.cash_sessions s
    where s.organization_id = p_organization_id and s.id = p_session_id and s.cashier_id = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_s.facility_id);
  if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_s.status <> 'open' then raise exception 'INVALID_TRANSITION'; end if;
  if p_counted_minor is null or p_counted_minor < 0 or p_counted_minor > 1000000000000 then
    raise exception 'INVALID_AMOUNT';
  end if;
  v_figures := private.cash_figures(v_s.id, v_now);
  v_expected := (v_figures ->> 'expected_minor')::bigint;
  if p_counted_minor <> v_expected and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  update public.cash_sessions s set status = 'closed', closed_at = v_now, counted_minor = p_counted_minor,
      cash_in_minor = (v_figures ->> 'cash_in_minor')::bigint, cash_out_minor = (v_figures ->> 'cash_out_minor')::bigint,
      expected_minor = v_expected, close_note = v_note, row_version = s.row_version + 1
    where s.id = v_s.id;
  perform private.write_audit(p_organization_id, v_s.facility_id, 'cash_session.close', 'cash_session', v_s.id,
    jsonb_build_object('expected_minor', v_expected, 'counted_minor', p_counted_minor,
      'difference_minor', p_counted_minor - v_expected));
  v_response := private.cash_session_json(v_s.id, true);
  perform private.idempotency_store('close_cash_session', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Lists and one register. A cashier sees only their own (rule 5).
-- ---------------------------------------------------------------------------
create function public.list_cash_sessions(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_all boolean := private.can_oversee_cash(p_organization_id);
  v_rows jsonb;
begin
  if not v_all then perform private.require_permission(p_organization_id, 'cash_session.open'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  select coalesce(jsonb_agg(private.cash_session_json(x.id, v_all) order by x.opened_at desc), '[]'::jsonb) into v_rows
  from (
    select s.id, s.opened_at from public.cash_sessions s
    join public.facilities f on f.id = s.facility_id
    where s.organization_id = p_organization_id
      and (p_facility_id is null or s.facility_id = p_facility_id)
      and (v_all or s.cashier_id = v_user)
      and app.can_access_facility(p_organization_id, s.facility_id)
      and (s.status = 'open' or (s.opened_at at time zone f.timezone)::date between p_from and p_to)
    order by s.opened_at desc limit 500
  ) x;
  return jsonb_build_object('currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'sessions', v_rows);
end $$;

create function public.get_cash_session(p_organization_id uuid, p_session_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_s public.cash_sessions;
  v_full boolean;
  v_until timestamptz;
begin
  select * into v_s from public.cash_sessions s where s.organization_id = p_organization_id and s.id = p_session_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if private.can_oversee_cash(p_organization_id) and app.can_access_facility(p_organization_id, v_s.facility_id) then
    v_full := true;
  elsif v_s.cashier_id = v_user and app.has_permission(p_organization_id, 'cash_session.open') then
    v_full := v_s.status <> 'open';
  else
    raise exception 'NOT_FOUND';
  end if;
  v_until := coalesce(v_s.closed_at, now());
  return private.cash_session_json(v_s.id, v_full) || jsonb_build_object(
    'can_reconcile', v_s.status = 'closed' and v_s.cashier_id <> v_user
                     and app.has_permission(p_organization_id, 'cash_session.reconcile'),
    -- Receipt numbers and amounts only, no patient (rule 7).
    'receipt_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', rc.id, 'receipt_number', rc.receipt_number,
          'received_at', rc.received_at, 'total_minor', rc.total_minor,
          'cash_minor', coalesce((select sum(p.amount_minor) from public.payments p
                                  where p.receipt_id = rc.id and p.method = 'cash'), 0),
          'reversed', rr.id is not null, 'reversed_after_close', rr.reversed_at > v_until)
        order by rc.received_at), '[]'::jsonb)
      from public.receipts rc left join public.receipt_reversals rr on rr.receipt_id = rc.id
      where rc.cash_session_id = v_s.id) end,
    'refund_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'amount_minor', x.amount_minor, 'refunded_at', x.refunded_at,
          'invoice_number', (select i.invoice_number from public.invoices i where i.id = x.invoice_id))
        order by x.refunded_at), '[]'::jsonb)
      from public.refunds x where x.cash_session_id = v_s.id) end);
end $$;

-- ---------------------------------------------------------------------------
-- 07.07: the owner checks a closed register, and accepts its shortfall or surplus with a note.
-- ---------------------------------------------------------------------------
create function public.reconcile_cash_session(
  p_organization_id uuid, p_session_id uuid, p_row_version integer, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'session', p_session_id, 'version', p_row_version,
                       'note', p_note);
  v_existing jsonb;
  v_s public.cash_sessions;
  v_note text := nullif(private.clean_label(p_note), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('reconcile_cash_session', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'cash_session.reconcile');
  select * into v_s from public.cash_sessions s where s.organization_id = p_organization_id and s.id = p_session_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_s.facility_id);
  if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_s.status <> 'closed' then raise exception 'INVALID_TRANSITION'; end if;
  -- docs/04 §4 rule 2: never the cashier of the register.
  if v_s.cashier_id = v_user then raise exception 'SELF_APPROVAL'; end if;
  if v_s.difference_minor <> 0 and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  update public.cash_sessions s set status = 'reconciled', reconciled_at = now(), reconciled_by = v_user,
      reconcile_note = v_note, row_version = s.row_version + 1
    where s.id = v_s.id;
  perform private.write_audit(p_organization_id, v_s.facility_id, 'cash_session.reconcile', 'cash_session', v_s.id,
    jsonb_build_object('difference_minor', v_s.difference_minor));
  v_response := public.get_cash_session(p_organization_id, v_s.id);
  perform private.idempotency_store('reconcile_cash_session', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 07.08: shortfalls and surpluses per cashier, registers left open, cash taken outside a register.
-- ---------------------------------------------------------------------------
-- Registers closed in a period (facility time), at sites the caller can access.
create function private.closed_cash_sessions(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns setof public.cash_sessions
language sql stable set search_path = '' as $$
  select s.* from public.cash_sessions s join public.facilities f on f.id = s.facility_id
  where s.organization_id = p_organization_id and s.status <> 'open'
    and (p_facility_id is null or s.facility_id = p_facility_id)
    and app.can_access_facility(p_organization_id, s.facility_id)
    and (s.closed_at at time zone f.timezone)::date between p_from and p_to;
$$;

create function public.cash_discrepancies(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_cashiers jsonb;
  v_differences jsonb;
  v_left_open jsonb;
  v_outside jsonb;
begin
  perform private.require_user();
  if not private.can_oversee_cash(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null
     and not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;

  select coalesce(jsonb_agg(x order by x ->> 'cashier_name'), '[]'::jsonb) into v_cashiers from (
    select jsonb_build_object('cashier_name', (select pr.full_name from public.profiles pr where pr.id = c.cashier_id),
      'sessions', count(*),
      'with_difference', count(*) filter (where c.difference_minor <> 0),
      'short_minor', coalesce(-sum(c.difference_minor) filter (where c.difference_minor < 0), 0),
      'over_minor', coalesce(sum(c.difference_minor) filter (where c.difference_minor > 0), 0),
      'to_check', count(*) filter (where c.status = 'closed')) as x
    from private.closed_cash_sessions(p_organization_id, p_facility_id, p_from, p_to) c group by c.cashier_id
  ) r;

  select coalesce(jsonb_agg(private.cash_session_json(c.id, true) order by c.closed_at desc), '[]'::jsonb)
    into v_differences from private.closed_cash_sessions(p_organization_id, p_facility_id, p_from, p_to) c where c.difference_minor <> 0;

  select coalesce(jsonb_agg(private.cash_session_json(s.id, true) order by s.opened_at), '[]'::jsonb) into v_left_open
    from public.cash_sessions s
    where s.organization_id = p_organization_id and s.status = 'open' and s.opened_at < now() - interval '24 hours'
      and (p_facility_id is null or s.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, s.facility_id);

  -- Cash receipts with no register, from the day the site first used registers.
  select coalesce(jsonb_agg(x order by x ->> 'received_at' desc), '[]'::jsonb) into v_outside from (
    select jsonb_build_object('id', rc.id, 'receipt_number', rc.receipt_number, 'received_at', rc.received_at,
      'site_name', f.name, 'timezone', f.timezone,
      'received_by_name', (select pr.full_name from public.profiles pr where pr.id = rc.received_by),
      'cash_minor', (select sum(p.amount_minor) from public.payments p where p.receipt_id = rc.id and p.method = 'cash'),
      'reversed', exists (select 1 from public.receipt_reversals rr where rr.receipt_id = rc.id)) as x
    from public.receipts rc join public.facilities f on f.id = rc.facility_id
    where rc.organization_id = p_organization_id and rc.cash_session_id is null
      and (p_facility_id is null or rc.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, rc.facility_id)
      and (rc.received_at at time zone f.timezone)::date between p_from and p_to
      and exists (select 1 from public.payments p where p.receipt_id = rc.id and p.method = 'cash')
      and rc.received_at >= (select min(s.opened_at) from public.cash_sessions s where s.facility_id = rc.facility_id)
    limit 500
  ) o;

  return jsonb_build_object('currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'cashiers', v_cashiers, 'differences', v_differences, 'left_open', v_left_open, 'outside', v_outside);
end $$;

revoke execute on function public.open_cash_session, public.get_my_cash_session, public.close_cash_session,
  public.list_cash_sessions, public.get_cash_session, public.reconcile_cash_session, public.cash_discrepancies
  from public, anon;
grant execute on function public.open_cash_session, public.get_my_cash_session, public.close_cash_session,
  public.list_cash_sessions, public.get_cash_session, public.reconcile_cash_session, public.cash_discrepancies
  to authenticated;
revoke execute on function private.protect_cash_session, private.attach_receipt_to_session,
  private.attach_refund_to_session, private.cash_figures, private.cash_session_json, private.can_oversee_cash,
  private.closed_cash_sessions from public;
