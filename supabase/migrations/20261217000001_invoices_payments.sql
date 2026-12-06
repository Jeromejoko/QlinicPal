-- QlinicPal: invoices, payments and receipts (features 04.03-04.08, 04.12) and decision D12
-- Spec: docs/feature-specs/04.03-04.08-04.12-invoices-payments.md
--   * An invoice belongs to a visit. Lines copy the service's name and price when added. A draft can change;
--     an issued invoice cannot (a trigger refuses it): corrections come with group D (void, refund).
--   * A payment at the counter is one receipt with 1 to 4 parts (cash, mobile money, card, bank transfer),
--     allocated to one invoice. Receipts, payments and allocations are never changed or deleted.
--   * Invoice and receipt numbers are per site, gapless, and restart each year (D3).
--   * D12: the clinic chooses whether patients pay before seeing the doctor. Urgent patients are never held.
--   * Reception holds invoice.read in a limited way (docs/04): only "paid / not paid" in the queue.

alter table public.organizations
  add column payment_timing text not null default 'before_doctor' check (payment_timing in ('before_doctor', 'after_visit'));

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  patient_id uuid not null,
  invoice_number text,
  status text not null default 'draft' check (status in ('draft', 'issued', 'partially_paid', 'paid')),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  total_minor bigint not null default 0 check (total_minor >= 0),
  paid_minor bigint not null default 0 check (paid_minor >= 0),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  issued_at timestamptz,
  issued_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, invoice_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  check (paid_minor <= total_minor),
  check ((status = 'draft') = (invoice_number is null)),
  check ((status = 'draft') = (issued_at is null)),
  check (status <> 'paid' or paid_minor = total_minor),
  check (status <> 'issued' or paid_minor = 0)
);
-- One draft per visit at a time.
create unique index invoices_one_draft_per_visit on public.invoices (visit_id) where status = 'draft';
create index invoices_visit on public.invoices (organization_id, visit_id);
create index invoices_patient on public.invoices (organization_id, patient_id, created_at desc);

create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  invoice_id uuid not null,
  service_id uuid not null,
  -- Copied from the catalogue when added: later changes to the service never change this line.
  description text not null check (char_length(description) between 1 and 120),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  quantity integer not null check (quantity between 1 and 100),
  line_total_minor bigint not null check (line_total_minor = unit_price_minor * quantity),
  added_at timestamptz not null default now(),
  added_by uuid references public.profiles (id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  foreign key (organization_id, service_id) references public.services (organization_id, id)
);
create index invoice_items_invoice on public.invoice_items (invoice_id, added_at);

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  receipt_number text not null,
  currency char(3) not null,
  total_minor bigint not null check (total_minor > 0),
  received_at timestamptz not null default now(),
  received_by uuid references public.profiles (id),
  unique (organization_id, id),
  unique (organization_id, receipt_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  receipt_id uuid not null,
  -- Order of the part on the receipt.
  position smallint not null check (position between 1 and 4),
  method text not null check (method in ('cash', 'mobile_money', 'card', 'bank_transfer')),
  provider text check (provider in ('mtn', 'orange', 'other')),
  reference text check (char_length(reference) between 3 and 60),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, receipt_id) references public.receipts (organization_id, id),
  unique (receipt_id, position),
  check ((method = 'mobile_money') = (provider is not null)),
  check (method not in ('mobile_money', 'bank_transfer') or reference is not null)
);
create index payments_receipt on public.payments (receipt_id);

create table public.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  payment_id uuid not null,
  invoice_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  created_at timestamptz not null default now(),
  foreign key (organization_id, payment_id) references public.payments (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id)
);
create index payment_allocations_invoice on public.payment_allocations (invoice_id);
create index payment_allocations_payment on public.payment_allocations (payment_id);

create trigger receipts_append_only before update or delete on public.receipts
  for each row execute function private.forbid_change();
create trigger payments_append_only before update or delete on public.payments
  for each row execute function private.forbid_change();
create trigger payment_allocations_append_only before update or delete on public.payment_allocations
  for each row execute function private.forbid_change();

