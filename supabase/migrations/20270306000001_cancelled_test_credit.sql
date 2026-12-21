-- TD-103: a lab test cancelled after its bill was issued is credited. Spec: docs/feature-specs/TD-103-cancelled-test-credit.md.
-- The part not yet paid comes off what the patient owes at once; what was already paid is refund due, given back
-- through a refund request that a second person approves (04.11). The bill's lines never change: the credit is a new,
-- unchangeable record that references the line.

-- ---------------------------------------------------------------------------
-- 1. Credits
-- ---------------------------------------------------------------------------
alter table public.invoices
  add column credited_minor bigint not null default 0 check (credited_minor >= 0);

create table public.invoice_credits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  invoice_id uuid not null,
  invoice_item_id uuid not null,
  lab_order_item_id uuid not null,
  source text not null default 'lab_cancel' check (source = 'lab_cancel'),
  -- The line less its share of the bill's discount.
  value_minor bigint not null check (value_minor > 0),
  -- Taken off what was owed at once.
  credited_minor bigint not null check (credited_minor >= 0),
  -- Already paid: to give back through a refund request.
  refund_due_minor bigint not null check (refund_due_minor >= 0),
  reason text not null check (char_length(reason) between 1 and 300),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (lab_order_item_id),
  check (credited_minor + refund_due_minor = value_minor),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  foreign key (organization_id, invoice_item_id) references public.invoice_items (organization_id, id),
  foreign key (organization_id, lab_order_item_id) references public.lab_order_items (organization_id, id)
);
create index invoice_credits_invoice on public.invoice_credits (invoice_id, created_at);
create trigger invoice_credits_append_only before update or delete on public.invoice_credits
  for each row execute function private.forbid_change();
alter table public.invoice_credits enable row level security;
revoke all on public.invoice_credits from anon, authenticated;

-- A refund asked for a credit (its refund due).
alter table public.billing_adjustments
  add column credit_id uuid,
  add constraint billing_adjustments_credit foreign key (organization_id, credit_id)
    references public.invoice_credits (organization_id, id),
  add constraint billing_adjustments_credit_refund check (credit_id is null or kind = 'refund');
-- At most one refund asked or given per credit.
create unique index billing_adjustments_one_per_credit on public.billing_adjustments (credit_id)
  where credit_id is not null and status in ('pending', 'approved');

-- Replaced from 20261219000001: what was asked never changes, now including the credit it is for.
create or replace function private.protect_adjustment() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or old.status <> 'pending'
     or (new.id, new.organization_id, new.facility_id, new.invoice_id, new.kind, new.amount_minor, new.reason, new.method,
         new.provider, new.reference, new.receipt_id, new.invoice_version, new.requested_by, new.requested_at, new.credit_id)
        is distinct from
        (old.id, old.organization_id, old.facility_id, old.invoice_id, old.kind, old.amount_minor, old.reason, old.method,
         old.provider, old.reference, old.receipt_id, old.invoice_version, old.requested_by, old.requested_at, old.credit_id) then
    raise exception 'APPEND_ONLY';
  end if;
  return new;
end $$;

