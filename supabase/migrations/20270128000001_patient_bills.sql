-- Backlog 14 Dec 2026, task 9: "New bill" for a patient, with or without a visit (option A, approved 14 Dec).
-- Spec: docs/feature-specs/backlog-2026-12-14-task09-new-bill.md
-- Needs human review: billing logic (a third kind of bill), replaced readers of a patient's money.
--
-- A bill was for a visit ("visit") or a pharmacy counter sale ("counter", no patient). A "patient" bill is for a patient
-- without a visit: a medical certificate, a copy of the record, any service of the price list. The patient does not
-- enter the waiting room and no visit is counted in the reports. Lab tests still need a visit ("lab only" check-in),
-- because samples and results hang off it. Everything after the bill is started is unchanged: lines, discount within the
-- clinic's limit, issue, payment, receipt, cancel and refund requests all work on any bill.
-- When a patient record is merged into another, its issued bills cannot move (they are locked): the readers below follow
-- the merge instead, so the kept record shows and owes them.

-- ---------------------------------------------------------------------------
-- 1. The third kind of bill
-- ---------------------------------------------------------------------------
alter table public.invoices drop constraint invoices_kind_check;
alter table public.invoices drop constraint invoices_kind_links;
alter table public.invoices
  add constraint invoices_kind_check check (kind in ('visit', 'counter', 'patient')),
  add constraint invoices_kind_links check (
    (kind = 'visit' and visit_id is not null and patient_id is not null and buyer_name is null and buyer_phone is null)
    or (kind = 'counter' and visit_id is null and patient_id is null)
    or (kind = 'patient' and visit_id is null and patient_id is not null and buyer_name is null and buyer_phone is null));
-- One draft per patient and site at a time, as there is one per visit.
create unique index invoices_one_patient_draft on public.invoices (organization_id, facility_id, patient_id)
  where kind = 'patient' and status = 'draft';

-- ---------------------------------------------------------------------------
-- 2. A patient and the records merged into it
-- ---------------------------------------------------------------------------
create function private.patient_and_merged(p_organization_id uuid, p_patient_id uuid) returns setof uuid
language sql stable set search_path = '' as $$
  with recursive ids(id) as (
    select p_patient_id
    union
    select p.id from public.patients p join ids on p.merged_into_patient_id = ids.id
    where p.organization_id = p_organization_id)
  select id from ids;
$$;

-- The patient's bills of every kind but counter: through their visits, or their own.
create function private.patient_invoices(p_organization_id uuid, p_patient_id uuid) returns setof public.invoices
language sql stable set search_path = '' as $$
  select i.* from public.invoices i
  where i.organization_id = p_organization_id
    and ((i.kind = 'visit' and exists (select 1 from public.visits v where v.id = i.visit_id
            and v.patient_id in (select private.patient_and_merged(p_organization_id, p_patient_id))))
      or (i.kind = 'patient' and i.patient_id in (select private.patient_and_merged(p_organization_id, p_patient_id))));
$$;

-- Replaced from 20261218000001: what a patient owes now counts their bills without a visit too.
create or replace function private.patient_due(p_organization_id uuid, p_patient_id uuid, p_except_visit uuid default null)
returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(i.total_minor - i.paid_minor), 0)::bigint
  from private.patient_invoices(p_organization_id, p_patient_id) i
  where i.status in ('issued', 'partially_paid')
    and (p_except_visit is null or i.visit_id is distinct from p_except_visit)
    and app.can_access_facility(p_organization_id, i.facility_id);
$$;
revoke execute on function private.patient_due from public;

-- Replaced from 20261219000001: the patient's bills include those without a visit (no ticket date; their own date).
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
           'id', i.id, 'kind', i.kind, 'visit_id', v.id, 'invoice_number', i.invoice_number, 'status', i.status,
           'ticket_date', coalesce(v.ticket_date, (i.created_at at time zone f.timezone)::date),
           'facility_name', f.name, 'timezone', f.timezone,
           'created_at', i.created_at, 'issued_at', i.issued_at, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
           'refunded_minor', i.refunded_minor,
           'due_minor', case when i.status in ('draft', 'void') then 0 else i.total_minor - i.paid_minor end,
           'item_count', (select count(*) from public.invoice_items it where it.invoice_id = i.id))
         order by coalesce(i.issued_at, i.created_at) desc, i.id), '[]'::jsonb)
    into v_invoices
    from private.patient_invoices(p_organization_id, p_patient_id) i
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where app.can_access_facility(p_organization_id, i.facility_id);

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
                  join private.patient_invoices(p_organization_id, p_patient_id) i on i.id = a.invoice_id
                  where pm.receipt_id = r.id);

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