-- An issued invoice keeps its number, lines and total. Only its payment state moves on.
create function private.protect_issued_invoice() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'INVOICE_NOT_DRAFT'; end if;
    return old;
  end if;
  if old.status <> 'draft' and (new.invoice_number is distinct from old.invoice_number
      or new.total_minor <> old.total_minor or new.currency <> old.currency or new.visit_id <> old.visit_id
      or new.patient_id <> old.patient_id or new.facility_id <> old.facility_id or new.status = 'draft'
      or new.issued_at is distinct from old.issued_at or new.paid_minor < old.paid_minor) then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  return new;
end $$;
create trigger invoices_protect_issued before update or delete on public.invoices
  for each row execute function private.protect_issued_invoice();

create function private.protect_invoice_items() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select i.status from public.invoices i where i.id = coalesce(old.invoice_id, new.invoice_id)) <> 'draft' then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  return coalesce(new, old);
end $$;
create trigger invoice_items_draft_only before insert or update or delete on public.invoice_items
  for each row execute function private.protect_invoice_items();

alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.receipts enable row level security;
alter table public.payments enable row level security;
alter table public.payment_allocations enable row level security;
-- No browser access: everything goes through the commands below.
revoke all on public.invoices, public.invoice_items, public.receipts, public.payments, public.payment_allocations
  from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- The full billing view: invoice.read plus a billing duty (cashier, owner). Reception's invoice.read is limited.
create function private.can_view_billing(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'invoice.read')
     and (app.has_permission(p_organization_id, 'invoice.create') or app.has_permission(p_organization_id, 'payment.record')
          or app.has_permission(p_organization_id, 'invoice.void'));
$$;

create function private.require_billing_view(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not private.can_view_billing(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
end $$;

-- The clinic bills through QlinicPal once it has a service in use.
create function private.billing_in_use(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.services s where s.organization_id = p_organization_id and s.archived_at is null);
$$;

-- not_billed, draft, to_pay, partly_paid or paid.
create function private.visit_billing_state(p_visit_id uuid) returns text
language sql stable set search_path = '' as $$
  select case
    when count(*) filter (where i.status <> 'draft') = 0 then
      case when count(*) > 0 then 'draft' else 'not_billed' end
    when coalesce(sum(i.total_minor - i.paid_minor) filter (where i.status <> 'draft'), 0) = 0 then 'paid'
    when coalesce(sum(i.paid_minor) filter (where i.status <> 'draft'), 0) = 0 then 'to_pay'
    else 'partly_paid' end
  from public.invoices i where i.visit_id = p_visit_id;
$$;

-- D12: must this visit be paid before the doctor calls the patient?
create function private.payment_required(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select p_visit.priority <> 'urgent'
     and (select o.payment_timing from public.organizations o where o.id = p_visit.organization_id) = 'before_doctor'
     and private.billing_in_use(p_visit.organization_id)
     and private.visit_billing_state(p_visit.id) <> 'paid';
$$;

-- Next invoice or receipt number of a site, e.g. ESP-INV-2026-000012. The year is the site's.
create function private.next_billing_number(p_organization_id uuid, p_facility_id uuid, p_kind text) returns text
language plpgsql set search_path = '' as $$
declare
  v_code text;
  v_year text;
begin
  select f.code, to_char(now() at time zone f.timezone, 'YYYY') into v_code, v_year
    from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  return v_code || case p_kind when 'invoice' then '-INV-' else '-REC-' end || v_year || '-'
    || lpad(private.next_number(p_organization_id, p_facility_id, p_kind, v_year)::text, 6, '0');
end $$;

create function private.invoice_json(p_invoice_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'visit_id', i.visit_id, 'invoice_number', i.invoice_number, 'status', i.status,
    'currency', i.currency, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor, 'due_minor', i.total_minor - i.paid_minor,
    'created_at', i.created_at, 'issued_at', i.issued_at,
    'issued_by', (select pr.full_name from public.profiles pr where pr.id = i.issued_by), 'row_version', i.row_version,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'service_id', it.service_id,
                         'description', it.description, 'unit_price_minor', it.unit_price_minor, 'quantity', it.quantity,
                         'line_total_minor', it.line_total_minor) order by it.added_at, it.id)
                       from public.invoice_items it where it.invoice_id = i.id), '[]'::jsonb))
  from public.invoices i where i.id = p_invoice_id;
