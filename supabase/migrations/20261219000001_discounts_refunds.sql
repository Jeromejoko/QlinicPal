-- Billing group D: discounts and their approval (04.10, D8), cancelled invoices, refunds and reversals (04.11).
-- Spec: docs/feature-specs/04.10-04.11-discounts-refunds.md.
-- Rule (docs/04 §4): the person who asks never approves. Cancel, refund and reverse always need two people;
-- a discount needs two people only above the clinic's threshold.

-- ---------------------------------------------------------------------------
-- Settings and invoice columns
-- ---------------------------------------------------------------------------
alter table public.organizations
  add column discount_threshold_percent smallint not null default 10 check (discount_threshold_percent between 0 and 100),
  add column discount_threshold_minor bigint check (discount_threshold_minor >= 0);

alter table public.invoices drop constraint invoices_status_check;
alter table public.invoices
  add constraint invoices_status_check check (status in ('draft', 'issued', 'partially_paid', 'paid', 'void')),
  add column discount_minor bigint not null default 0 check (discount_minor >= 0),
  add column discount_reason text check (char_length(discount_reason) <= 300),
  add column refunded_minor bigint not null default 0 check (refunded_minor >= 0),
  add column voided_at timestamptz,
  add column void_reason text check (char_length(void_reason) <= 300),
  add constraint invoices_refund_within_paid check (refunded_minor <= paid_minor),
  add constraint invoices_void_marked check ((status = 'void') = (voided_at is not null)),
  add constraint invoices_void_unpaid check (status <> 'void' or paid_minor = 0),
  add constraint invoices_discount_reason check (discount_minor = 0 or discount_reason is not null);

-- Requests to change money already decided, and their decision.
create table public.billing_adjustments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  invoice_id uuid not null,
  kind text not null check (kind in ('discount', 'void', 'refund', 'reversal')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  amount_minor bigint check (amount_minor > 0),
  reason text not null check (char_length(reason) between 3 and 300),
  -- Refunds: how the money goes back.
  method text check (method in ('cash', 'mobile_money', 'card', 'bank_transfer')),
  provider text check (provider in ('mtn', 'orange', 'other')),
  reference text check (char_length(reference) between 3 and 60),
  -- Reversals: the receipt entered by mistake.
  receipt_id uuid,
  -- The invoice version the request was made on (a discount is checked against it).
  invoice_version integer not null,
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  foreign key (organization_id, receipt_id) references public.receipts (organization_id, id),
  check ((kind in ('discount', 'refund')) = (amount_minor is not null)),
  check ((kind = 'refund') = (method is not null)),
  check ((method = 'mobile_money') = (provider is not null)),
  check ((kind = 'reversal') = (receipt_id is not null)),
  check ((status = 'pending') = (decided_at is null)),
  check (status in ('pending', 'cancelled') or decided_by is not null),
  -- Never by the person who asked.
  check (status <> 'approved' or decided_by <> requested_by)
);
create unique index billing_adjustments_one_pending on public.billing_adjustments (invoice_id) where status = 'pending';
create index billing_adjustments_pending on public.billing_adjustments (organization_id, requested_at) where status = 'pending';
create index billing_adjustments_invoice on public.billing_adjustments (invoice_id, requested_at);

-- Money given back (append-only).
create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  invoice_id uuid not null,
  adjustment_id uuid not null unique,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  method text not null check (method in ('cash', 'mobile_money', 'card', 'bank_transfer')),
  provider text check (provider in ('mtn', 'orange', 'other')),
  reference text,
  refunded_at timestamptz not null default now(),
  approved_by uuid not null references public.profiles (id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  foreign key (organization_id, adjustment_id) references public.billing_adjustments (organization_id, id)
);
create index refunds_invoice on public.refunds (invoice_id);

-- Receipts reversed because the payment was entered by mistake (append-only). The receipt itself never changes.
create table public.receipt_reversals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  receipt_id uuid not null unique,
  adjustment_id uuid not null unique,
  amount_minor bigint not null check (amount_minor > 0),
  reversed_at timestamptz not null default now(),
  approved_by uuid not null references public.profiles (id),
  foreign key (organization_id, receipt_id) references public.receipts (organization_id, id),
  foreign key (organization_id, adjustment_id) references public.billing_adjustments (organization_id, id)
);

create trigger refunds_append_only before update or delete on public.refunds
  for each row execute function private.forbid_change();
create trigger receipt_reversals_append_only before update or delete on public.receipt_reversals
  for each row execute function private.forbid_change();

