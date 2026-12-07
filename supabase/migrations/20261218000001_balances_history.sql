-- Billing group C: outstanding balances (04.09) and patient billing history (04.13).
-- Spec: docs/feature-specs/04.09-04.13-balances-history.md. No table changes: reading commands only.
-- A patient's billing follows their visits, so after a merge (02.10) the kept record shows the moved visits' invoices;
-- invoices and receipts themselves never change.

create index invoices_unpaid on public.invoices (organization_id, issued_at)
  where status in ('issued', 'partially_paid');

-- What a patient still owes on issued invoices at the sites the person can see, optionally leaving one visit out.
create function private.patient_due(p_organization_id uuid, p_patient_id uuid, p_except_visit uuid default null) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(i.total_minor - i.paid_minor), 0)::bigint
  from public.invoices i
  join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
  where i.organization_id = p_organization_id and v.patient_id = p_patient_id
    and i.status in ('issued', 'partially_paid')
    and (p_except_visit is null or v.id <> p_except_visit)
    and app.can_access_facility(p_organization_id, i.facility_id);
$$;

-- 04.09: every invoice with something left to pay, oldest first, at one site or every site the person works at.
-- At most 501 rows: the screen shows 500 and says when there are more.
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select i.id, i.invoice_number, i.status, i.issued_at, v.id, v.ticket_date, v.ticket_number, f.id, f.name,
           p.id, p.patient_number, p.family_name, p.given_names, i.total_minor, i.paid_minor,
           i.total_minor - i.paid_minor, i.currency::text
    from public.invoices i
    join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where i.organization_id = p_organization_id
      and i.status in ('issued', 'partially_paid')
      and (p_facility_id is null or i.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, i.facility_id)
    order by i.issued_at, i.invoice_number
    limit 501;
end $$;

-- 04.13: a patient's invoices and receipts at the sites the person can see, and what is still owed.
-- Opening it is audited like opening the record: service names reveal care.
create function public.get_patient_billing(p_organization_id uuid, p_patient_id uuid) returns jsonb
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
           'due_minor', case when i.status = 'draft' then 0 else i.total_minor - i.paid_minor end,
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

-- Replaced from 20261217000001 (same body) to add what the patient still owes on other visits.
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

revoke execute on function public.list_unpaid_invoices, public.get_patient_billing from public, anon;
grant execute on function public.list_unpaid_invoices, public.get_patient_billing to authenticated;
revoke execute on function private.patient_due from public;