$$;

-- Lock a draft invoice for a change by a cashier of its site.
create function private.lock_draft_invoice(p_organization_id uuid, p_invoice_id uuid, p_row_version integer)
returns public.invoices
language plpgsql set search_path = '' as $$
declare
  v_invoice public.invoices;
begin
  perform private.require_permission(p_organization_id, 'invoice.create');
  select * into v_invoice from public.invoices i
    where i.organization_id = p_organization_id and i.id = p_invoice_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_invoice.facility_id);
  if v_invoice.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_invoice.status <> 'draft' then raise exception 'INVOICE_NOT_DRAFT'; end if;
  return v_invoice;
end $$;

-- ---------------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------------
-- 04.03: the billing desk: a site's visits of one day (default: today at the site) with their payment state.
create function public.list_billing_visits(p_organization_id uuid, p_facility_id uuid, p_date date default null)
returns table (visit_id uuid, ticket_number integer, ticket_date date, visit_status text, priority text,
               checked_in_at timestamptz, patient_id uuid, patient_number text, family_name text, given_names text,
               billing_state text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_date date;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  select coalesce(p_date, (now() at time zone f.timezone)::date) into v_date
    from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  return query
    select v.id, v.ticket_number, v.ticket_date, v.status, v.priority, v.checked_in_at, p.id, p.patient_number,
           p.family_name, p.given_names, private.visit_billing_state(v.id),
           coalesce(sum(i.total_minor) filter (where i.status <> 'draft'), 0)::bigint,
           coalesce(sum(i.paid_minor) filter (where i.status <> 'draft'), 0)::bigint,
           coalesce(sum(i.total_minor - i.paid_minor) filter (where i.status <> 'draft'), 0)::bigint,
           (select o.default_currency::text from public.organizations o where o.id = p_organization_id)
    from public.visits v
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    left join public.invoices i on i.visit_id = v.id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_date
    group by v.id, p.id
    order by v.ticket_number;
end $$;

-- 04.03 / 04.12: everything billed and paid on a visit.
create function public.get_visit_billing(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_visit public.visits;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  return jsonb_build_object(
    'visit', private.visit_json(v_visit) || jsonb_build_object(
      'facility_name', (select f.name from public.facilities f where f.id = v_visit.facility_id),
      'timezone', (select f.timezone from public.facilities f where f.id = v_visit.facility_id)),
    'patient', (select jsonb_build_object('id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                  'given_names', p.given_names) from public.patients p where p.id = v_visit.patient_id),
    'billing_state', private.visit_billing_state(p_visit_id),
    'payment_required', private.payment_required(v_visit),
    'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id),
    'invoices', coalesce((select jsonb_agg(private.invoice_json(i.id) order by i.created_at)
                          from public.invoices i where i.visit_id = p_visit_id), '[]'::jsonb),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'receipt_number', r.receipt_number,
                            'total_minor', r.total_minor, 'received_at', r.received_at) order by r.received_at)
                          from public.receipts r
                          where exists (select 1 from public.payments pm
                                        join public.payment_allocations a on a.payment_id = pm.id
                                        join public.invoices i on i.id = a.invoice_id
                                        where pm.receipt_id = r.id and i.visit_id = p_visit_id)), '[]'::jsonb));
end $$;