-- A request is decided once; what was asked never changes, and it is never deleted.
create function private.protect_adjustment() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or old.status <> 'pending'
     or (new.id, new.organization_id, new.facility_id, new.invoice_id, new.kind, new.amount_minor, new.reason, new.method,
         new.provider, new.reference, new.receipt_id, new.invoice_version, new.requested_by, new.requested_at)
        is distinct from
        (old.id, old.organization_id, old.facility_id, old.invoice_id, old.kind, old.amount_minor, old.reason, old.method,
         old.provider, old.reference, old.receipt_id, old.invoice_version, old.requested_by, old.requested_at) then
    raise exception 'APPEND_ONLY';
  end if;
  return new;
end $$;
create trigger billing_adjustments_protect before update or delete on public.billing_adjustments
  for each row execute function private.protect_adjustment();

alter table public.billing_adjustments enable row level security;
alter table public.refunds enable row level security;
alter table public.receipt_reversals enable row level security;
revoke all on public.billing_adjustments, public.refunds, public.receipt_reversals from anon, authenticated;

-- Replaced from 20261217000001: an issued invoice keeps its number, lines, discount and total. What was paid goes up,
-- or down only through an approved reversal; refunds only grow; it can be cancelled (void) once.
create or replace function private.protect_issued_invoice() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'INVOICE_NOT_DRAFT'; end if;
    return old;
  end if;
  if old.status <> 'draft' and (new.invoice_number is distinct from old.invoice_number
      or new.total_minor <> old.total_minor or new.discount_minor <> old.discount_minor
      or new.discount_reason is distinct from old.discount_reason
      or new.currency <> old.currency or new.visit_id <> old.visit_id
      or new.patient_id <> old.patient_id or new.facility_id <> old.facility_id or new.status = 'draft'
      or new.issued_at is distinct from old.issued_at or new.refunded_minor < old.refunded_minor
      or old.status = 'void'
      or (old.voided_at is not null and new.voided_at is distinct from old.voided_at)) then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  -- What was paid only goes down through a reversal of that amount recorded in the same transaction.
  if new.paid_minor < old.paid_minor and not exists (
      select 1 from public.receipt_reversals rr
      join public.billing_adjustments a on a.id = rr.adjustment_id
      where a.invoice_id = new.id and rr.amount_minor = old.paid_minor - new.paid_minor and rr.reversed_at = now()) then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  return new;
end $$;

-- Changing a draft's lines removes its discount: it was given on the old total.
create function private.clear_draft_discount() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.invoices i set total_minor = i.total_minor + i.discount_minor, discount_minor = 0, discount_reason = null
    where i.id = coalesce(new.invoice_id, old.invoice_id) and i.status = 'draft' and i.discount_minor > 0;
  return null;
end $$;
create trigger invoice_items_clear_discount after insert or delete on public.invoice_items
  for each row execute function private.clear_draft_discount();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Replaced from 20261217000001: a draft with a request waiting cannot change.
create or replace function private.lock_draft_invoice(p_organization_id uuid, p_invoice_id uuid, p_row_version integer)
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
  if exists (select 1 from public.billing_adjustments a where a.invoice_id = p_invoice_id and a.status = 'pending') then
    raise exception 'ADJUSTMENT_PENDING';
  end if;
  return v_invoice;
end $$;

-- D8: does this discount need a second person?
create function private.discount_needs_approval(p_organization_id uuid, p_subtotal bigint, p_amount bigint) returns boolean
language sql stable set search_path = '' as $$
  select p_amount * 100 > p_subtotal * o.discount_threshold_percent
      or (o.discount_threshold_minor is not null and p_amount > o.discount_threshold_minor)
  from public.organizations o where o.id = p_organization_id;
$$;

