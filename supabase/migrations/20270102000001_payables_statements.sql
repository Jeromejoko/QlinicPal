-- Finance group 17: receivables (07.09), payables (07.10), supplier payments (07.11), statement (07.12), cash flow (07.13),
-- export (07.14). Spec: docs/feature-specs/07.09-07.14-payables-statements-export.md. Needs human review (financial logic).

alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket', 'lab_order', 'specimen', 'expense', 'supplier_bill'));
alter table public.journal_entries drop constraint journal_entries_kind_check;
alter table public.journal_entries add constraint journal_entries_kind_check
  check (kind in ('payment', 'refund', 'reversal', 'expense', 'supplier_payment'));

-- ---------------------------------------------------------------------------
-- Suppliers, their bills and payments.
-- ---------------------------------------------------------------------------
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 120),
  phone text check (char_length(phone) <= 30),
  note text check (char_length(note) <= 300),
  archived boolean not null default false,
  row_version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index suppliers_name on public.suppliers (organization_id, lower(name));

create table public.supplier_bills (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  bill_number text not null,
  supplier_id uuid not null,
  supplier_reference text check (char_length(supplier_reference) <= 60),
  category_id uuid not null,
  description text not null check (char_length(description) between 3 and 300),
  amount_minor bigint not null check (amount_minor > 0),
  paid_minor bigint not null default 0 check (paid_minor >= 0),
  currency char(3) not null,
  bill_date date not null,
  due_date date not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled', 'partially_paid', 'paid')),
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, bill_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, supplier_id) references public.suppliers (organization_id, id),
  foreign key (organization_id, category_id) references public.expense_categories (organization_id, id),
  check (due_date >= bill_date),
  check (paid_minor <= amount_minor),
  check ((status = 'paid') = (paid_minor = amount_minor)),
  check (status in ('partially_paid', 'paid') or paid_minor = 0)
);
create index supplier_bills_org_requested on public.supplier_bills (organization_id, requested_at desc);

create table public.supplier_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  bill_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  method text not null check (method in ('cash', 'mobile_money', 'card', 'bank_transfer')),
  provider text check (provider in ('mtn', 'orange', 'other')),
  reference text check (char_length(reference) between 3 and 60),
  paid_by uuid not null references public.profiles (id),
  paid_at timestamptz not null default now(),
  cash_session_id uuid,
  unique (organization_id, id),
  foreign key (organization_id, bill_id) references public.supplier_bills (organization_id, id),
  foreign key (organization_id, cash_session_id) references public.cash_sessions (organization_id, id),
  check ((method = 'mobile_money') = (provider is not null)),
  check (method not in ('mobile_money', 'bank_transfer') or reference is not null),
  check (cash_session_id is null or method = 'cash')
);
create index supplier_payments_bill on public.supplier_payments (bill_id);
create index supplier_payments_cash_session on public.supplier_payments (cash_session_id) where cash_session_id is not null;

create trigger supplier_payments_append_only before update or delete on public.supplier_payments
  for each row execute function private.forbid_change();
alter table public.suppliers enable row level security;
alter table public.supplier_bills enable row level security;
alter table public.supplier_payments enable row level security;
revoke all on public.suppliers, public.supplier_bills, public.supplier_payments from anon, authenticated;

-- What was recorded never changes; the status only moves forward; what was paid only grows.
create function private.protect_supplier_bill() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'IMMUTABLE_RECORD'; end if;
  if new.organization_id <> old.organization_id or new.facility_id <> old.facility_id or new.bill_number <> old.bill_number
     or new.supplier_id <> old.supplier_id or new.supplier_reference is distinct from old.supplier_reference
     or new.category_id <> old.category_id or new.description <> old.description or new.amount_minor <> old.amount_minor
     or new.currency <> old.currency or new.bill_date <> old.bill_date or new.due_date <> old.due_date
     or new.requested_by <> old.requested_by or new.requested_at <> old.requested_at or new.paid_minor < old.paid_minor then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if not ((old.status = 'pending' and new.status in ('approved', 'rejected', 'cancelled'))
          or (old.status in ('approved', 'partially_paid') and new.status in ('partially_paid', 'paid'))) then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  return new;
end $$;
create trigger supplier_bills_protect before update or delete on public.supplier_bills
  for each row execute function private.protect_supplier_bill();