-- 04.12: a receipt, as printed.
create function public.get_receipt(p_organization_id uuid, p_receipt_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_receipt public.receipts;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'receipt.print') or private.can_view_billing(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_receipt from public.receipts r where r.organization_id = p_organization_id and r.id = p_receipt_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_receipt.facility_id);
  return jsonb_build_object(
    'id', v_receipt.id, 'receipt_number', v_receipt.receipt_number, 'currency', v_receipt.currency,
    'total_minor', v_receipt.total_minor, 'received_at', v_receipt.received_at,
    'received_by', (select pr.full_name from public.profiles pr where pr.id = v_receipt.received_by),
    'clinic', (select jsonb_build_object('name', o.name, 'logo_path', o.logo_path) from public.organizations o
               where o.id = p_organization_id),
    'site', (select jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone)
             from public.facilities f where f.id = v_receipt.facility_id),
    'patient', (select jsonb_build_object('patient_number', p.patient_number, 'family_name', p.family_name,
                  'given_names', p.given_names) from public.patients p where p.id = v_receipt.patient_id),
    'parts', (select jsonb_agg(jsonb_build_object('method', pm.method, 'provider', pm.provider, 'reference', pm.reference,
                'amount_minor', pm.amount_minor) order by pm.position)
              from public.payments pm where pm.receipt_id = v_receipt.id),
    'invoices', (select jsonb_agg(private.invoice_json(x.invoice_id) || jsonb_build_object('paid_now_minor', x.amount))
                 from (select a.invoice_id, sum(a.amount_minor) as amount
                       from public.payment_allocations a join public.payments pm on pm.id = a.payment_id
                       where pm.receipt_id = v_receipt.id group by a.invoice_id) x));
end $$;