-- The permission that approves each kind of request.
create function private.adjustment_permission(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case p_kind when 'discount' then 'discount.approve' when 'void' then 'invoice.void' else 'refund.issue' end;
$$;

-- How much a receipt paid on an invoice.
create function private.receipt_amount_on(p_receipt_id uuid, p_invoice_id uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(a.amount_minor), 0)::bigint
  from public.payments pm join public.payment_allocations a on a.payment_id = pm.id
  where pm.receipt_id = p_receipt_id and a.invoice_id = p_invoice_id;
$$;

create function private.adjustment_json(p_adjustment public.billing_adjustments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_adjustment.id, 'invoice_id', p_adjustment.invoice_id, 'kind', p_adjustment.kind,
    'status', p_adjustment.status, 'amount_minor', p_adjustment.amount_minor, 'reason', p_adjustment.reason,
    'method', p_adjustment.method, 'provider', p_adjustment.provider, 'reference', p_adjustment.reference,
    'receipt_id', p_adjustment.receipt_id,
    'receipt_number', (select r.receipt_number from public.receipts r where r.id = p_adjustment.receipt_id),
    'requested_by', p_adjustment.requested_by,
    'requested_by_name', (select pr.full_name from public.profiles pr where pr.id = p_adjustment.requested_by),
    'requested_at', p_adjustment.requested_at,
    'decided_by_name', (select pr.full_name from public.profiles pr where pr.id = p_adjustment.decided_by),
    'decided_at', p_adjustment.decided_at, 'decision_note', p_adjustment.decision_note);
$$;

-- Replaced from 20261217000001: adds the discount, refunds, cancellation and the invoice's requests.
create or replace function private.invoice_json(p_invoice_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'visit_id', i.visit_id, 'invoice_number', i.invoice_number, 'status', i.status,
    'currency', i.currency, 'subtotal_minor', i.total_minor + i.discount_minor, 'discount_minor', i.discount_minor,
    'discount_reason', i.discount_reason, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
    'due_minor', case when i.status = 'void' then 0 else i.total_minor - i.paid_minor end,
    'refunded_minor', i.refunded_minor, 'voided_at', i.voided_at, 'void_reason', i.void_reason,
    'created_at', i.created_at, 'issued_at', i.issued_at,
    'issued_by', (select pr.full_name from public.profiles pr where pr.id = i.issued_by), 'row_version', i.row_version,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'service_id', it.service_id,
                         'description', it.description, 'unit_price_minor', it.unit_price_minor, 'quantity', it.quantity,
                         'line_total_minor', it.line_total_minor) order by it.added_at, it.id)
                       from public.invoice_items it where it.invoice_id = i.id), '[]'::jsonb),
    'adjustments', coalesce((select jsonb_agg(private.adjustment_json(a) order by a.requested_at, a.id)
                             from public.billing_adjustments a where a.invoice_id = i.id), '[]'::jsonb))
  from public.invoices i where i.id = p_invoice_id;
$$;

-- Replaced from 20261217000001: cancelled invoices are not billed.
create or replace function private.visit_billing_state(p_visit_id uuid) returns text
language sql stable set search_path = '' as $$
  select case
    when count(*) filter (where i.status not in ('draft', 'void')) = 0 then
      case when count(*) filter (where i.status = 'draft') > 0 then 'draft' else 'not_billed' end
    when coalesce(sum(i.total_minor - i.paid_minor) filter (where i.status not in ('draft', 'void')), 0) = 0 then 'paid'
    when coalesce(sum(i.paid_minor) filter (where i.status not in ('draft', 'void')), 0) = 0 then 'to_pay'
    else 'partly_paid' end
  from public.invoices i where i.visit_id = p_visit_id;
$$;

-- ---------------------------------------------------------------------------
-- Reading (replaced to leave cancelled invoices out of what is owed)
-- ---------------------------------------------------------------------------
create or replace function public.list_billing_visits(p_organization_id uuid, p_facility_id uuid, p_date date default null)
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
           coalesce(sum(i.total_minor) filter (where i.status not in ('draft', 'void')), 0)::bigint,
           coalesce(sum(i.paid_minor) filter (where i.status not in ('draft', 'void')), 0)::bigint,
           coalesce(sum(i.total_minor - i.paid_minor) filter (where i.status not in ('draft', 'void')), 0)::bigint,
           (select o.default_currency::text from public.organizations o where o.id = p_organization_id)
    from public.visits v
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    left join public.invoices i on i.visit_id = v.id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_date
    group by v.id, p.id
    order by v.ticket_number;
end $$;

-- Replaced from 20261218000001: receipts say whether they were reversed; adds the discount threshold (D8).
create or replace function public.get_visit_billing(p_organization_id uuid, p_visit_id uuid) returns jsonb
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
    'other_due_minor', private.patient_due(p_organization_id, v_visit.patient_id, p_visit_id),
    'discount_threshold', (select jsonb_build_object('percent', o.discount_threshold_percent, 'fixed_minor', o.discount_threshold_minor)
                           from public.organizations o where o.id = p_organization_id),
    'invoices', coalesce((select jsonb_agg(private.invoice_json(i.id) order by i.created_at)
                          from public.invoices i where i.visit_id = p_visit_id), '[]'::jsonb),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'receipt_number', r.receipt_number,
                            'total_minor', r.total_minor, 'received_at', r.received_at,
                            'reversed', exists (select 1 from public.receipt_reversals rr where rr.receipt_id = r.id),
                            'invoice_ids', (select jsonb_agg(distinct a.invoice_id) from public.payments pm
                                            join public.payment_allocations a on a.payment_id = pm.id
                                            where pm.receipt_id = r.id))
                            order by r.received_at)
                          from public.receipts r
                          where exists (select 1 from public.payments pm
                                        join public.payment_allocations a on a.payment_id = pm.id
                                        join public.invoices i on i.id = a.invoice_id
                                        where pm.receipt_id = r.id and i.visit_id = p_visit_id)), '[]'::jsonb));