-- ---------------------------------------------------------------------------
-- 3. Start a patient's bill, and read it
-- ---------------------------------------------------------------------------
-- A draft already open for this patient at this site is the one to use.
create function public.start_patient_bill(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id);
  v_existing jsonb;
  v_patient public.patients;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_patient_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'invoice.create');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id
                 and f.archived_at is null) then
    raise exception 'NOT_FOUND';
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;

  select i.id into v_id from public.invoices i
    where i.organization_id = p_organization_id and i.facility_id = p_facility_id and i.patient_id = p_patient_id
      and i.kind = 'patient' and i.status = 'draft';
  if v_id is null then
    insert into public.invoices (organization_id, facility_id, kind, patient_id, currency, created_by)
      values (p_organization_id, p_facility_id, 'patient', p_patient_id,
              (select o.default_currency from public.organizations o where o.id = p_organization_id), v_user)
      returning id into v_id;
    perform private.write_audit(p_organization_id, p_facility_id, 'invoice.create', 'invoice', v_id,
      jsonb_build_object('patient_number', v_patient.patient_number, 'source', 'patient'));
  end if;
  v_response := private.invoice_json(v_id);
  perform private.idempotency_store('start_patient_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- One bill without a visit, for the cashier: the patient, the bill, its receipts, the discount limit.
create function public.get_patient_bill(p_organization_id uuid, p_invoice_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_invoice public.invoices;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  select * into v_invoice from public.invoices i where i.organization_id = p_organization_id and i.id = p_invoice_id
    and i.kind = 'patient';
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_invoice.facility_id);
  return jsonb_build_object(
    'invoice', private.invoice_json(v_invoice.id),
    'patient', (select jsonb_build_object('id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                  'given_names', p.given_names) from public.patients p where p.id = v_invoice.patient_id),
    'facility_name', (select f.name from public.facilities f where f.id = v_invoice.facility_id),
    'timezone', (select f.timezone from public.facilities f where f.id = v_invoice.facility_id),
    'currency', v_invoice.currency,
    'discount_threshold', (select jsonb_build_object('percent', o.discount_threshold_percent, 'fixed_minor', o.discount_threshold_minor)
                           from public.organizations o where o.id = p_organization_id),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'receipt_number', r.receipt_number,
                            'total_minor', r.total_minor, 'received_at', r.received_at,
                            'reversed', exists (select 1 from public.receipt_reversals rr where rr.receipt_id = r.id))
                            order by r.received_at)
                          from public.receipts r
                          where exists (select 1 from public.payments pm
                                        join public.payment_allocations a on a.payment_id = pm.id
                                        where pm.receipt_id = r.id and a.invoice_id = v_invoice.id)), '[]'::jsonb));
end $$;

revoke execute on function public.start_patient_bill(uuid, uuid, uuid, text), public.get_patient_bill(uuid, uuid)
  from public, anon;
grant execute on function public.start_patient_bill(uuid, uuid, uuid, text), public.get_patient_bill(uuid, uuid)
  to authenticated;
revoke execute on function private.patient_and_merged(uuid, uuid), private.patient_invoices(uuid, uuid) from public;

-- Replaced from 20270120000001: a patient bill has no visit, so no department; it is counted with visit bills
-- that have none (one "no department" row), not in a row of its own.
create or replace function public.report_revenue(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'revenue');
  with inv as (
    select i.* from public.invoices i join private.report_sites(p_organization_id, p_facility_id) s on s.id = i.facility_id
    where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid', 'paid')
      and (i.issued_at at time zone s.timezone)::date between p_from and p_to),
  lines as (
    select it.*, sv.name as service_name, sv.category, v.department_id, (i.kind = 'counter') as counter
    from inv i join public.invoice_items it on it.invoice_id = i.id join public.services sv on sv.id = it.service_id
    left join public.visits v on v.id = i.visit_id)
  select jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'totals', jsonb_build_object('invoices', (select count(*) from inv),
      'billed_minor', (select coalesce(sum(line_total_minor), 0) from lines),
      'discounts_minor', (select coalesce(sum(discount_minor), 0) from inv),
      'paid_minor', (select coalesce(sum(paid_minor), 0) from inv)),
    'by_service', (select coalesce(jsonb_agg(jsonb_build_object('name', n, 'category', c, 'quantity', q, 'amount_minor', a)
        order by a desc, n), '[]'::jsonb)
      from (select service_id, min(service_name) as n, min(category) as c, sum(quantity) as q, sum(line_total_minor) as a
            from lines group by service_id) t),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount_minor', a) order by a desc), '[]'::jsonb)
      from (select category, sum(line_total_minor) as a from lines group by category) t),
    'by_department', (select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'counter', t.counter,
        'amount_minor', t.a, 'invoices', t.n) order by t.a desc, d.name), '[]'::jsonb)
      from (select department_id, counter, sum(line_total_minor) as a, count(distinct invoice_id) as n from lines
            group by department_id, counter) t
      left join public.departments d on d.id = t.department_id))
  into v_result;
  return v_result;
end $$;