-- ---------------------------------------------------------------------------
-- 04.03 / 04.04: invoices and their lines
-- ---------------------------------------------------------------------------
create function public.start_invoice(p_organization_id uuid, p_visit_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id);
  v_existing jsonb;
  v_visit public.visits;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_invoice', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'invoice.create');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status = 'cancelled' then raise exception 'VISIT_CANCELLED'; end if;
  -- A draft already open for this visit is the one to use.
  select i.id into v_id from public.invoices i where i.visit_id = p_visit_id and i.status = 'draft';
  if v_id is null then
    insert into public.invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by)
      values (p_organization_id, v_visit.facility_id, p_visit_id, v_visit.patient_id,
              (select o.default_currency from public.organizations o where o.id = p_organization_id), v_user)
      returning id into v_id;
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'invoice.create', 'invoice', v_id,
      jsonb_build_object('visit_ticket', v_visit.ticket_number));
  end if;
  v_response := private.invoice_json(v_id);
  perform private.idempotency_store('start_invoice', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.add_invoice_item(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_service_id uuid, p_quantity integer,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version,
                       'service', p_service_id, 'quantity', p_quantity);
  v_existing jsonb;
  v_invoice public.invoices;
  v_service public.services;
  v_price public.service_prices;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_invoice_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_invoice := private.lock_draft_invoice(p_organization_id, p_invoice_id, p_row_version);
  if p_quantity is null or p_quantity not between 1 and 100 then raise exception 'INVALID_QUANTITY'; end if;
  select * into v_service from public.services s where s.organization_id = p_organization_id and s.id = p_service_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_service.archived_at is not null then raise exception 'SERVICE_ARCHIVED'; end if;
  v_price := private.current_price(p_service_id);
  if v_price.id is null or v_price.currency <> v_invoice.currency then raise exception 'INVALID_AMOUNT'; end if;
  if (select count(*) from public.invoice_items it where it.invoice_id = p_invoice_id) >= 50 then
    raise exception 'TOO_MANY_LINES';
  end if;

  insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
      line_total_minor, added_by)
    values (p_organization_id, p_invoice_id, p_service_id, v_service.name, v_price.amount_minor, p_quantity,
            v_price.amount_minor * p_quantity, v_user);
  update public.invoices i set total_minor = i.total_minor + v_price.amount_minor * p_quantity,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice_id;
  -- The service name stays in the invoice; the audit names only the category (a test can reveal a condition).
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.item_add', 'invoice', p_invoice_id,
    jsonb_build_object('category', v_service.category, 'quantity', p_quantity, 'line_total_minor', v_price.amount_minor * p_quantity));

  v_response := private.invoice_json(p_invoice_id);
  perform private.idempotency_store('add_invoice_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.remove_invoice_item(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_item_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version,
                       'item', p_item_id);
  v_existing jsonb;
  v_invoice public.invoices;
  v_item public.invoice_items;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('remove_invoice_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_invoice := private.lock_draft_invoice(p_organization_id, p_invoice_id, p_row_version);
  delete from public.invoice_items it where it.invoice_id = p_invoice_id and it.id = p_item_id returning * into v_item;
  if v_item.id is null then raise exception 'NOT_FOUND'; end if;
  update public.invoices i set total_minor = i.total_minor - v_item.line_total_minor,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice_id;
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.item_remove', 'invoice', p_invoice_id,
    jsonb_build_object('quantity', v_item.quantity, 'line_total_minor', v_item.line_total_minor));

  v_response := private.invoice_json(p_invoice_id);
  perform private.idempotency_store('remove_invoice_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.issue_invoice(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version);
  v_existing jsonb;
  v_invoice public.invoices;
  v_number text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('issue_invoice', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_invoice := private.lock_draft_invoice(p_organization_id, p_invoice_id, p_row_version);
  if not exists (select 1 from public.invoice_items it where it.invoice_id = p_invoice_id) then
    raise exception 'INVOICE_EMPTY';
  end if;
  v_number := private.next_billing_number(p_organization_id, v_invoice.facility_id, 'invoice');
  update public.invoices i set invoice_number = v_number, issued_at = now(), issued_by = v_user,
      -- Nothing to pay: settled at once.
      status = case when i.total_minor = 0 then 'paid' else 'issued' end,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice_id;
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.issue', 'invoice', p_invoice_id,
    jsonb_build_object('invoice_number', v_number, 'total_minor', v_invoice.total_minor, 'currency', v_invoice.currency));

  v_response := private.invoice_json(p_invoice_id);
  perform private.idempotency_store('issue_invoice', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 04.05-04.08 / 04.12: take a payment (one or more parts) and issue its receipt.
-- p_parts: [{"method": "cash"|"mobile_money"|"card"|"bank_transfer", "amount_minor": 3000,
--            "provider": "mtn"|"orange"|"other" (mobile money), "reference": "..." }]
-- ---------------------------------------------------------------------------
create function public.record_payment(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_parts jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version,
                       'parts', p_parts);
  v_existing jsonb;
  v_invoice public.invoices;
  v_part jsonb;
  v_amount bigint;
  v_method text;
  v_provider text;
  v_reference text;
  v_total bigint := 0;
  v_receipt_id uuid;
  v_number text;
  v_payment_id uuid;
  v_paid bigint;
  v_position smallint := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'payment.record');
  select * into v_invoice from public.invoices i where i.organization_id = p_organization_id and i.id = p_invoice_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_invoice.facility_id);
  if v_invoice.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_invoice.status not in ('issued', 'partially_paid') then raise exception 'INVOICE_NOT_PAYABLE'; end if;
  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts) not between 1 and 4 then
    raise exception 'INVALID_PAYMENT';
  end if;

  -- Check every part before writing anything.
  for v_part in select * from jsonb_array_elements(p_parts) loop
    v_method := v_part ->> 'method';
    v_amount := case when jsonb_typeof(v_part -> 'amount_minor') = 'number' and (v_part ->> 'amount_minor') ~ '^\d{1,13}$'
                     then (v_part ->> 'amount_minor')::bigint end;
    v_provider := nullif(btrim(coalesce(v_part ->> 'provider', '')), '');
    v_reference := nullif(btrim(coalesce(v_part ->> 'reference', '')), '');
    if v_method is null or v_method not in ('cash', 'mobile_money', 'card', 'bank_transfer') then raise exception 'INVALID_PAYMENT'; end if;
    if v_amount is null or v_amount <= 0 then raise exception 'INVALID_AMOUNT'; end if;
    if v_method = 'mobile_money' and (v_provider is null or v_provider not in ('mtn', 'orange', 'other')) then
      raise exception 'PROVIDER_REQUIRED';
    end if;
    if v_method in ('mobile_money', 'bank_transfer') and v_reference is null then raise exception 'REFERENCE_REQUIRED'; end if;
    if v_reference is not null and char_length(v_reference) not between 3 and 60 then raise exception 'INVALID_REFERENCE'; end if;
    v_total := v_total + v_amount;
  end loop;
  if v_total > v_invoice.total_minor - v_invoice.paid_minor then raise exception 'AMOUNT_TOO_HIGH'; end if;

  v_number := private.next_billing_number(p_organization_id, v_invoice.facility_id, 'receipt');
  insert into public.receipts (organization_id, facility_id, patient_id, receipt_number, currency, total_minor, received_by)
    values (p_organization_id, v_invoice.facility_id, v_invoice.patient_id, v_number, v_invoice.currency, v_total, v_user)
    returning id into v_receipt_id;
  for v_part in select * from jsonb_array_elements(p_parts) loop
    v_method := v_part ->> 'method';
    v_position := v_position + 1;
    insert into public.payments (organization_id, receipt_id, position, method, provider, reference, amount_minor, currency)
      values (p_organization_id, v_receipt_id, v_position, v_method,
              case when v_method = 'mobile_money' then btrim(v_part ->> 'provider') end,
              nullif(btrim(coalesce(v_part ->> 'reference', '')), ''), (v_part ->> 'amount_minor')::bigint, v_invoice.currency)
      returning id into v_payment_id;
    insert into public.payment_allocations (organization_id, payment_id, invoice_id, amount_minor)
      values (p_organization_id, v_payment_id, p_invoice_id, (v_part ->> 'amount_minor')::bigint);
  end loop;

  v_paid := v_invoice.paid_minor + v_total;
  update public.invoices i set paid_minor = v_paid,
      status = case when v_paid = i.total_minor then 'paid' else 'partially_paid' end,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice_id;
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'payment.record', 'receipt', v_receipt_id,
    jsonb_build_object('receipt_number', v_number, 'invoice_number', v_invoice.invoice_number, 'total_minor', v_total,
      'currency', v_invoice.currency,
      'methods', (select jsonb_agg(distinct x ->> 'method') from jsonb_array_elements(p_parts) x)));

  v_response := jsonb_build_object('receipt_id', v_receipt_id, 'receipt_number', v_number, 'invoice', private.invoice_json(p_invoice_id));
  perform private.idempotency_store('record_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- D12: when patients pay
-- ---------------------------------------------------------------------------
create function public.update_billing_settings(
  p_organization_id uuid, p_row_version integer, p_payment_timing text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'timing', p_payment_timing);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_billing_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_payment_timing is null or p_payment_timing not in ('before_doctor', 'after_visit') then raise exception 'INVALID_REQUEST'; end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.payment_timing <> p_payment_timing then
    update public.organizations o set payment_timing = p_payment_timing, row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.billing_settings', 'organization', p_organization_id,
      jsonb_build_object('payment_timing', p_payment_timing));
  end if;
  v_response := jsonb_build_object('payment_timing', v_org.payment_timing, 'row_version', v_org.row_version);
  perform private.idempotency_store('update_billing_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The queue (03.08) now says whether each visit is paid, once the clinic bills: reception may see that much.
drop function public.list_queue(uuid, uuid);
create function public.list_queue(p_organization_id uuid, p_facility_id uuid)
returns table (visit_id uuid, ticket_number integer, visit_type text, priority text, status text, waiting_for text,
               checked_in_at timestamptz, called_at timestamptz, row_version integer,
               patient_id uuid, patient_number text, family_name text, given_names text, sex text,
               date_of_birth date, dob_is_estimated boolean,
               department_id uuid, department_name text, assigned_membership_id uuid, assigned_name text,
               with_membership_id uuid, with_name text, payment_state text, payment_required boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_billing boolean;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_billing := private.billing_in_use(p_organization_id);
  return query
    select v.id, v.ticket_number, v.visit_type, v.priority, v.status, v.waiting_for, v.checked_in_at, v.called_at,
           v.row_version, p.id, p.patient_number, p.family_name, p.given_names, p.sex, p.date_of_birth, p.dob_is_estimated,
           d.id, d.name, a.id, ap.full_name, w.id, wp.full_name,
           case when v_billing then (case when private.visit_billing_state(v.id) = 'paid' then 'paid' else 'unpaid' end) end,
           private.payment_required(v)
    from public.visits v
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    left join public.departments d on d.organization_id = v.organization_id and d.id = v.department_id
    left join public.memberships a on a.organization_id = v.organization_id and a.id = v.assigned_membership_id
    left join public.profiles ap on ap.id = a.user_id
    left join public.memberships w on w.organization_id = v.organization_id and w.id = v.with_membership_id
    left join public.profiles wp on wp.id = w.user_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id
      and v.status in ('checked_in', 'in_care')
    order by (v.priority = 'urgent') desc, v.checked_in_at, v.ticket_number;
end $$;

-- 03.10 + D12: the doctor's "call" waits for payment when the clinic says so. Otherwise unchanged.
create or replace function public.move_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_action text, p_cancel_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'action', p_action, 'reason', p_cancel_reason);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_event text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('move_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'queue.manage');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;

  case p_action
    when 'call' then
      if v_visit.status <> 'checked_in' then raise exception 'INVALID_TRANSITION'; end if;
      perform private.require_permission(p_organization_id,
        case v_visit.waiting_for when 'triage' then 'triage.record' else 'visit.close_clinical' end);
      -- D12: never for urgent patients (see private.payment_required).
      if v_visit.waiting_for = 'doctor' and private.payment_required(v_visit) then raise exception 'PAYMENT_REQUIRED'; end if;
      update public.visits set status = 'in_care', with_membership_id = v_me, called_at = now()
        where id = p_visit_id;
      v_event := 'called';
    when 'send_to_doctor' then
      if v_visit.status <> 'in_care' or v_visit.waiting_for <> 'triage' then raise exception 'INVALID_TRANSITION'; end if;
      perform private.require_permission(p_organization_id, 'triage.record');
      update public.visits set status = 'checked_in', waiting_for = 'doctor', with_membership_id = null
        where id = p_visit_id;
      v_event := 'sent_to_doctor';
    when 'return' then
      if v_visit.status <> 'in_care' then raise exception 'INVALID_TRANSITION'; end if;
      update public.visits set status = 'checked_in', with_membership_id = null where id = p_visit_id;
      v_event := 'returned_to_queue';
    when 'close' then
      if v_visit.status <> 'in_care' or v_visit.waiting_for <> 'doctor' then raise exception 'INVALID_TRANSITION'; end if;
      perform private.require_permission(p_organization_id, 'visit.close_clinical');
      update public.visits set status = 'clinically_closed', with_membership_id = null, closed_at = now()
        where id = p_visit_id;
      v_event := 'closed';
    when 'cancel' then
      if v_visit.status <> 'checked_in' then raise exception 'INVALID_TRANSITION'; end if;
      if p_cancel_reason is null or p_cancel_reason not in ('left_without_being_seen', 'checked_in_by_mistake', 'other') then
        raise exception 'INVALID_REQUEST';
      end if;
      update public.visits set status = 'cancelled', cancelled_at = now(), cancel_reason = p_cancel_reason
        where id = p_visit_id;
      v_event := 'cancelled';
    else
      raise exception 'INVALID_REQUEST';
  end case;

  update public.visits set updated_at = now(), row_version = row_version + 1 where id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, v_event, v_user,
            case when p_action = 'cancel' then jsonb_build_object('reason', p_cancel_reason) else '{}'::jsonb end);
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.' || v_event, 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'status', v_visit.status, 'waiting_for', v_visit.waiting_for));

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('move_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.list_billing_visits, public.get_visit_billing, public.get_receipt, public.start_invoice,
  public.add_invoice_item, public.remove_invoice_item, public.issue_invoice, public.record_payment,
  public.update_billing_settings, public.list_queue from public, anon;
grant execute on function public.list_billing_visits, public.get_visit_billing, public.get_receipt, public.start_invoice,
  public.add_invoice_item, public.remove_invoice_item, public.issue_invoice, public.record_payment,
  public.update_billing_settings, public.list_queue to authenticated;
revoke execute on function private.protect_issued_invoice, private.protect_invoice_items, private.can_view_billing,
  private.require_billing_view, private.billing_in_use, private.visit_billing_state, private.payment_required,
  private.next_billing_number, private.invoice_json, private.lock_draft_invoice from public;