end $$;

-- Replaced from 20261217000001: adds the reversal, if any.
create or replace function public.get_receipt(p_organization_id uuid, p_receipt_id uuid) returns jsonb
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
    'reversed_at', (select rr.reversed_at from public.receipt_reversals rr where rr.receipt_id = v_receipt.id),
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

-- Replaced from 20261218000001: cancelled invoices owe nothing; refunds are shown.
create or replace function public.get_patient_billing(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_invoices jsonb;
  v_receipts jsonb;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'visit_id', v.id, 'invoice_number', i.invoice_number, 'status', i.status,
           'ticket_date', v.ticket_date, 'facility_name', f.name, 'timezone', f.timezone,
           'created_at', i.created_at, 'issued_at', i.issued_at, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
           'refunded_minor', i.refunded_minor,
           'due_minor', case when i.status in ('draft', 'void') then 0 else i.total_minor - i.paid_minor end,
           'item_count', (select count(*) from public.invoice_items it where it.invoice_id = i.id))
         order by coalesce(i.issued_at, i.created_at) desc, i.id), '[]'::jsonb)
    into v_invoices
    from public.invoices i
    join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where i.organization_id = p_organization_id and v.patient_id = p_patient_id
      and app.can_access_facility(p_organization_id, i.facility_id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'receipt_number', r.receipt_number, 'received_at', r.received_at, 'total_minor', r.total_minor,
           'facility_name', f.name, 'timezone', f.timezone,
           'reversed', exists (select 1 from public.receipt_reversals rr where rr.receipt_id = r.id),
           'methods', (select jsonb_agg(distinct pm.method) from public.payments pm where pm.receipt_id = r.id))
         order by r.received_at desc, r.id), '[]'::jsonb)
    into v_receipts
    from public.receipts r
    join public.facilities f on f.organization_id = r.organization_id and f.id = r.facility_id
    where r.organization_id = p_organization_id
      and app.can_access_facility(p_organization_id, r.facility_id)
      and exists (select 1 from public.payments pm
                  join public.payment_allocations a on a.payment_id = pm.id
                  join public.invoices i on i.id = a.invoice_id
                  join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
                  where pm.receipt_id = r.id and v.patient_id = p_patient_id);

  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.billing_open', 'patient',
    p_patient_id, jsonb_build_object('invoices', jsonb_array_length(v_invoices)));

  return jsonb_build_object(
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number,
                 'family_name', v_patient.family_name, 'given_names', v_patient.given_names, 'status', v_patient.status),
    'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id),
    'due_minor', private.patient_due(p_organization_id, p_patient_id),
    'invoices', v_invoices,
    'receipts', v_receipts);
end $$;