-- Replaced from 20270120000001: the same rules; and on an issued bill the total may go down only by a credit recorded
-- in the same transaction (credited_minor goes up by the same amount). credited_minor never goes down.
create or replace function private.protect_issued_invoice() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_credited bigint;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'INVOICE_NOT_DRAFT'; end if;
    return old;
  end if;
  if new.kind <> old.kind or new.visit_id is distinct from old.visit_id or new.patient_id is distinct from old.patient_id
     or new.buyer_name is distinct from old.buyer_name or new.buyer_phone is distinct from old.buyer_phone then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  if new.credited_minor <> old.credited_minor then
    v_credited := new.credited_minor - old.credited_minor;
    if old.status in ('draft', 'void') or v_credited <= 0 or old.total_minor - new.total_minor <> v_credited
       or v_credited <> (select coalesce(sum(c.credited_minor), 0) from public.invoice_credits c
                         where c.invoice_id = new.id and c.created_at = now()) then
      raise exception 'INVOICE_NOT_DRAFT';
    end if;
  end if;
  if old.status <> 'draft' and (new.invoice_number is distinct from old.invoice_number
      or (new.total_minor <> old.total_minor and new.credited_minor = old.credited_minor)
      or new.discount_minor <> old.discount_minor
      or new.discount_reason is distinct from old.discount_reason
      or new.currency <> old.currency or new.facility_id <> old.facility_id or new.status = 'draft'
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

-- ---------------------------------------------------------------------------
-- 2. Cancelling a test
-- ---------------------------------------------------------------------------
-- Replaced from 20261228000001: a draft line still leaves the invoice; on an issued (or paid) bill the test is now
-- credited (TD-103). A void bill needs nothing.
create or replace function private.cancel_lab_item_row(p_item public.lab_order_items, p_reason text, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_line public.invoice_items;
  v_invoice public.invoices;
  v_subtotal bigint;
  v_value bigint;
  v_credited bigint;
  v_owed bigint;
begin
  update public.lab_order_items it set status = 'cancelled', cancelled_at = now(), cancelled_by = p_user, cancel_reason = p_reason,
      row_version = it.row_version + 1
    where it.id = p_item.id;
  if p_item.invoice_item_id is null then return; end if;
  select * into v_invoice from public.invoices i where i.id = p_item.invoice_id for update;
  if v_invoice.status = 'void' then return; end if;
  if v_invoice.status = 'draft' then
    delete from public.invoice_items l where l.id = p_item.invoice_item_id returning * into v_line;
    if v_line.id is null then return; end if;
    update public.invoices i set total_minor = i.total_minor - v_line.line_total_minor, updated_at = now(), row_version = i.row_version + 1
      where i.id = v_invoice.id;
    perform private.write_audit(v_invoice.organization_id, v_invoice.facility_id, 'invoice.item_remove', 'invoice', v_invoice.id,
      jsonb_build_object('quantity', v_line.quantity, 'line_total_minor', v_line.line_total_minor, 'source', 'lab'));
    return;
  end if;

  select * into v_line from public.invoice_items l where l.id = p_item.invoice_item_id;
  if v_line.id is null or v_line.line_total_minor = 0 then return; end if;
  if exists (select 1 from public.invoice_credits c where c.lab_order_item_id = p_item.id) then return; end if;
  -- The line less its share of the bill's discount (rounded down: never more than the line).
  select coalesce(sum(l.line_total_minor), 0) into v_subtotal from public.invoice_items l where l.invoice_id = v_invoice.id;
  if v_subtotal <= 0 then return; end if;
  v_value := least(v_line.line_total_minor, (v_line.line_total_minor * (v_subtotal - v_invoice.discount_minor)) / v_subtotal);
  if v_value <= 0 then return; end if;
  v_owed := v_invoice.total_minor - v_invoice.paid_minor;
  v_credited := greatest(0, least(v_value, v_owed));
  insert into public.invoice_credits (organization_id, facility_id, invoice_id, invoice_item_id, lab_order_item_id,
      value_minor, credited_minor, refund_due_minor, reason, created_by)
    values (v_invoice.organization_id, v_invoice.facility_id, v_invoice.id, v_line.id, p_item.id,
            v_value, v_credited, v_value - v_credited, left(coalesce(nullif(btrim(p_reason), ''), 'cancelled'), 300), p_user);
  if v_credited > 0 then
    update public.invoices i set total_minor = i.total_minor - v_credited, credited_minor = i.credited_minor + v_credited,
        status = case when i.paid_minor = i.total_minor - v_credited then 'paid' else i.status end,
        updated_at = now(), row_version = i.row_version + 1
      where i.id = v_invoice.id;
  end if;
  perform private.write_audit(v_invoice.organization_id, v_invoice.facility_id, 'invoice.credit', 'invoice', v_invoice.id,
    jsonb_build_object('invoice_number', v_invoice.invoice_number, 'value_minor', v_value, 'credited_minor', v_credited,
                       'refund_due_minor', v_value - v_credited, 'source', 'lab'));
end $$;

-- ---------------------------------------------------------------------------
-- 3. Asking for the refund of a credit
-- ---------------------------------------------------------------------------
create function public.request_credit_refund(p_organization_id uuid, p_credit_id uuid, p_method text, p_provider text,
  p_reference text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'credit', p_credit_id, 'method', p_method,
                       'provider', p_provider, 'reference', p_reference);
  v_existing jsonb;
  v_credit public.invoice_credits;
  v_invoice public.invoices;
  v_reference text := nullif(btrim(coalesce(p_reference, '')), '');
  v_provider text := nullif(btrim(coalesce(p_provider, '')), '');
  v_adjustment public.billing_adjustments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('request_credit_refund', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  -- The same people who ask for any refund (request_adjustment); approving needs refund.issue and a second person.
  if not app.has_permission(p_organization_id, 'billing.adjustment.request') then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_credit from public.invoice_credits c where c.organization_id = p_organization_id and c.id = p_credit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_credit.facility_id);
  select * into v_invoice from public.invoices i where i.id = v_credit.invoice_id for update;
  if v_credit.refund_due_minor = 0 then raise exception 'NOTHING_TO_REFUND'; end if;
  if exists (select 1 from public.billing_adjustments a where a.credit_id = v_credit.id and a.status = 'approved') then
    raise exception 'ALREADY_REFUNDED';
  end if;
  if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
    raise exception 'ADJUSTMENT_PENDING';
  end if;
  if v_credit.refund_due_minor > v_invoice.paid_minor - v_invoice.refunded_minor then raise exception 'REFUND_TOO_HIGH'; end if;
  if p_method is null or p_method not in ('cash', 'mobile_money', 'card', 'bank_transfer') then raise exception 'INVALID_PAYMENT'; end if;
  if p_method = 'mobile_money' and (v_provider is null or v_provider not in ('mtn', 'orange', 'other')) then
    raise exception 'PROVIDER_REQUIRED';
  end if;
  if v_reference is not null and char_length(v_reference) not between 3 and 60 then raise exception 'INVALID_REFERENCE'; end if;

  insert into public.billing_adjustments (organization_id, facility_id, invoice_id, kind, amount_minor, reason, method,
      provider, reference, invoice_version, requested_by, credit_id)
    values (p_organization_id, v_invoice.facility_id, v_invoice.id, 'refund', v_credit.refund_due_minor,
            left('Cancelled test: ' || (select l.description from public.invoice_items l where l.id = v_credit.invoice_item_id), 300),
            p_method, case when p_method = 'mobile_money' then v_provider end, v_reference, v_invoice.row_version, v_user,
            v_credit.id)
    returning * into v_adjustment;
  perform private.write_audit(p_organization_id, v_invoice.facility_id, 'adjustment.request', 'invoice', v_invoice.id,
    jsonb_build_object('kind', 'refund', 'amount_minor', v_adjustment.amount_minor, 'invoice_number', v_invoice.invoice_number,
                       'credit', true));
  v_response := private.adjustment_json(v_adjustment);
  perform private.idempotency_store('request_credit_refund', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Readers
-- ---------------------------------------------------------------------------
create function private.credit_refund_state(p_credit public.invoice_credits) returns text
language sql stable set search_path = '' as $$
  select case
    when p_credit.refund_due_minor = 0 then 'credited'
    when exists (select 1 from public.billing_adjustments a where a.credit_id = p_credit.id and a.status = 'approved') then 'refunded'
    when exists (select 1 from public.billing_adjustments a where a.credit_id = p_credit.id and a.status = 'pending') then 'refund_asked'
    else 'refund_due' end;
$$;

-- Replaced from 20270120000001: the credits of cancelled tests (subtotal = total + discount + credited).
create or replace function private.invoice_json(p_invoice_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'visit_id', i.visit_id, 'kind', i.kind, 'buyer_name', i.buyer_name,
    'buyer_phone', i.buyer_phone, 'invoice_number', i.invoice_number, 'status', i.status,
    'currency', i.currency, 'subtotal_minor', i.total_minor + i.discount_minor + i.credited_minor, 'discount_minor', i.discount_minor,
    'discount_reason', i.discount_reason, 'credited_minor', i.credited_minor, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
    'due_minor', case when i.status = 'void' then 0 else i.total_minor - i.paid_minor end,
    'refunded_minor', i.refunded_minor, 'voided_at', i.voided_at, 'void_reason', i.void_reason,
    'created_at', i.created_at, 'issued_at', i.issued_at,
    'issued_by', (select pr.full_name from public.profiles pr where pr.id = i.issued_by), 'row_version', i.row_version,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'service_id', it.service_id,
                         'description', it.description, 'unit_price_minor', it.unit_price_minor, 'quantity', it.quantity,
                         'line_total_minor', it.line_total_minor) order by it.added_at, it.id)
                       from public.invoice_items it where it.invoice_id = i.id), '[]'::jsonb),
    'credits', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'invoice_item_id', c.invoice_item_id,
                           'description', (select l.description from public.invoice_items l where l.id = c.invoice_item_id),
                           'value_minor', c.value_minor, 'credited_minor', c.credited_minor,
                           'refund_due_minor', c.refund_due_minor, 'state', private.credit_refund_state(c),
                           'created_at', c.created_at) order by c.created_at, c.id)
                         from public.invoice_credits c where c.invoice_id = i.id), '[]'::jsonb),
    'adjustments', coalesce((select jsonb_agg(private.adjustment_json(a) order by a.requested_at, a.id)
                             from public.billing_adjustments a where a.invoice_id = i.id), '[]'::jsonb))
  from public.invoices i where i.id = p_invoice_id;
$$;

-- Replaced from 20270210000001: a cancelled test on an issued bill is credited, refund due or refunded.
create or replace function private.lab_order_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'visit_id', o.visit_id, 'source', o.source,
    'urgent', o.urgent, 'clinical_info', o.clinical_info, 'created_at', o.created_at, 'row_version', o.row_version,
    'prescriber', coalesce(o.external_prescriber, (select pr.full_name from public.profiles pr where pr.id = o.requested_by)),
    'requested_by_me', o.requested_by = auth.uid(),
    'stage', private.lab_order_stage(o.id),
    'delivered_at', o.delivered_at,
    'pay_first', private.lab_unpaid_before_sample(o, array(select it.id from public.lab_order_items it where it.order_id = o.id)),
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

-- ---------------------------------------------------------------------------
-- 5. Rights
-- ---------------------------------------------------------------------------
revoke execute on function public.request_credit_refund(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function public.request_credit_refund(uuid, uuid, text, text, text, text) to authenticated;
revoke execute on function private.credit_refund_state(public.invoice_credits) from public;