-- A supplier payment: debit expenses (the bill's category), credit its method.
create function private.post_supplier_payment(p_payment_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_p public.supplier_payments;
  v_b public.supplier_bills;
begin
  select * into v_p from public.supplier_payments p where p.id = p_payment_id;
  select * into v_b from public.supplier_bills b where b.id = v_p.bill_id;
  perform private.post_journal(v_b.organization_id, v_b.facility_id, 'supplier_payment', v_p.id, v_b.bill_number, v_p.currency,
    v_p.paid_at, v_p.cash_session_id, v_p.paid_by,
    jsonb_build_array(jsonb_build_object('account', 'expenses', 'debit', v_p.amount_minor, 'category_id', v_b.category_id),
                      jsonb_build_object('account', v_p.method, 'credit', v_p.amount_minor)));
end $$;

-- ---------------------------------------------------------------------------
-- Supplier commands.
-- ---------------------------------------------------------------------------
create function private.require_any_finance(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not (app.has_permission(p_organization_id, 'expense.create') or app.has_permission(p_organization_id, 'expense.approve')
          or app.has_permission(p_organization_id, 'finance.reports.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
end $$;

create function private.supplier_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'name', s.name, 'phone', s.phone, 'note', s.note, 'archived', s.archived,
    'row_version', s.row_version)
  from public.suppliers s where s.id = p_id;
$$;

create function public.list_suppliers(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_any_finance(p_organization_id);
  return coalesce((select jsonb_agg(private.supplier_json(s.id) order by s.archived, lower(s.name))
                   from public.suppliers s where s.organization_id = p_organization_id), '[]'::jsonb);
end $$;

create function public.save_supplier(
  p_organization_id uuid, p_supplier_id uuid, p_row_version integer, p_name text, p_phone text, p_note text, p_archived boolean,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'supplier', p_supplier_id, 'version', p_row_version,
                       'name', p_name, 'phone', p_phone, 'note', p_note, 'archived', p_archived);
  v_existing jsonb;
  v_name text := private.clean_label(p_name);
  v_phone text := nullif(private.clean_label(p_phone), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_s public.suppliers;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_supplier', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  if char_length(v_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  if char_length(coalesce(v_phone, '')) > 30 or char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from public.suppliers s where s.organization_id = p_organization_id and lower(s.name) = lower(v_name)
             and s.id is distinct from p_supplier_id) then
    raise exception 'SUPPLIER_TAKEN';
  end if;
  if p_supplier_id is null then
    insert into public.suppliers (organization_id, name, phone, note) values (p_organization_id, v_name, v_phone, v_note)
      returning id into v_id;
  else
    select * into v_s from public.suppliers s where s.organization_id = p_organization_id and s.id = p_supplier_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    update public.suppliers s set name = v_name, phone = v_phone, note = v_note, archived = coalesce(p_archived, false),
        row_version = s.row_version + 1
      where s.id = p_supplier_id;
    v_id := p_supplier_id;
  end if;
  perform private.write_audit(p_organization_id, null, 'supplier.save', 'supplier', v_id,
    jsonb_build_object('name', v_name, 'archived', coalesce(p_archived, false)));
  v_response := private.supplier_json(v_id);
  perform private.idempotency_store('save_supplier', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function private.bill_json(p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_b public.supplier_bills;
  v_user uuid := auth.uid();
  v_site boolean;
begin
  select * into v_b from public.supplier_bills b where b.id = p_id;
  v_site := app.can_access_facility(v_b.organization_id, v_b.facility_id);
  return jsonb_build_object('id', v_b.id, 'bill_number', v_b.bill_number, 'facility_id', v_b.facility_id,
    'site_name', (select f.name from public.facilities f where f.id = v_b.facility_id),
    'timezone', (select f.timezone from public.facilities f where f.id = v_b.facility_id),
    'supplier_id', v_b.supplier_id, 'supplier_name', (select s.name from public.suppliers s where s.id = v_b.supplier_id),
    'supplier_reference', v_b.supplier_reference, 'category_id', v_b.category_id,
    'category_name', (select c.name from public.expense_categories c where c.id = v_b.category_id),
    'description', v_b.description, 'amount_minor', v_b.amount_minor, 'paid_minor', v_b.paid_minor,
    'due_minor', v_b.amount_minor - v_b.paid_minor, 'currency', v_b.currency, 'bill_date', v_b.bill_date,
    'due_date', v_b.due_date, 'status', v_b.status, 'mine', v_b.requested_by = v_user,
    'requested_by_name', (select pr.full_name from public.profiles pr where pr.id = v_b.requested_by),
    'requested_at', v_b.requested_at,
    'decided_by_name', (select pr.full_name from public.profiles pr where pr.id = v_b.decided_by),
    'decided_at', v_b.decided_at, 'decision_note', v_b.decision_note, 'row_version', v_b.row_version,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'amount_minor', p.amount_minor, 'method', p.method,
        'reference', p.reference, 'paid_at', p.paid_at, 'in_register', p.cash_session_id is not null,
        'paid_by_name', (select pr.full_name from public.profiles pr where pr.id = p.paid_by)) order by p.paid_at)
      from public.supplier_payments p where p.bill_id = v_b.id), '[]'::jsonb),
    'can_decide', v_b.status = 'pending' and v_site and v_b.requested_by <> v_user
                  and app.has_permission(v_b.organization_id, 'expense.approve'),
    'can_pay', v_b.status in ('approved', 'partially_paid') and v_site and app.has_permission(v_b.organization_id, 'expense.create'),
    'can_cancel', v_b.status = 'pending' and v_b.requested_by = v_user);
end $$;

create function private.bill_audit(p_id uuid, p_action text, p_amount bigint default null) returns void
language plpgsql set search_path = '' as $$
declare
  v_b public.supplier_bills;
begin
  select * into v_b from public.supplier_bills b where b.id = p_id;
  perform private.write_audit(v_b.organization_id, v_b.facility_id, p_action, 'supplier_bill', v_b.id,
    jsonb_build_object('bill_number', v_b.bill_number, 'amount_minor', coalesce(p_amount, v_b.amount_minor)));
end $$;

create function public.create_supplier_bill(
  p_organization_id uuid, p_facility_id uuid, p_supplier_id uuid, p_supplier_reference text, p_category_id uuid,
  p_description text, p_amount_minor bigint, p_bill_date date, p_due_date date, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'supplier', p_supplier_id,
                       'reference', p_supplier_reference, 'category', p_category_id, 'description', p_description,
                       'amount', p_amount_minor, 'bill_date', p_bill_date, 'due_date', p_due_date);
  v_existing jsonb;
  v_description text := private.clean_label(p_description);
  v_reference text := nullif(private.clean_label(p_supplier_reference), '');
  v_today date;
  v_code text;
  v_year text;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_supplier_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  select f.code, (now() at time zone f.timezone)::date, to_char(now() at time zone f.timezone, 'YYYY')
    into v_code, v_today, v_year
    from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not exists (select 1 from public.suppliers s where s.organization_id = p_organization_id and s.id = p_supplier_id
                 and not s.archived) then
    raise exception 'SUPPLIER_UNAVAILABLE';
  end if;
  if not exists (select 1 from public.expense_categories c where c.organization_id = p_organization_id
                 and c.id = p_category_id and not c.archived) then
    raise exception 'CATEGORY_UNAVAILABLE';
  end if;
  if char_length(v_description) not between 3 and 300 or char_length(coalesce(v_reference, '')) > 60 then
    raise exception 'INVALID_REQUEST';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 or p_amount_minor > 1000000000000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_bill_date is null or p_due_date is null or p_bill_date > v_today or p_bill_date < v_today - 366
     or p_due_date < p_bill_date or p_due_date > p_bill_date + 366 then
    raise exception 'INVALID_DATE';
  end if;
  insert into public.supplier_bills (organization_id, facility_id, bill_number, supplier_id, supplier_reference, category_id,
      description, amount_minor, currency, bill_date, due_date, requested_by)
    values (p_organization_id, p_facility_id,
            v_code || '-BIL-' || v_year || '-'
              || lpad(private.next_number(p_organization_id, p_facility_id, 'supplier_bill', v_year)::text, 6, '0'),
            p_supplier_id, v_reference, p_category_id, v_description, p_amount_minor,
            (select g.default_currency from public.organizations g where g.id = p_organization_id),
            p_bill_date, p_due_date, v_user)
    returning id into v_id;
  perform private.bill_audit(v_id, 'supplier_bill.create');
  v_response := private.bill_json(v_id);
  perform private.idempotency_store('create_supplier_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.decide_supplier_bill(
  p_organization_id uuid, p_bill_id uuid, p_row_version integer, p_approve boolean, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'bill', p_bill_id, 'version', p_row_version,
                       'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(private.clean_label(p_note), '');
  v_b public.supplier_bills;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_supplier_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.approve');
  if p_approve is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_b from public.supplier_bills b where b.organization_id = p_organization_id and b.id = p_bill_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_b.facility_id);
  if v_b.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_b.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if v_b.requested_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  if not p_approve and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  update public.supplier_bills b set status = case when p_approve then 'approved' else 'rejected' end, decided_by = v_user,
      decided_at = now(), decision_note = v_note, row_version = b.row_version + 1
    where b.id = v_b.id;
  perform private.bill_audit(v_b.id, case when p_approve then 'supplier_bill.approve' else 'supplier_bill.reject' end);
  v_response := private.bill_json(v_b.id);
  perform private.idempotency_store('decide_supplier_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.cancel_supplier_bill(p_organization_id uuid, p_bill_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'bill', p_bill_id, 'version', p_row_version);
  v_existing jsonb;
  v_b public.supplier_bills;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_supplier_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_b from public.supplier_bills b
    where b.organization_id = p_organization_id and b.id = p_bill_id and b.requested_by = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_b.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_b.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  update public.supplier_bills b set status = 'cancelled', row_version = b.row_version + 1 where b.id = v_b.id;
  perform private.bill_audit(v_b.id, 'supplier_bill.cancel');
  v_response := private.bill_json(v_b.id);
  perform private.idempotency_store('cancel_supplier_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.pay_supplier_bill(
  p_organization_id uuid, p_bill_id uuid, p_row_version integer, p_amount_minor bigint, p_method text, p_provider text,
  p_reference text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'bill', p_bill_id, 'version', p_row_version,
                       'amount', p_amount_minor, 'method', p_method, 'provider', p_provider, 'reference', p_reference);
  v_existing jsonb;
  v_provider text := nullif(btrim(coalesce(p_provider, '')), '');
  v_reference text := nullif(btrim(coalesce(p_reference, '')), '');
  v_b public.supplier_bills;
  v_session uuid;
  v_payment uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('pay_supplier_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  select * into v_b from public.supplier_bills b where b.organization_id = p_organization_id and b.id = p_bill_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_b.facility_id);
  if v_b.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_b.status not in ('approved', 'partially_paid') then raise exception 'INVALID_TRANSITION'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  if p_amount_minor > v_b.amount_minor - v_b.paid_minor then raise exception 'AMOUNT_TOO_HIGH'; end if;
  if p_method is null or p_method not in ('cash', 'mobile_money', 'card', 'bank_transfer') then raise exception 'INVALID_PAYMENT'; end if;
  if p_method = 'mobile_money' and (v_provider is null or v_provider not in ('mtn', 'orange', 'other')) then
    raise exception 'PROVIDER_REQUIRED';
  end if;
  if p_method in ('mobile_money', 'bank_transfer') and v_reference is null then raise exception 'REFERENCE_REQUIRED'; end if;
  if v_reference is not null and char_length(v_reference) not between 3 and 60 then raise exception 'INVALID_REFERENCE'; end if;
  if p_method = 'cash' then
    select s.id into v_session from public.cash_sessions s
      where s.organization_id = p_organization_id and s.facility_id = v_b.facility_id and s.cashier_id = v_user
        and s.status = 'open'
      for share;
  end if;
  insert into public.supplier_payments (organization_id, bill_id, amount_minor, currency, method, provider, reference, paid_by,
      cash_session_id)
    values (p_organization_id, v_b.id, p_amount_minor, v_b.currency, p_method,
            case when p_method = 'mobile_money' then v_provider end, v_reference, v_user, v_session)
    returning id into v_payment;
  update public.supplier_bills b set paid_minor = b.paid_minor + p_amount_minor,
      status = case when b.paid_minor + p_amount_minor = b.amount_minor then 'paid' else 'partially_paid' end,
      row_version = b.row_version + 1
    where b.id = v_b.id;
  perform private.post_supplier_payment(v_payment);
  perform private.bill_audit(v_b.id, 'supplier_bill.pay', p_amount_minor);
  v_response := private.bill_json(v_b.id);
  perform private.idempotency_store('pay_supplier_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Same visibility as expenses: open bills always; the others by the day they were recorded.
create function public.list_supplier_bills(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_all boolean := app.has_permission(p_organization_id, 'expense.approve')
                   or app.has_permission(p_organization_id, 'finance.reports.read');
begin
  if not v_all then perform private.require_permission(p_organization_id, 'expense.create'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'bills', coalesce((
      select jsonb_agg(private.bill_json(x.id) order by x.requested_at desc) from (
        select b.id, b.requested_at from public.supplier_bills b join public.facilities f on f.id = b.facility_id
        where b.organization_id = p_organization_id
          and (p_facility_id is null or b.facility_id = p_facility_id)
          and app.can_access_facility(p_organization_id, b.facility_id)
          and (v_all or b.requested_by = v_user or b.status in ('approved', 'partially_paid'))
          and (b.status in ('pending', 'approved', 'partially_paid')
               or (b.requested_at at time zone f.timezone)::date between p_from and p_to)
        order by b.requested_at desc limit 500) x), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Reports (finance.reports.read). Shared checks.
-- ---------------------------------------------------------------------------
create function private.require_report(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'finance.reports.read');
  if p_from is not null and (p_to is null or p_to < p_from or p_to - p_from > 366) then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null
     and not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
end $$;

-- 07.09: what patients still owe, by age since the bill was issued. Numbers only, no names.
create function public.accounts_receivable(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rows jsonb;
begin
  perform private.require_report(p_organization_id, p_facility_id, null, null);
  with open as (
    select i.id, i.invoice_number, i.issued_at, i.total_minor, i.paid_minor, i.total_minor - i.paid_minor as due,
      p.patient_number, f.name as site_name, f.timezone,
      ((now() at time zone f.timezone)::date - (i.issued_at at time zone f.timezone)::date) as days
    from public.invoices i join public.patients p on p.id = i.patient_id join public.facilities f on f.id = i.facility_id
    where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid')
      and (p_facility_id is null or i.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, i.facility_id)
  )
  select jsonb_build_object(
    'buckets', jsonb_build_object(
      'd0_30', coalesce(sum(due) filter (where days <= 30), 0),
      'd31_60', coalesce(sum(due) filter (where days between 31 and 60), 0),
      'd61_90', coalesce(sum(due) filter (where days between 61 and 90), 0),
      'd90_plus', coalesce(sum(due) filter (where days > 90), 0)),
    'total_minor', coalesce(sum(due), 0), 'count', count(*),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'invoice_number', o.invoice_number,
        'patient_number', o.patient_number, 'issued_at', o.issued_at, 'site_name', o.site_name, 'timezone', o.timezone,
        'total_minor', o.total_minor, 'paid_minor', o.paid_minor, 'due_minor', o.due, 'days', o.days)
        order by o.days desc, o.invoice_number) from (select * from open order by days desc, invoice_number limit 1000) o), '[]'::jsonb))
  into v_rows from open;
  return v_rows || jsonb_build_object('currency',
    (select g.default_currency from public.organizations g where g.id = p_organization_id));
end $$;

-- 07.10: approved supplier bills not fully paid, by days past due; totals per supplier.
create function public.accounts_payable(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_out jsonb;
begin
  perform private.require_report(p_organization_id, p_facility_id, null, null);
  with open as (
    select b.*, b.amount_minor - b.paid_minor as due, s.name as supplier_name,
      ((now() at time zone f.timezone)::date - b.due_date) as late
    from public.supplier_bills b join public.suppliers s on s.id = b.supplier_id join public.facilities f on f.id = b.facility_id
    where b.organization_id = p_organization_id and b.status in ('approved', 'partially_paid')
      and (p_facility_id is null or b.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, b.facility_id)
  )
  select jsonb_build_object(
    'buckets', jsonb_build_object(
      'not_due', coalesce(sum(due) filter (where late <= 0), 0),
      'd1_30', coalesce(sum(due) filter (where late between 1 and 30), 0),
      'd31_60', coalesce(sum(due) filter (where late between 31 and 60), 0),
      'd61_90', coalesce(sum(due) filter (where late between 61 and 90), 0),
      'd90_plus', coalesce(sum(due) filter (where late > 90), 0)),
    'total_minor', coalesce(sum(due), 0), 'count', count(*),
    'suppliers', coalesce((select jsonb_agg(jsonb_build_object('supplier_name', x.supplier_name, 'bills', x.n,
        'due_minor', x.due, 'overdue_minor', x.overdue) order by x.due desc)
      from (select supplier_name, count(*) as n, sum(due) as due, coalesce(sum(due) filter (where late > 0), 0) as overdue
            from open group by supplier_name) x), '[]'::jsonb),
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'bill_number', o.bill_number,
        'supplier_name', o.supplier_name, 'supplier_reference', o.supplier_reference, 'due_date', o.due_date,
        'amount_minor', o.amount_minor, 'paid_minor', o.paid_minor, 'due_minor', o.due, 'late_days', greatest(o.late, 0))
        order by o.due_date, o.bill_number) from open o), '[]'::jsonb))
  into v_out from open;
  return v_out || jsonb_build_object('currency',
    (select g.default_currency from public.organizations g where g.id = p_organization_id));
end $$;

-- Journal lines of a period (facility time), at sites the caller can access.
create function private.period_lines(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns table (entry_id uuid, kind text, day date, account text, debit_minor bigint, credit_minor bigint, category_id uuid)
language sql stable set search_path = '' as $$
  select j.id, j.kind, (j.occurred_at at time zone f.timezone)::date, l.account, l.debit_minor, l.credit_minor, l.category_id
  from public.journal_entries j join public.facilities f on f.id = j.facility_id
  join public.journal_lines l on l.entry_id = j.id
  where j.organization_id = p_organization_id and (p_facility_id is null or j.facility_id = p_facility_id)
    and app.can_access_facility(p_organization_id, j.facility_id)
    and (j.occurred_at at time zone f.timezone)::date between p_from and p_to;
$$;

-- 07.12: revenue and expenses of a period, from the journal (cash basis); billed amounts for information.
create function public.finance_statement(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_received bigint;
  v_reversed bigint;
  v_refunded bigint;
  v_expenses jsonb;
  v_spent bigint;
  v_billed jsonb;
  v_discounts bigint;
begin
  perform private.require_report(p_organization_id, p_facility_id, p_from, p_to);
  if p_from is null then raise exception 'INVALID_DATES'; end if;
  select coalesce(sum(credit_minor) filter (where account = 'patient_revenue'), 0),
         coalesce(sum(debit_minor) filter (where account = 'patient_revenue'), 0),
         coalesce(sum(debit_minor) filter (where account = 'patient_refunds'), 0),
         coalesce(sum(debit_minor) filter (where account = 'expenses'), 0)
    into v_received, v_reversed, v_refunded, v_spent
    from private.period_lines(p_organization_id, p_facility_id, p_from, p_to);
  select coalesce(jsonb_agg(jsonb_build_object('category_name', c.name, 'amount_minor', x.total) order by x.total desc), '[]'::jsonb)
    into v_expenses
    from (select category_id, sum(debit_minor) as total from private.period_lines(p_organization_id, p_facility_id, p_from, p_to)
          where account = 'expenses' group by category_id) x
    left join public.expense_categories c on c.id = x.category_id;
  select coalesce(jsonb_agg(jsonb_build_object('category', x.category, 'amount_minor', x.total) order by x.total desc), '[]'::jsonb)
    into v_billed
    from (select s.category, sum(it.line_total_minor) as total
          from public.invoices i join public.facilities f on f.id = i.facility_id
          join public.invoice_items it on it.invoice_id = i.id join public.services s on s.id = it.service_id
          where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid', 'paid')
            and (p_facility_id is null or i.facility_id = p_facility_id)
            and app.can_access_facility(p_organization_id, i.facility_id)
            and (i.issued_at at time zone f.timezone)::date between p_from and p_to
          group by s.category) x;
  select coalesce(sum(i.discount_minor), 0) into v_discounts
    from public.invoices i join public.facilities f on f.id = i.facility_id
    where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid', 'paid')
      and (p_facility_id is null or i.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, i.facility_id)
      and (i.issued_at at time zone f.timezone)::date between p_from and p_to;
  return jsonb_build_object('currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'from', p_from, 'to', p_to,
    'received_minor', v_received, 'reversed_minor', v_reversed, 'refunded_minor', v_refunded,
    'net_revenue_minor', v_received - v_reversed - v_refunded,
    'expenses', v_expenses, 'expenses_minor', v_spent,
    'result_minor', v_received - v_reversed - v_refunded - v_spent,
    'billed', v_billed, 'discounts_minor', v_discounts);
end $$;

-- 07.13: money in and out per day (period up to 62 days) or per month, per method and in all.
create function public.cash_flow(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_grain text;
begin
  perform private.require_report(p_organization_id, p_facility_id, p_from, p_to);
  if p_from is null then raise exception 'INVALID_DATES'; end if;
  v_grain := case when p_to - p_from <= 61 then 'day' else 'month' end;
  return jsonb_build_object('currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'grain', v_grain,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('period', x.period, 'in_minor', x.in_total, 'out_minor', x.out_total,
          'net_minor', x.in_total - x.out_total,
          'running_minor', x.running,
          'methods', x.methods) order by x.period)
      from (select y.*, sum(y.in_total - y.out_total) over (order by y.period) as running from (
        select m.period, sum(m.in_total) as in_total, sum(m.out_total) as out_total,
          jsonb_object_agg(m.account, jsonb_build_object('in_minor', m.in_total, 'out_minor', m.out_total)) as methods
        from (
          select case when v_grain = 'day' then day else date_trunc('month', day)::date end as period, account,
            sum(debit_minor) as in_total, sum(credit_minor) as out_total
          from private.period_lines(p_organization_id, p_facility_id, p_from, p_to)
          where account in ('cash', 'mobile_money', 'card', 'bank_transfer')
          group by 1, 2) m
        group by m.period) y) x), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 07.14: export (data.export). Rows as arrays, the header first; audited with the kind and the count.
-- ---------------------------------------------------------------------------
create function public.export_finance(p_organization_id uuid, p_kind text, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rows jsonb;
  v_columns text[];
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'data.export');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null
     and not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  if p_kind = 'transactions' then
    v_columns := array['date', 'site', 'type', 'reference', 'account', 'category', 'debit', 'credit'];
    select coalesce(jsonb_agg(jsonb_build_array(to_char(j.occurred_at at time zone f.timezone, 'YYYY-MM-DD HH24:MI'), f.name,
        j.kind, j.reference, l.account, c.name, l.debit_minor, l.credit_minor) order by j.occurred_at, j.id, l.debit_minor desc), '[]'::jsonb)
      into v_rows
      from public.journal_entries j join public.facilities f on f.id = j.facility_id
      join public.journal_lines l on l.entry_id = j.id left join public.expense_categories c on c.id = l.category_id
      where j.organization_id = p_organization_id and (p_facility_id is null or j.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, j.facility_id)
        and (j.occurred_at at time zone f.timezone)::date between p_from and p_to;
  elsif p_kind = 'expenses' then
    v_columns := array['number', 'site', 'category', 'description', 'paid_to', 'spent_on', 'amount', 'status', 'paid_at', 'method'];
    select coalesce(jsonb_agg(jsonb_build_array(e.expense_number, f.name, c.name, e.description, e.payee, e.spent_on,
        e.amount_minor, e.status, to_char(e.paid_at at time zone f.timezone, 'YYYY-MM-DD HH24:MI'), e.method)
        order by e.requested_at), '[]'::jsonb)
      into v_rows
      from public.expenses e join public.facilities f on f.id = e.facility_id join public.expense_categories c on c.id = e.category_id
      where e.organization_id = p_organization_id and (p_facility_id is null or e.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, e.facility_id)
        and (e.requested_at at time zone f.timezone)::date between p_from and p_to;
  elsif p_kind = 'supplier_bills' then
    v_columns := array['number', 'site', 'supplier', 'supplier_reference', 'category', 'description', 'bill_date', 'due_date',
                       'amount', 'paid', 'status'];
    select coalesce(jsonb_agg(jsonb_build_array(b.bill_number, f.name, s.name, b.supplier_reference, c.name, b.description,
        b.bill_date, b.due_date, b.amount_minor, b.paid_minor, b.status) order by b.requested_at), '[]'::jsonb)
      into v_rows
      from public.supplier_bills b join public.facilities f on f.id = b.facility_id join public.suppliers s on s.id = b.supplier_id
      join public.expense_categories c on c.id = b.category_id
      where b.organization_id = p_organization_id and (p_facility_id is null or b.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, b.facility_id)
        and (b.requested_at at time zone f.timezone)::date between p_from and p_to;
  elsif p_kind = 'receivables' then
    -- Bills issued in the period and still owed today. Numbers only.
    v_columns := array['invoice', 'patient_number', 'site', 'issued_on', 'total', 'paid', 'due'];
    select coalesce(jsonb_agg(jsonb_build_array(i.invoice_number, p.patient_number, f.name,
        (i.issued_at at time zone f.timezone)::date, i.total_minor, i.paid_minor, i.total_minor - i.paid_minor)
        order by i.issued_at), '[]'::jsonb)
      into v_rows
      from public.invoices i join public.patients p on p.id = i.patient_id join public.facilities f on f.id = i.facility_id
      where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid')
        and (p_facility_id is null or i.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, i.facility_id)
        and (i.issued_at at time zone f.timezone)::date between p_from and p_to;
  else
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.write_audit(p_organization_id, p_facility_id, 'finance.export', 'organization', p_organization_id,
    jsonb_build_object('kind', p_kind, 'rows', jsonb_array_length(v_rows), 'from', p_from, 'to', p_to));
  return jsonb_build_object('kind', p_kind, 'currency',
    (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'columns', to_jsonb(v_columns), 'rows', v_rows);
end $$;

-- ---------------------------------------------------------------------------
-- Registers: cash supplier payments leave the drawer (replaces 20270101000001).
-- ---------------------------------------------------------------------------
create or replace function private.cash_figures(p_session_id uuid, p_until timestamptz) returns jsonb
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
                where x.cash_session_id = p_session_id and x.refunded_at <= p_until), 0) as refunded,
      coalesce((select sum(e.amount_minor) from public.expenses e
                where e.cash_session_id = p_session_id and e.paid_at <= p_until), 0)
      + coalesce((select sum(sp.amount_minor) from public.supplier_payments sp
                  where sp.cash_session_id = p_session_id and sp.paid_at <= p_until), 0) as spent
  )
  select jsonb_build_object(
    'receipts', (select count(*) from r),
    'cash_in_minor', f.cash_in,
    'reversed_minor', f.reversed,
    'refunded_minor', f.refunded,
    'expenses_minor', f.spent,
    'cash_out_minor', f.reversed + f.refunded + f.spent,
    'expected_minor', s.opening_float_minor + f.cash_in - f.reversed - f.refunded - f.spent,
    'other_methods', (
      select coalesce(jsonb_object_agg(m.method, m.total), '{}'::jsonb) from (
        select p.method, sum(p.amount_minor) as total from public.payments p
        join public.receipts rc on rc.id = p.receipt_id
        where rc.cash_session_id = p_session_id and rc.received_at <= p_until and p.method <> 'cash'
        group by p.method) m))
  from s, f;
$$;

create or replace function public.get_cash_session(p_organization_id uuid, p_session_id uuid) returns jsonb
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
      from public.refunds x where x.cash_session_id = v_s.id) end,
    'expense_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'expense_number', e.expense_number, 'amount_minor', e.amount_minor,
          'paid_at', e.paid_at, 'category_name', (select c.name from public.expense_categories c where c.id = e.category_id))
        order by e.paid_at), '[]'::jsonb)
      from public.expenses e where e.cash_session_id = v_s.id) end,
    'supplier_payment_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', sp.id, 'bill_number', b.bill_number, 'amount_minor', sp.amount_minor,
          'paid_at', sp.paid_at, 'supplier_name', (select su.name from public.suppliers su where su.id = b.supplier_id))
        order by sp.paid_at), '[]'::jsonb)
      from public.supplier_payments sp join public.supplier_bills b on b.id = sp.bill_id
      where sp.cash_session_id = v_s.id) end);
end $$;

revoke execute on function public.list_suppliers, public.save_supplier, public.create_supplier_bill, public.decide_supplier_bill,
  public.cancel_supplier_bill, public.pay_supplier_bill, public.list_supplier_bills, public.accounts_receivable,
  public.accounts_payable, public.finance_statement, public.cash_flow, public.export_finance from public, anon;
grant execute on function public.list_suppliers, public.save_supplier, public.create_supplier_bill, public.decide_supplier_bill,
  public.cancel_supplier_bill, public.pay_supplier_bill, public.list_supplier_bills, public.accounts_receivable,
  public.accounts_payable, public.finance_statement, public.cash_flow, public.export_finance to authenticated;
revoke execute on function private.protect_supplier_bill, private.post_supplier_payment, private.require_any_finance,
  private.supplier_json, private.bill_json, private.bill_audit, private.require_report, private.period_lines from public;