-- 04.10: requests waiting for a decision (or recent ones) at the sites the person can see.
create function public.list_adjustments(p_organization_id uuid, p_status text default 'pending')
returns table (adjustment jsonb, invoice_number text, invoice_status text, visit_id uuid, facility_name text,
               patient_id uuid, patient_number text, family_name text, given_names text, currency text,
               can_decide boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_status not in ('pending', 'decided') then raise exception 'INVALID_REQUEST'; end if;
  return query
    select private.adjustment_json(a), i.invoice_number, i.status, i.visit_id, f.name, p.id, p.patient_number,
           p.family_name, p.given_names, i.currency::text,
           a.status = 'pending' and a.requested_by <> auth.uid()
             and app.has_permission(p_organization_id, private.adjustment_permission(a.kind))
    from public.billing_adjustments a
    join public.invoices i on i.organization_id = a.organization_id and i.id = a.invoice_id
    join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
    where a.organization_id = p_organization_id
      and app.can_access_facility(p_organization_id, a.facility_id)
      and ((p_status = 'pending' and a.status = 'pending')
           or (p_status = 'decided' and a.status <> 'pending' and a.decided_at > now() - interval '30 days'))
    order by case when p_status = 'pending' then a.requested_at end asc, a.decided_at desc nulls last
    limit 200;
end $$;

-- ---------------------------------------------------------------------------
-- 04.10: a discount within the threshold, applied by the cashier at once (0 removes it).
-- ---------------------------------------------------------------------------
create function public.apply_discount(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_amount_minor bigint, p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version,
                       'amount', p_amount_minor, 'reason', p_reason);
  v_existing jsonb;
  v_invoice public.invoices;
  v_subtotal bigint;
  v_reason text := private.clean_label(p_reason);
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('apply_discount', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'discount.apply');
  v_invoice := private.lock_draft_invoice(p_organization_id, p_invoice_id, p_row_version);
  v_subtotal := v_invoice.total_minor + v_invoice.discount_minor;
  if p_amount_minor is null or p_amount_minor < 0 then raise exception 'INVALID_AMOUNT'; end if;
  if p_amount_minor > v_subtotal then raise exception 'DISCOUNT_TOO_HIGH'; end if;
  if p_amount_minor > 0 then
    if char_length(v_reason) not between 3 and 300 then raise exception 'INVALID_REASON'; end if;
    if private.discount_needs_approval(p_organization_id, v_subtotal, p_amount_minor) then
      raise exception 'DISCOUNT_NEEDS_APPROVAL';
    end if;
  end if;
  update public.invoices i set discount_minor = p_amount_minor, total_minor = v_subtotal - p_amount_minor,
      discount_reason = case when p_amount_minor > 0 then v_reason end, updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice_id;
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.discount', 'invoice', p_invoice_id,
    jsonb_build_object('discount_minor', p_amount_minor, 'subtotal_minor', v_subtotal, 'approval', false));

  v_response := private.invoice_json(p_invoice_id);
  perform private.idempotency_store('apply_discount', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 04.10 / 04.11: ask a second person for a discount above the threshold, a cancellation, a refund or a reversal.
-- ---------------------------------------------------------------------------
create function public.request_adjustment(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_kind text, p_amount_minor bigint, p_reason text,
  p_method text, p_provider text, p_reference text, p_receipt_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version,
                       'kind', p_kind, 'amount', p_amount_minor, 'reason', p_reason, 'method', p_method,
                       'provider', p_provider, 'reference', p_reference, 'receipt', p_receipt_id);
  v_existing jsonb;
  v_invoice public.invoices;
  v_reason text := private.clean_label(p_reason);
  v_reference text := nullif(btrim(coalesce(p_reference, '')), '');
  v_provider text := nullif(btrim(coalesce(p_provider, '')), '');
  v_on_receipt bigint;
  v_adjustment public.billing_adjustments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('request_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_kind is null or p_kind not in ('discount', 'void', 'refund', 'reversal') then raise exception 'INVALID_REQUEST'; end if;
  if not (app.has_permission(p_organization_id, 'billing.adjustment.request')
          or app.has_permission(p_organization_id, private.adjustment_permission(p_kind))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_invoice from public.invoices i where i.organization_id = p_organization_id and i.id = p_invoice_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_invoice.facility_id);
  if v_invoice.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if exists (select 1 from public.billing_adjustments a where a.invoice_id = p_invoice_id and a.status = 'pending') then
    raise exception 'ADJUSTMENT_PENDING';
  end if;
  if char_length(v_reason) not between 3 and 300 then raise exception 'INVALID_REASON'; end if;

  if p_kind = 'discount' then
    if v_invoice.status <> 'draft' then raise exception 'INVOICE_NOT_DRAFT'; end if;
    if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'INVALID_AMOUNT'; end if;
    if p_amount_minor > v_invoice.total_minor + v_invoice.discount_minor then raise exception 'DISCOUNT_TOO_HIGH'; end if;
  elsif p_kind = 'void' then
    if v_invoice.status in ('draft', 'void') then raise exception 'INVOICE_NOT_VOIDABLE'; end if;
    if v_invoice.paid_minor > 0 then raise exception 'INVOICE_HAS_PAYMENTS'; end if;
  elsif p_kind = 'refund' then
    if v_invoice.status not in ('partially_paid', 'paid') then raise exception 'NOTHING_TO_REFUND'; end if;
    if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'INVALID_AMOUNT'; end if;
    if p_amount_minor > v_invoice.paid_minor - v_invoice.refunded_minor then raise exception 'REFUND_TOO_HIGH'; end if;
    if p_method is null or p_method not in ('cash', 'mobile_money', 'card', 'bank_transfer') then raise exception 'INVALID_PAYMENT'; end if;
    if p_method = 'mobile_money' and (v_provider is null or v_provider not in ('mtn', 'orange', 'other')) then
      raise exception 'PROVIDER_REQUIRED';
    end if;
    if v_reference is not null and char_length(v_reference) not between 3 and 60 then raise exception 'INVALID_REFERENCE'; end if;
  else
    v_on_receipt := private.receipt_amount_on(p_receipt_id, p_invoice_id);
    if p_receipt_id is null or v_on_receipt = 0 then raise exception 'NOT_FOUND'; end if;
    if exists (select 1 from public.receipt_reversals rr where rr.receipt_id = p_receipt_id) then raise exception 'RECEIPT_REVERSED'; end if;
    if v_invoice.paid_minor - v_on_receipt < v_invoice.refunded_minor then raise exception 'RECEIPT_REFUNDED'; end if;
  end if;

  insert into public.billing_adjustments (organization_id, facility_id, invoice_id, kind, amount_minor, reason, method,
      provider, reference, receipt_id, invoice_version, requested_by)
    values (p_organization_id, v_invoice.facility_id, p_invoice_id, p_kind,
            case when p_kind in ('discount', 'refund') then p_amount_minor end, v_reason,
            case when p_kind = 'refund' then p_method end,
            case when p_kind = 'refund' and p_method = 'mobile_money' then v_provider end,
            case when p_kind = 'refund' then v_reference end,
            case when p_kind = 'reversal' then p_receipt_id end, v_invoice.row_version, v_user)
    returning * into v_adjustment;
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'adjustment.request', 'invoice', p_invoice_id,
    jsonb_build_object('kind', p_kind, 'amount_minor', v_adjustment.amount_minor, 'invoice_number', v_invoice.invoice_number));

  v_response := private.adjustment_json(v_adjustment);
  perform private.idempotency_store('request_adjustment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The person who asked withdraws a request that is still waiting.
create function public.cancel_adjustment(p_organization_id uuid, p_adjustment_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'adjustment', p_adjustment_id);
  v_existing jsonb;
  v_adjustment public.billing_adjustments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_billing_view(p_organization_id);
  select * into v_adjustment from public.billing_adjustments a
    where a.organization_id = p_organization_id and a.id = p_adjustment_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_adjustment.facility_id);
  if v_adjustment.requested_by <> v_user then raise exception 'PERMISSION_DENIED'; end if;
  if v_adjustment.status <> 'pending' then raise exception 'ADJUSTMENT_DECIDED'; end if;
  update public.billing_adjustments a set status = 'cancelled', decided_at = now(), decided_by = v_user
    where a.id = p_adjustment_id returning * into v_adjustment;
  perform private.write_audit(p_organization_id, v_adjustment.facility_id, 'adjustment.cancel', 'invoice',
    v_adjustment.invoice_id, jsonb_build_object('kind', v_adjustment.kind));
  v_response := private.adjustment_json(v_adjustment);
  perform private.idempotency_store('cancel_adjustment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- A second person approves (and the change is made) or rejects. Everything is checked again now.
create function public.decide_adjustment(
  p_organization_id uuid, p_adjustment_id uuid, p_approve boolean, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'adjustment', p_adjustment_id, 'approve', p_approve,
                       'note', p_note);
  v_existing jsonb;
  v_adjustment public.billing_adjustments;
  v_invoice public.invoices;
  v_note text := nullif(private.clean_label(p_note), '');
  v_on_receipt bigint;
  v_paid bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_approve is null then raise exception 'INVALID_REQUEST'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  select * into v_adjustment from public.billing_adjustments a
    where a.organization_id = p_organization_id and a.id = p_adjustment_id for update;
  if not found then
    perform private.require_billing_view(p_organization_id);
    raise exception 'NOT_FOUND';
  end if;
  perform private.require_permission(p_organization_id, private.adjustment_permission(v_adjustment.kind));
  perform private.require_site_member(p_organization_id, v_adjustment.facility_id);
  if v_adjustment.status <> 'pending' then raise exception 'ADJUSTMENT_DECIDED'; end if;
  -- docs/04 §4 rule 1: never the person who asked.
  if v_adjustment.requested_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  select * into v_invoice from public.invoices i where i.id = v_adjustment.invoice_id for update;

  if p_approve then
    if v_adjustment.kind = 'discount' then
      if v_invoice.status <> 'draft' or v_invoice.row_version <> v_adjustment.invoice_version then
        raise exception 'ADJUSTMENT_STALE';
      end if;
      update public.invoices i set discount_minor = v_adjustment.amount_minor,
          total_minor = i.total_minor + i.discount_minor - v_adjustment.amount_minor, discount_reason = v_adjustment.reason,
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
    elsif v_adjustment.kind = 'void' then
      if v_invoice.status in ('draft', 'void') then raise exception 'ADJUSTMENT_STALE'; end if;
      if v_invoice.paid_minor > 0 then raise exception 'INVOICE_HAS_PAYMENTS'; end if;
      update public.invoices i set status = 'void', voided_at = now(), void_reason = v_adjustment.reason,
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
    elsif v_adjustment.kind = 'refund' then
      if v_adjustment.amount_minor > v_invoice.paid_minor - v_invoice.refunded_minor then raise exception 'REFUND_TOO_HIGH'; end if;
      insert into public.refunds (organization_id, facility_id, invoice_id, adjustment_id, amount_minor, currency, method,
          provider, reference, approved_by)
        values (p_organization_id, v_invoice.facility_id, v_invoice.id, v_adjustment.id, v_adjustment.amount_minor,
                v_invoice.currency, v_adjustment.method, v_adjustment.provider, v_adjustment.reference, v_user);
      update public.invoices i set refunded_minor = i.refunded_minor + v_adjustment.amount_minor,
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
    else
      if exists (select 1 from public.receipt_reversals rr where rr.receipt_id = v_adjustment.receipt_id) then
        raise exception 'RECEIPT_REVERSED';
      end if;
      v_on_receipt := private.receipt_amount_on(v_adjustment.receipt_id, v_invoice.id);
      v_paid := v_invoice.paid_minor - v_on_receipt;
      if v_paid < v_invoice.refunded_minor then raise exception 'RECEIPT_REFUNDED'; end if;
      insert into public.receipt_reversals (organization_id, receipt_id, adjustment_id, amount_minor, approved_by)
        values (p_organization_id, v_adjustment.receipt_id, v_adjustment.id, v_on_receipt, v_user);
      update public.invoices i set paid_minor = v_paid,
          status = case when v_paid = 0 then 'issued' when v_paid = i.total_minor then 'paid' else 'partially_paid' end,
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
    end if;
  end if;

  update public.billing_adjustments a set status = case when p_approve then 'approved' else 'rejected' end,
      decided_by = v_user, decided_at = now(), decision_note = v_note
    where a.id = p_adjustment_id returning * into v_adjustment;
  perform private.write_audit(p_organization_id, v_adjustment.facility_id,
    case when p_approve then 'adjustment.approve' else 'adjustment.reject' end, 'invoice', v_adjustment.invoice_id,
    jsonb_build_object('kind', v_adjustment.kind, 'amount_minor', v_adjustment.amount_minor,
      'invoice_number', v_invoice.invoice_number));

  v_response := private.adjustment_json(v_adjustment) || jsonb_build_object('invoice', private.invoice_json(v_invoice.id));
  perform private.idempotency_store('decide_adjustment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- D8: the discount threshold. Owners only (clinic admins have no money approvals).
create function public.update_discount_settings(
  p_organization_id uuid, p_row_version integer, p_percent integer, p_fixed_minor bigint, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'percent', p_percent,
                       'fixed', p_fixed_minor);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_discount_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  -- Both keys: only an owner by default. A discount approver cannot move their own limit; an admin cannot either.
  perform private.require_permission(p_organization_id, 'discount.approve');
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_percent is null or p_percent not between 0 and 100 then raise exception 'INVALID_PERCENT'; end if;
  if p_fixed_minor is not null and p_fixed_minor < 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.discount_threshold_percent <> p_percent or v_org.discount_threshold_minor is distinct from p_fixed_minor then
    update public.organizations o set discount_threshold_percent = p_percent, discount_threshold_minor = p_fixed_minor,
        row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.discount_settings', 'organization', p_organization_id,
      jsonb_build_object('percent', p_percent, 'fixed_minor', p_fixed_minor));
  end if;
  v_response := jsonb_build_object('discount_threshold_percent', v_org.discount_threshold_percent,
    'discount_threshold_minor', v_org.discount_threshold_minor, 'row_version', v_org.row_version);
  perform private.idempotency_store('update_discount_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.list_adjustments, public.apply_discount, public.request_adjustment,
  public.cancel_adjustment, public.decide_adjustment, public.update_discount_settings from public, anon;
grant execute on function public.list_adjustments, public.apply_discount, public.request_adjustment,
  public.cancel_adjustment, public.decide_adjustment, public.update_discount_settings to authenticated;
revoke execute on function private.protect_adjustment, private.clear_draft_discount, private.discount_needs_approval,
  private.adjustment_permission, private.receipt_amount_on, private.adjustment_json from public;

-- ---------------------------------------------------------------------------
-- Two extra roles the owner can add to any staff member (on top of their job), so approvals do not all
-- fall on the owner. Both give invoice.read, to see the invoice being approved.
--   Discount approver: discounts above the limit.
--   Refund approver:   cancelling invoices, refunds and receipt reversals.
-- Only owners give or take them away. Neither changes the discount limit.
-- ---------------------------------------------------------------------------
insert into public.roles (organization_id, key, name_en, name_fr, is_system) values
  (null, 'discount_approver', 'Discount approver', 'Approbation des remises', true),
  (null, 'refund_approver', 'Refund approver', 'Approbation des remboursements', true);
insert into public.role_permissions (role_id, permission_key)
  select r.id, k from public.roles r, unnest(array['discount.approve', 'invoice.read']) k
  where r.key = 'discount_approver' and r.organization_id is null;
insert into public.role_permissions (role_id, permission_key)
  select r.id, k from public.roles r, unnest(array['invoice.void', 'refund.issue', 'invoice.read']) k
  where r.key = 'refund_approver' and r.organization_id is null;

-- Same rules as before (docs/04 §4.6), and only owners give or take away the two approver roles.
create or replace function private.check_role_change(
  p_org uuid, p_membership uuid, p_changed_role_keys text[]
) returns void
language plpgsql stable set search_path = '' as $$
declare
  v_actor_is_owner boolean := app.has_role(p_org, 'owner');
  v_target_user uuid;
  v_target_is_owner boolean;
begin
  perform private.require_permission(p_org, 'staff.manage');
  select m.user_id into v_target_user from public.memberships m
    where m.id = p_membership and m.organization_id = p_org;
  select exists (select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
                 where mr.membership_id = p_membership and r.key = 'owner' and r.organization_id is null)
    into v_target_is_owner;
  if not v_actor_is_owner then
    if v_target_user = auth.uid() then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
    if v_target_is_owner then raise exception 'OWNER_ONLY'; end if;
    if p_changed_role_keys && array['owner', 'clinic_admin', 'discount_approver', 'refund_approver'] then raise exception 'OWNER_ONLY'; end if;
  end if;
end $$;
revoke execute on function private.check_role_change from public;

-- Adding someone (or inviting them) with the role follows the same owner-only rule.
create or replace function public.add_staff_member(
  p_organization_id uuid,
  p_user_id uuid,
  p_role_keys text[],
  p_idempotency_key text,
  p_job_title text default null,
  p_professional_reg_no text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'user', p_user_id, 'roles', p_role_keys,
                       'job_title', p_job_title, 'reg_no', p_professional_reg_no);
  v_existing jsonb := private.idempotency_lookup('add_staff_member', p_idempotency_key, v_request);
  v_role_ids uuid[];
  v_membership uuid;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  if not app.has_role(p_organization_id, 'owner') and p_role_keys && array['owner', 'clinic_admin', 'discount_approver', 'refund_approver'] then
    raise exception 'OWNER_ONLY';
  end if;
  if p_user_id = v_user then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'USER_NOT_FOUND'; end if;
  if exists (select 1 from public.memberships where organization_id = p_organization_id and user_id = p_user_id) then
    raise exception 'ALREADY_A_MEMBER';
  end if;
  v_role_ids := private.resolve_roles(p_organization_id, p_role_keys);

  insert into public.memberships (organization_id, user_id, status, job_title, professional_reg_no,
                                  invited_by, activated_at)
    values (p_organization_id, p_user_id, 'active', p_job_title, p_professional_reg_no, v_user, now())
    returning id into v_membership;
  insert into public.membership_roles (organization_id, membership_id, role_id, granted_by)
    select p_organization_id, v_membership, unnest(v_role_ids), v_user;

  perform private.write_audit(p_organization_id, null, 'membership.create', 'membership', v_membership,
    jsonb_build_object('user_id', p_user_id, 'roles', to_jsonb(p_role_keys)));

  v_response := jsonb_build_object('membership_id', v_membership);
  perform private.idempotency_store('add_staff_member', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function private.check_invite(p_org uuid, p_role_keys text[]) returns uuid[]
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_permission(p_org, 'staff.manage');
  if not app.has_role(p_org, 'owner') and p_role_keys && array['owner', 'clinic_admin', 'discount_approver', 'refund_approver'] then
    raise exception 'OWNER_ONLY';
  end if;
  return private.resolve_roles(p_org, p_role_keys);
end $$;
revoke execute on function private.check_invite from public;

-- A discount approver sees billing (to judge what they approve), like the cashier and the owner.
create or replace function private.can_view_billing(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'invoice.read')
     and (app.has_permission(p_organization_id, 'invoice.create') or app.has_permission(p_organization_id, 'payment.record')
          or app.has_permission(p_organization_id, 'invoice.void') or app.has_permission(p_organization_id, 'discount.approve'));
$$;
revoke execute on function private.can_view_billing from public;
