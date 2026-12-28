-- 03.08d pull request 4: the payment gate in Finance, and the old queue commands retired. Spec:
-- docs/feature-specs/03.08d-payment-gate-and-boards.md; decisions: docs/adr/0011-payment-gate.md. Needs human review.
--
-- 1. Finance shows how each bill passed the gate: the visit's bill page gets the decisions (outcome, reason, payer, who
--    decided and when), and each unpaid bill in the list says Billed to invoice or Emergency, pay later, with the reason.
-- 2. The "pay before or after the doctor" setting is retired (ADR 0011, TD-303): the column, its command and the old
--    doctor check are dropped. The helpers that read it now follow the gate.
-- 3. The commands the old board used are dropped (TD-305): no screen calls them since pull request 3. Close
--    consultation, the payment gate and Back one step replace them.
-- No data is changed: payment decisions are read, never rewritten.

-- ── 1. Finance: the gate decisions of a visit, and the decision behind an unpaid bill ─────────────────────────────
create function private.payment_decision_json(p_decision public.payment_decisions) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_decision.id, 'lab_order_id', p_decision.lab_order_id,
    'lab_order_number', (select o.order_number from public.lab_orders o where o.id = p_decision.lab_order_id),
    'outcome', p_decision.outcome, 'source', p_decision.source, 'reason', p_decision.reason,
    'payer_kind', p_decision.payer_kind, 'payer_name', p_decision.payer_name, 'due_on', p_decision.due_on,
    'amount_minor', p_decision.amount_minor, 'currency', p_decision.currency, 'method', p_decision.method,
    'invoice_ids', to_jsonb(p_decision.invoice_ids),
    'decided_at', p_decision.decided_at,
    'decided_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.decided_by),
    'requested_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.requested_by));
$$;
revoke execute on function private.payment_decision_json(public.payment_decisions) from public, anon, authenticated;

-- The decision that covers a bill (the newest, should a lab request's decision cover a bill a visit's decision did too).
create function private.bill_decision(p_invoice_id uuid) returns public.payment_decisions
language sql stable set search_path = '' as $$
  select d.* from public.payment_decisions d
  where p_invoice_id = any (d.invoice_ids)
  order by d.decided_at desc, d.id
  limit 1;
$$;
revoke execute on function private.bill_decision(uuid) from public, anon, authenticated;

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
    -- 03.08d: how the visit (and each of its lab requests) passed the payment gate; the visit's own first.
    'decisions', coalesce((select jsonb_agg(private.payment_decision_json(d)
                                            order by d.lab_order_id nulls first, d.decided_at)
                           from public.payment_decisions d
                           where d.organization_id = p_organization_id and d.visit_id = p_visit_id), '[]'::jsonb),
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

-- The unpaid list gains the gate outcome and reason of each bill (Billed to invoice, or Emergency, pay later).
drop function public.list_unpaid_invoices(uuid, uuid);
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text, payer_kind text, payer_name text, due_on date, bill_open boolean,
               gate_outcome text, gate_reason text)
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
           d.outcome, d.reason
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

-- ── 2. The "pay before or after the doctor" setting is retired ───────────────────────────────────────────────────
-- A check-in price is to be settled at the gate whenever there is one (the gate decides how).
create or replace function private.pay_first(p_organization_id uuid, p_fee bigint) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(p_fee, 0) > 0;
$$;

-- Money due before the doctor: as before for every clinic (the setting's default was 'before_doctor'), without the
-- setting. The gate itself (private.gate_*) decides whether a visit may pass; this only labels the bill and the queue.
create or replace function private.payment_required(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select p_visit.priority <> 'urgent'
     and private.billing_in_use(p_visit.organization_id)
     and coalesce(private.visit_payment(p_visit) ->> 'pay_tag' = 'to_pay', false);
$$;

drop function public.advance_visit(uuid, uuid, integer, boolean, text);
drop function private.check_doctor_gate(public.visits, boolean);
drop function public.update_billing_settings(uuid, integer, text, text);
alter table public.organizations drop column payment_timing;

-- ── 3. The old board's commands ──────────────────────────────────────────────────────────────────────────────────
-- Send on and finish (After consultation), set or clear its next stop, end a visit, step a visit back without a reason.
drop function public.send_visit_on(uuid, uuid, integer, text, text, date, timestamptz, text, text);
drop function public.finish_visit(uuid, uuid, integer, text, boolean, boolean, date, timestamptz, uuid, text, text);
drop function public.end_visit(uuid, uuid, integer, text, boolean, boolean, date, text, text);
drop function public.complete_after_visit(uuid, uuid, integer, text);
drop function public.set_next_stop(uuid, uuid, integer, text, text);
drop function public.clear_visit_tag(uuid, uuid, text, text);
drop function public.step_back_visit(uuid, uuid, integer, text);
