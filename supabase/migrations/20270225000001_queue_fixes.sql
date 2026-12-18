-- Queue fixes (docs/feature-specs/03.08-queue-fixes.md): one flow from check-in to receipt.
-- Needs human review: billing logic (waivers with a second person, 0 receipts, pay before lab and pharmacy, a settled
-- bill before Done, cash needs an open register), one patient per doctor (a unique index), new tables (RLS default deny).
--
--   1. Visits: where the patient goes after the doctor (next_stop), why they left (left_reason), "waived" as a pay choice.
--   2. Waivers: asked at check-in (or later) with a reason and an approver; someone with discount.approve who did not
--      ask approves it (docs/04 rule 1). Approved: the bill keeps its lines with a 0 total and gets a 0 receipt "Waived".
--   3. Receipts: linked to the visit; a 0 receipt only for a waiver.
--   4. Prices come from the price list: Imaging gets a check-in service like the consultation; a check-in with no price
--      is refused (NO_PRICE), unless urgent (emergency care is never blocked).
--   5. One patient per doctor in the room (DOCTOR_BUSY, and a unique index).
--   6. The ticket never changes: no second number after the doctor.
--   7. Pay before service: lab samples and medicine are given only once their bill lines are paid or waived (urgent
--      visits are exempt). The pharmacy bills chosen medicine first (bill_prescription), then gives it out.
--   8. Done only with a settled bill (paid, waived or invoiced); "Patient left" with a reason.
--   9. Cash taken from the board needs the cashier's open register.
-- No applied migration is edited. No clinical content in audit details.

-- ---------------------------------------------------------------------------
-- 1. Visits
-- ---------------------------------------------------------------------------
alter table public.visits
  add column next_stop text check (next_stop in ('lab', 'imaging', 'pharmacy', 'cashier')),
  add column left_reason text check (left_reason in ('left_before_seen', 'finished', 'referred'));
alter table public.visits drop constraint visits_pay_choice_check;
alter table public.visits add constraint visits_pay_choice_check
  check (pay_choice in ('paid', 'invoiced', 'free', 'unpaid', 'waived'));

-- ---------------------------------------------------------------------------
-- 2. Waivers
-- ---------------------------------------------------------------------------
create table public.visit_waivers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  reason text not null check (char_length(reason) between 3 and 300),
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  -- The person the desk asked; anyone else with discount.approve who did not ask may decide.
  approver_id uuid not null references public.profiles (id),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  receipt_id uuid,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  check (approver_id <> requested_by),
  check (decided_by is null or decided_by <> requested_by),
  check ((status = 'pending') = (decided_by is null))
);
create unique index visit_waivers_one_pending on public.visit_waivers (visit_id) where status = 'pending';
create index visit_waivers_pending on public.visit_waivers (organization_id, requested_at) where status = 'pending';
alter table public.visit_waivers enable row level security;
revoke all on public.visit_waivers from anon, authenticated;

-- A decided waiver is final.
create function private.protect_visit_waiver() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or old.status <> 'pending' then raise exception 'IMMUTABLE_RECORD'; end if;
  return new;
end $$;
create trigger visit_waivers_protect before update or delete on public.visit_waivers
  for each row execute function private.protect_visit_waiver();

-- ---------------------------------------------------------------------------
-- 3. Receipts: the visit, and a 0 receipt for a waiver
-- ---------------------------------------------------------------------------
alter table public.receipts
  add column visit_id uuid,
  add column waiver_id uuid,
  add constraint receipts_visit_fk foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  add constraint receipts_waiver_fk foreign key (organization_id, waiver_id) references public.visit_waivers (organization_id, id);
alter table public.receipts drop constraint receipts_total_minor_check;
alter table public.receipts add constraint receipts_total_minor_check
  check (total_minor > 0 or (total_minor = 0 and waiver_id is not null));
create index receipts_visit on public.receipts (visit_id) where visit_id is not null;
alter table public.visit_waivers add constraint visit_waivers_receipt_fk
  foreign key (organization_id, receipt_id) references public.receipts (organization_id, id);

-- Every payment's receipt (replaced from 20270210000001): + the visit of the invoice.
create or replace function private.pay_invoice(p_organization_id uuid, p_invoice public.invoices, p_parts jsonb, p_user uuid)
returns jsonb
language plpgsql set search_path = '' as $$
declare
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
begin
  if p_invoice.status not in ('issued', 'partially_paid') then raise exception 'INVOICE_NOT_PAYABLE'; end if;
  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts) not between 1 and 4 then
    raise exception 'INVALID_PAYMENT';
  end if;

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
  if v_total > p_invoice.total_minor - p_invoice.paid_minor then raise exception 'AMOUNT_TOO_HIGH'; end if;

  v_number := private.next_billing_number(p_organization_id, p_invoice.facility_id, 'receipt');
  insert into public.receipts (organization_id, facility_id, patient_id, receipt_number, currency, total_minor, received_by,
      visit_id)
    values (p_organization_id, p_invoice.facility_id, p_invoice.patient_id, v_number, p_invoice.currency, v_total, p_user,
            p_invoice.visit_id)
    returning id into v_receipt_id;
  for v_part in select * from jsonb_array_elements(p_parts) loop
    v_method := v_part ->> 'method';
    v_position := v_position + 1;
    insert into public.payments (organization_id, receipt_id, position, method, provider, reference, amount_minor, currency)
      values (p_organization_id, v_receipt_id, v_position, v_method,
              case when v_method = 'mobile_money' then btrim(v_part ->> 'provider') end,
              nullif(btrim(coalesce(v_part ->> 'reference', '')), ''), (v_part ->> 'amount_minor')::bigint, p_invoice.currency)
      returning id into v_payment_id;
    insert into public.payment_allocations (organization_id, payment_id, invoice_id, amount_minor)
      values (p_organization_id, v_payment_id, p_invoice.id, (v_part ->> 'amount_minor')::bigint);
  end loop;

  v_paid := p_invoice.paid_minor + v_total;
  update public.invoices i set paid_minor = v_paid,
      status = case when v_paid = i.total_minor then 'paid' else 'partially_paid' end,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice.id;
  perform private.write_audit(p_organization_id, p_invoice.facility_id, 'payment.record', 'receipt', v_receipt_id,
    jsonb_build_object('receipt_number', v_number, 'invoice_number', p_invoice.invoice_number, 'total_minor', v_total,
      'currency', p_invoice.currency,
      'methods', (select jsonb_agg(distinct x ->> 'method') from jsonb_array_elements(p_parts) x)));
  return jsonb_build_object('receipt_id', v_receipt_id, 'receipt_number', v_number);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Settled, and who may approve
-- ---------------------------------------------------------------------------
-- Paid, waived or invoiced to pay later: nothing is due now and no waiver waits.
create function private.visit_settled(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select not exists (select 1 from public.visit_waivers w where w.visit_id = p_visit.id and w.status = 'pending')
     and not exists (select 1 from public.invoices i
                     where i.organization_id = p_visit.organization_id and i.visit_id = p_visit.id
                       and i.billed_later_at is null
                       and ((i.status = 'draft' and i.total_minor > 0)
                            or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor)));
$$;

-- Another member's permission (app.has_permission is for the caller only). Active members only.
create function private.member_has_permission(p_organization_id uuid, p_user uuid, p_permission text) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.memberships m
                 join public.membership_roles mr on mr.membership_id = m.id
                 join public.role_permissions rp on rp.role_id = mr.role_id
                 where m.organization_id = p_organization_id and m.user_id = p_user and m.status = 'active'
                   and rp.permission_key = p_permission);
$$;

-- Something to waive: a draft with lines, or a bill with money due and nothing paid.
create function private.visit_waivable(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.invoices i
                 where i.organization_id = p_visit.organization_id and i.visit_id = p_visit.id and i.billed_later_at is null
                   and ((i.status = 'draft' and i.total_minor > 0)
                        or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor)));
$$;

-- The people the desk may ask to approve a waiver: discount.approve, at this site, not the person asking.
create function public.list_waiver_approvers(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
begin
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'payment.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', x.full_name) order by x.full_name)
    from (select distinct m.user_id, pr.full_name
          from public.memberships m join public.profiles pr on pr.id = m.user_id
          where m.organization_id = p_organization_id and m.status = 'active' and m.user_id <> v_user
            and private.member_has_permission(p_organization_id, m.user_id, 'discount.approve')) x), '[]'::jsonb);
end $$;

-- Asks for a waiver (pending until approved). Checks only; the caller locked the visit.
create function private.request_waiver(p_visit public.visits, p_reason text, p_approver uuid, p_user uuid)
returns public.visit_waivers
language plpgsql set search_path = '' as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_waiver public.visit_waivers;
begin
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'WAIVER_REASON_REQUIRED'; end if;
  if p_approver is null then raise exception 'WAIVER_APPROVER_REQUIRED'; end if;
  if p_approver = p_user then raise exception 'SELF_APPROVAL'; end if;
  if not private.member_has_permission(p_visit.organization_id, p_approver, 'discount.approve') then
    raise exception 'NOT_AN_APPROVER';
  end if;
  if p_visit.status = 'cancelled' then raise exception 'INVALID_TRANSITION'; end if;
  if exists (select 1 from public.visit_waivers w where w.visit_id = p_visit.id and w.status = 'pending') then
    raise exception 'WAIVER_PENDING';
  end if;
  if not private.visit_waivable(p_visit) then raise exception 'NOTHING_TO_WAIVE'; end if;
  if exists (select 1 from public.invoices i where i.visit_id = p_visit.id and i.status = 'partially_paid') then
    raise exception 'NOT_WAIVABLE';
  end if;
  insert into public.visit_waivers (organization_id, facility_id, visit_id, reason, requested_by, approver_id)
    values (p_visit.organization_id, p_visit.facility_id, p_visit.id, v_reason, p_user, p_approver)
    returning * into v_waiver;
  update public.visits v set pay_choice = 'waived', updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit.id;
  perform private.write_audit(p_visit.organization_id, p_visit.facility_id, 'visit.waiver_request', 'visit', p_visit.id,
    jsonb_build_object('ticket', private.service_label(p_visit), 'waiver_id', v_waiver.id));
  return v_waiver;
end $$;

create function public.request_visit_waiver(p_organization_id uuid, p_visit_id uuid, p_reason text, p_approver uuid,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'reason', p_reason,
                       'approver', p_approver);
  v_existing jsonb;
  v_visit public.visits;
  v_waiver public.visit_waivers;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('request_visit_waiver', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'payment.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  v_waiver := private.request_waiver(v_visit, p_reason, p_approver, v_user);
  v_response := jsonb_build_object('waiver_id', v_waiver.id, 'status', v_waiver.status, 'pay_choice', 'waived');
  perform private.idempotency_store('request_visit_waiver', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The fee of the visit is waived (replaced from 20270218000001, now with the waiver's reason): a draft keeps its lines
-- with a 100 % discount and is issued as paid (total 0); an issued bill with nothing paid is voided (its lines stay).
drop function private.waive_visit_bills(public.visits, uuid);
create function private.waive_visit_bills(p_visit public.visits, p_user uuid, p_reason text) returns integer
language plpgsql set search_path = '' as $$
declare
  v_invoice public.invoices;
  v_count integer := 0;
  v_subtotal bigint;
begin
  perform 1 from public.invoices i where i.visit_id = p_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  for v_invoice in
    select * from public.invoices i where i.visit_id = p_visit.id and i.status in ('draft', 'issued', 'partially_paid')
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

-- Approve or reject: someone with discount.approve who did not ask. Approved: the bills are waived and a 0 receipt
-- "Waived" is made (numbered like every receipt, on the approver's open register if any). Rejected: the bills are
-- issued, so what is owed shows in Finance → Unpaid.
create function public.decide_visit_waiver(p_organization_id uuid, p_waiver_id uuid, p_approve boolean, p_note text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'waiver', p_waiver_id, 'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_waiver public.visit_waivers;
  v_visit public.visits;
  v_number text;
  v_receipt uuid;
  v_currency text;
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

  if p_approve then
    perform private.waive_visit_bills(v_visit, v_user, v_waiver.reason);
    select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
    v_number := private.next_billing_number(p_organization_id, v_visit.facility_id, 'receipt');
    insert into public.receipts (organization_id, facility_id, patient_id, receipt_number, currency, total_minor,
        received_by, visit_id, waiver_id)
      values (p_organization_id, v_visit.facility_id, v_visit.patient_id, v_number, v_currency, 0, v_user, v_visit.id,
              v_waiver.id)
      returning id into v_receipt;
    update public.visit_waivers w set status = 'approved', decided_by = v_user, decided_at = now(), decision_note = v_note,
        receipt_id = v_receipt
      where w.id = v_waiver.id;
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'payment.waived', 'receipt', v_receipt,
      jsonb_build_object('receipt_number', v_number, 'total_minor', 0, 'currency', v_currency, 'waiver_id', v_waiver.id));
  else
    update public.visit_waivers w set status = 'rejected', decided_by = v_user, decided_at = now(), decision_note = v_note
      where w.id = v_waiver.id;
    perform private.issue_visit_bills(v_visit, v_user);
    update public.visits v set pay_choice = 'unpaid' where v.id = v_visit.id;
  end if;
  update public.visits v set updated_at = now(), row_version = v.row_version + 1 where v.id = v_visit.id;
  perform private.write_audit(p_organization_id, v_visit.facility_id,
    case when p_approve then 'visit.waiver_approve' else 'visit.waiver_reject' end, 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'waiver_id', v_waiver.id));

  v_response := jsonb_build_object('waiver_id', v_waiver.id, 'status', case when p_approve then 'approved' else 'rejected' end,
    'receipt_id', v_receipt, 'receipt_number', v_number);
  perform private.idempotency_store('decide_visit_waiver', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Waivers waiting for a decision (Finance → Approvals), for people with discount.approve.
create function public.list_pending_waivers(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
begin
  perform private.require_permission(p_organization_id, 'discount.approve');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', w.id, 'visit_id', w.visit_id, 'reason', w.reason, 'requested_at', w.requested_at,
             'requested_by_name', rq.full_name, 'approver_name', ap.full_name, 'can_decide', w.requested_by <> v_user,
             'ticket', private.service_label(v), 'facility_name', f.name,
             'due_minor', (private.visit_payment(v) ->> 'due_minor')::bigint,
             'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id),
             'patient', jsonb_build_object('id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                                           'given_names', p.given_names))
           order by w.requested_at)
    from public.visit_waivers w
    join public.visits v on v.id = w.visit_id
    join public.patients p on p.id = v.patient_id
    join public.facilities f on f.id = w.facility_id
    join public.profiles rq on rq.id = w.requested_by
    join public.profiles ap on ap.id = w.approver_id
    where w.organization_id = p_organization_id and w.status = 'pending'
      and app.can_access_facility(p_organization_id, w.facility_id)), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Prices from the price list: Imaging has a check-in service too
-- ---------------------------------------------------------------------------
alter table public.visit_type_services drop constraint visit_type_services_visit_type_check;
alter table public.visit_type_services add constraint visit_type_services_visit_type_check
  check (visit_type in ('consultation', 'follow_up', 'emergency', 'procedure', 'imaging_only'));

create or replace function public.set_visit_type_service(
  p_organization_id uuid, p_visit_type text, p_service_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'type', p_visit_type, 'service', p_service_id);
  v_existing jsonb;
  v_service public.services;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_visit_type_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'service.catalog.manage');
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'procedure', 'imaging_only') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if p_service_id is null then
    delete from public.visit_type_services m where m.organization_id = p_organization_id and m.visit_type = p_visit_type;
  else
    select * into v_service from public.services s where s.organization_id = p_organization_id and s.id = p_service_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_service.archived_at is not null then raise exception 'SERVICE_ARCHIVED'; end if;
    insert into public.visit_type_services (organization_id, visit_type, service_id, updated_by)
      values (p_organization_id, p_visit_type, p_service_id, v_user)
      on conflict (organization_id, visit_type)
        do update set service_id = excluded.service_id, updated_at = now(), updated_by = excluded.updated_by;
  end if;
  perform private.write_audit(p_organization_id, null, 'billing.check_in_service_set', 'organization', p_organization_id,
    jsonb_build_object('visit_type', p_visit_type, 'service_id', p_service_id));
  v_response := public.list_visit_type_services(p_organization_id);
  perform private.idempotency_store('set_visit_type_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The check-in line (replaced from 20270222000001): Imaging walk-ins get theirs too; Lab and Pharmacy bill per test or
-- medicine on the same visit bill.
create or replace function private.bill_visit_at_check_in() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_service public.services;
  v_price public.service_prices;
  v_currency text;
  v_invoice uuid;
begin
  if new.visit_type in ('lab_only', 'pharmacy_only') or not private.billing_in_use(new.organization_id) then return null; end if;
  select o.default_currency into v_currency from public.organizations o where o.id = new.organization_id;
  select s.* into v_service from public.visit_type_services m
    join public.services s on s.organization_id = m.organization_id and s.id = m.service_id
    where m.organization_id = new.organization_id and m.visit_type = new.visit_type and s.archived_at is null;
  if found then
    v_price := private.current_price(v_service.id);
    if v_price.id is null or v_price.currency <> v_currency then v_service := null; end if;
  end if;

  insert into public.invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by)
    values (new.organization_id, new.facility_id, new.id, new.patient_id, v_currency, new.created_by)
    returning id into v_invoice;
  perform private.write_audit(new.organization_id, new.facility_id, 'invoice.create', 'invoice', v_invoice,
    jsonb_build_object('visit_ticket', new.ticket_number, 'source', 'check_in'));
  if v_service.id is null then return null; end if;

  insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
      line_total_minor, added_by)
    values (new.organization_id, v_invoice, v_service.id, v_service.name, v_price.amount_minor, 1, v_price.amount_minor,
            new.created_by);
  update public.invoices i set total_minor = v_price.amount_minor, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice;
  perform private.write_audit(new.organization_id, new.facility_id, 'invoice.item_add', 'invoice', v_invoice,
    jsonb_build_object('category', v_service.category, 'quantity', 1, 'line_total_minor', v_price.amount_minor,
                       'source', 'check_in'));
  return null;
end $$;

-- A priced check-in needs its price: NO_PRICE when the clinic bills but has no price for this kind of visit. Urgent
-- visits are never held (emergency care is not blocked by software).
create function private.require_check_in_price(p_organization_id uuid, p_visit_type text, p_urgent boolean) returns void
language plpgsql stable set search_path = '' as $$
begin
  if coalesce(p_urgent, false) or p_visit_type in ('lab_only', 'pharmacy_only')
     or not private.billing_in_use(p_organization_id) then
    return;
  end if;
  if private.visit_type_fee(p_organization_id, p_visit_type) is null then raise exception 'NO_SERVICE_PRICE'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Check in (replaced from 20270219000001): + Waive (reason and approver) instead of Free; the price must exist.
--    The two new arguments come last with a default, so earlier callers keep working.
-- ---------------------------------------------------------------------------
drop function public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text);
create function public.arrive_visit(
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
  v_due bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('arrive_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_settle is null or p_settle not in ('pay', 'bill', 'waive', 'none') then raise exception 'INVALID_REQUEST'; end if;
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
  -- Prepaid appointments already hold their money: they need no price check.
  if private.appointment_prepaid(v_a.id) = 0 then
    perform private.require_check_in_price(p_organization_id, v_type, p_urgent);
  end if;

  v_visit := private.open_visit(p_organization_id, v_facility, v_patient, v_type,
                                case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, v_assigned, v_user);
  update public.visits v set line_number = private.next_line_number(v_visit),
      appointment_id = v_a.id,
      pay_choice = case p_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'waive' then 'waived' else 'unpaid' end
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
  v_due := (private.visit_payment(v_visit) ->> 'due_minor')::bigint;
  if p_settle = 'pay' then
    if v_due > 0 then
      perform public.take_visit_payment(p_organization_id, v_visit.id, p_method, p_provider, p_reference,
                                        p_idempotency_key || ':pay');
    end if;
  elsif p_settle = 'bill' then
    if v_due > 0 then
      perform public.bill_visit_later(p_organization_id, v_visit.id, p_payer_kind, p_payer_name, p_due_on,
                                      p_idempotency_key || ':bill');
    end if;
  elsif p_settle = 'waive' then
    -- The bill stays a draft until the approver decides (a rejection issues it).
    select * into v_visit from public.visits v where v.id = v_visit.id;
    perform private.request_waiver(v_visit, p_waive_reason, p_waive_approver, v_user);
  else
    perform private.issue_visit_bills(v_visit, v_user);
  end if;
  if v_used > 0 and (private.visit_payment(v_visit) ->> 'due_minor')::bigint = 0 and p_settle in ('pay', 'none') then
    update public.visits v set pay_choice = 'paid' where v.id = v_visit.id;
  end if;
  select * into v_visit from public.visits v where v.id = v_visit.id;
  perform private.write_audit(p_organization_id, v_facility, 'visit.arrived', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'appointment_id', v_a.id, 'service_label', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice,
    'line_number', v_visit.line_number);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- An Unpaid card settled later (replaced from 20270218000001): Invoice only. Free became Waive (request_visit_waiver).
create or replace function public.settle_visit(p_organization_id uuid, p_visit_id uuid, p_settle text, p_payer_kind text,
  p_payer_name text, p_due_on date, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'settle', p_settle,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('settle_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_settle is distinct from 'bill' then raise exception 'INVALID_REQUEST'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  perform public.bill_visit_later(p_organization_id, p_visit_id, p_payer_kind, p_payer_name, p_due_on, p_idempotency_key || ':bill');
  update public.visits v set pay_choice = 'invoiced', updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'pay_choice', v_visit.pay_choice);
  perform private.idempotency_store('settle_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Imaging walk-ins need their price too (replaced from 20270222000001, with the price check only).
create or replace function public.check_in_service(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_service text, p_urgent boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'service', p_service, 'urgent', p_urgent);
  v_existing jsonb;
  v_tz text;
  v_date date;
  v_patient public.patients;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'lab.walk_in')
          or app.has_permission(p_organization_id, 'pharmacy.dispense')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_service is null or p_service not in ('lab', 'pharmacy', 'imaging') then raise exception 'INVALID_REQUEST'; end if;
  if not (private.can_arrive(p_organization_id)
          or (p_service = 'lab' and app.has_permission(p_organization_id, 'lab.walk_in'))
          or (p_service = 'pharmacy' and app.has_permission(p_organization_id, 'pharmacy.dispense'))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not private.service_enabled(p_organization_id, p_service) then raise exception 'SERVICE_OFF'; end if;
  perform private.require_check_in_price(p_organization_id, p_service || '_only', p_urgent);
  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  v_date := (now() at time zone v_tz)::date;
  begin
    insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
        waiting_for, service, created_by)
      values (p_organization_id, p_facility_id, p_patient_id,
        private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date,
        p_service || '_only', case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, p_service, p_service, v_user)
      returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', p_service));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority, 'service', p_service,
                       'number', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('service', v_visit.service,
    'service_label', private.service_label(v_visit));
  perform private.idempotency_store('check_in_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 7. One patient per doctor
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from public.visits v where v.status = 'in_care' and v.waiting_for = 'doctor'
               and v.with_membership_id is not null
             group by v.with_membership_id having count(*) > 1) then
    raise exception 'Some doctors have more than one patient in the room. End or send back those visits, then run this migration again.';
  end if;
end $$;
create unique index visits_one_patient_per_doctor on public.visits (with_membership_id)
  where status = 'in_care' and waiting_for = 'doctor' and with_membership_id is not null;

-- The same two rules on every path that moves a visit (move_visit, advance_visit, end_visit, leave_queue, ...):
-- * a doctor who already has a patient in the room → DOCTOR_BUSY (a clear code instead of the index error);
-- * a visit reaches Done only when its bill is settled. When the doctor ends the visit or a desk clears the last
--   tag with money still due, the visit stays on the board with the stop "cashier"; a direct "close" is refused with
--   NOT_SETTLED. "Patient left" records a reason and is not held, nor are jobs without a signed-in user (the nightly
--   close of the day).
create function private.visits_queue_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'in_care' and new.waiting_for = 'doctor' and new.with_membership_id is not null
     and (old.status is distinct from 'in_care' or old.waiting_for is distinct from 'doctor'
          or old.with_membership_id is distinct from new.with_membership_id) then
    perform pg_advisory_xact_lock(hashtextextended('doctor-room:' || new.with_membership_id::text, 0));
    if exists (select 1 from public.visits v
               where v.with_membership_id = new.with_membership_id and v.id <> new.id
                 and v.status = 'in_care' and v.waiting_for = 'doctor') then
      raise exception 'DOCTOR_BUSY';
    end if;
  end if;

  if old.left_queue_at is null and new.left_queue_at is not null and new.status = 'clinically_closed'
     and new.left_reason is null and new.outcome is distinct from 'left_open' and auth.uid() is not null then
    if private.visit_settled(new) then
      new.left_reason := 'finished';
    elsif old.status <> 'clinically_closed' or old.closed_at = now() or old.after_lab or old.after_pharmacy then
      -- (closed_at = now(): closed earlier in this same transaction, as end_visit does in two steps)
      -- The doctor ends the visit, or a desk clears the last tag: the patient goes on to the cashier.
      new.left_queue_at := null;
      new.next_stop := coalesce(new.next_stop, 'cashier');
    else
      raise exception 'NOT_SETTLED';
    end if;
  end if;
  return new;
end $$;
create trigger visits_queue_rules before update on public.visits
  for each row execute function private.visits_queue_rules();

-- "Close visit" from the older queue (replaced from 20270213000001): the desk says the patient has gone, so the visit
-- leaves at once, money due or not (the bill stays in Finance). Recorded as left after being seen.
create or replace function public.leave_queue(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'reason', p_reason);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('leave_queue', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_reason is null or p_reason not in ('left', 'unpaid') then raise exception 'INVALID_REQUEST'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null then raise exception 'INVALID_TRANSITION'; end if;

  update public.visits v set left_queue_at = now(), left_reason = 'finished', next_stop = null, updated_at = now(),
         row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'left_queue', v_user, jsonb_build_object('reason', p_reason));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.left_queue', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'reason', p_reason));

  v_response := private.visit_json(v_visit) || jsonb_build_object('left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('leave_queue', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Call in (replaced from 20270221000001). The doctor is the caller when they are a doctor, else the doctor named
-- (p_doctor_membership_id), else the visit's assigned or booked doctor; none → DOCTOR_REQUIRED. A doctor who already
-- has a patient in the room → DOCTOR_BUSY. Vital signs and payment never hold anyone.
drop function public.start_visit(uuid, uuid, integer, text);
create function public.start_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text, p_doctor_membership_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'doctor', p_doctor_membership_id);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_doctor boolean;
  v_target uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_doctor := app.has_permission(p_organization_id, 'visit.close_clinical');
  if not (v_doctor or app.has_permission(p_organization_id, 'triage.record') or private.can_arrive(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'checked_in' or v_visit.waiting_for not in ('triage', 'doctor') then
    raise exception 'INVALID_TRANSITION';
  end if;
  v_target := case when p_doctor_membership_id is not null then p_doctor_membership_id
                   when v_doctor then v_me else v_visit.assigned_membership_id end;
  if v_target is null then raise exception 'DOCTOR_REQUIRED'; end if;
  if not private.is_site_clinician(p_organization_id, v_visit.facility_id, v_target) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  -- Serialise calls for one doctor, then check the room.
  perform pg_advisory_xact_lock(hashtextextended('doctor-room:' || v_target::text, 0));
  if exists (select 1 from public.visits v where v.with_membership_id = v_target and v.status = 'in_care'
               and v.waiting_for = 'doctor' and v.id <> p_visit_id) then
    raise exception 'DOCTOR_BUSY';
  end if;

  update public.visits v set status = 'in_care', waiting_for = 'doctor', with_membership_id = v_target,
      called_at = now(), updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'called', v_user,
            jsonb_build_object('vitals', private.has_vitals(p_visit_id), 'unpaid', v_visit.pay_choice = 'unpaid',
                               'sent', v_target <> v_me));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.called', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'status', v_visit.status, 'sent', v_target <> v_me));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('start_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 8. The ticket never changes: after the doctor, Lab and Pharmacy show the visit's own number (replaced from
--    20270223000001; no new number is taken).
-- ---------------------------------------------------------------------------
create or replace function private.after_label(p_visit public.visits, p_service text) returns text
language sql stable set search_path = '' as $$
  select private.service_label(p_visit);
$$;

-- ---------------------------------------------------------------------------
-- 9. After the doctor: "Send on" and the next stop
-- ---------------------------------------------------------------------------
-- With doctor → Send on: the visit ends (finish_visit: outcome, follow-up) and goes to its next stop. "done" leaves the
-- board when the bill is settled, else the patient goes to the cashier first.
create function public.send_visit_on(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_outcome text, p_next_stop text,
  p_follow_up_on date, p_follow_up_at timestamptz, p_follow_up_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'outcome', p_outcome, 'stop', p_next_stop, 'on', p_follow_up_on, 'at', p_follow_up_at,
                       'note', p_follow_up_note);
  v_existing jsonb;
  v_visit public.visits;
  v_done boolean;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('send_visit_on', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'visit.close_clinical') or app.has_permission(p_organization_id, 'triage.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_next_stop is null or p_next_stop not in ('lab', 'imaging', 'pharmacy', 'cashier', 'done') then
    raise exception 'INVALID_REQUEST';
  end if;

  -- finish_visit checks the person, the site and the visit; the checks below roll it back if they fail.
  perform public.finish_visit(p_organization_id, p_visit_id, p_row_version, p_outcome, p_next_stop = 'lab',
    p_next_stop = 'pharmacy', p_follow_up_on, p_follow_up_at, null, p_follow_up_note, p_idempotency_key || ':finish');
  if p_next_stop = 'lab' and not private.has_lab_order(p_visit_id) then raise exception 'NO_LAB_ORDER'; end if;
  if p_next_stop = 'pharmacy' and not private.has_prescription(p_visit_id) then raise exception 'NO_PRESCRIPTION'; end if;

  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  v_done := p_next_stop = 'done' and private.visit_settled(v_visit);
  update public.visits v set
      next_stop = case when v_done then null when p_next_stop = 'done' then 'cashier' else p_next_stop end,
      left_queue_at = case when v_done then now() end,
      left_reason = case when v_done then 'finished' end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.send_on', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'next_stop', coalesce(v_visit.next_stop, 'done')));
  v_response := private.visit_json(v_visit) || jsonb_build_object('next_stop', v_visit.next_stop,
    'left_queue_at', v_visit.left_queue_at, 'flow', private.visit_flow(v_visit));
  perform private.idempotency_store('send_visit_on', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- After consultation: move the patient to another stop (Lab needs tests asked; Pharmacy a prescription).
create function public.set_next_stop(p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_next_stop text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'stop', p_next_stop);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_next_stop', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_next_stop is null or p_next_stop not in ('lab', 'imaging', 'pharmacy', 'cashier') then raise exception 'INVALID_REQUEST'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null then raise exception 'INVALID_TRANSITION'; end if;
  if p_next_stop = 'lab' and not private.has_lab_order(p_visit_id) then raise exception 'NO_LAB_ORDER'; end if;
  if p_next_stop = 'pharmacy' and not private.has_prescription(p_visit_id) then raise exception 'NO_PRESCRIPTION'; end if;
  update public.visits v set next_stop = p_next_stop,
      after_lab = v.after_lab or p_next_stop = 'lab', after_pharmacy = v.after_pharmacy or p_next_stop = 'pharmacy',
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'next_stop', v_user, jsonb_build_object('stop', p_next_stop));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.next_stop', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'next_stop', p_next_stop));
  v_response := private.visit_json(v_visit) || jsonb_build_object('next_stop', v_visit.next_stop);
  perform private.idempotency_store('set_next_stop', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

alter table public.queue_events drop constraint queue_events_event_check;
alter table public.queue_events add constraint queue_events_event_check
  check (event in ('checked_in', 'called', 'sent_to_doctor', 'returned_to_queue', 'closed', 'cancelled',
                   'assignment_changed', 'reopened', 'left_queue', 'sent_back', 'tag_cleared', 'next_stop'));

-- After consultation → Finish (replaced from 20270223000001): once the lab and pharmacy work is complete AND the bill
-- is settled (NOT_SETTLED otherwise). Works for any stop, not only lab and pharmacy.
create or replace function public.complete_after_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('complete_after_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null then raise exception 'INVALID_TRANSITION'; end if;
  if private.after_incomplete(v_visit) then raise exception 'NOT_COMPLETE'; end if;
  if not private.visit_settled(v_visit) then raise exception 'NOT_SETTLED'; end if;

  update public.visits v set after_lab = false, after_pharmacy = false, next_stop = null, left_queue_at = now(),
      left_reason = 'finished', updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'tag_cleared', v_user, jsonb_build_object('tag', 'all'));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.after_done', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('after_lab', false, 'after_pharmacy', false,
    'left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('complete_after_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Lab, Pharmacy and Imaging walk-ins: Done (replaced from 20270222000001) only with a settled bill (Lab added here).
create or replace function public.finish_service_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('finish_service_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'pharmacy.dispense')
          or app.has_permission(p_organization_id, 'lab.walk_in') or app.has_permission(p_organization_id, 'triage.record')
          or app.has_permission(p_organization_id, 'visit.close_clinical')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not (private.can_arrive(p_organization_id)
          or (v_visit.service = 'pharmacy' and app.has_permission(p_organization_id, 'pharmacy.dispense'))
          or (v_visit.service = 'lab' and app.has_permission(p_organization_id, 'lab.walk_in'))
          or (v_visit.service = 'imaging' and (app.has_permission(p_organization_id, 'triage.record')
                                               or app.has_permission(p_organization_id, 'visit.close_clinical')))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.service not in ('lab', 'pharmacy', 'imaging') or v_visit.status <> 'checked_in' or v_visit.waiting_for <> v_visit.service then
    raise exception 'INVALID_TRANSITION';
  end if;
  if not private.visit_settled(v_visit) then raise exception 'NOT_SETTLED'; end if;
  update public.visits v set status = 'clinically_closed', outcome = 'home', closed_at = now(), closed_by = v_user,
      left_queue_at = now(), left_reason = 'finished', next_stop = null, updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'closed', v_user, jsonb_build_object('service', v_visit.service));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.service_done', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'service', v_visit.service, 'number', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('service_label', private.service_label(v_visit));
  perform private.idempotency_store('finish_service_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- "Patient left", with a reason kept for reports. Waiting (not yet seen): left_before_seen, the visit is cancelled.
-- After the consultation: finished or referred, the patient leaves the board (what is owed stays in Finance → Unpaid).
create function public.patient_left(p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_reason text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'reason', p_reason);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('patient_left', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')
          or private.can_arrive(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_reason is null or p_reason not in ('left_before_seen', 'finished', 'referred') then raise exception 'INVALID_REQUEST'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;

  if p_reason = 'left_before_seen' then
    if v_visit.status <> 'checked_in' then raise exception 'INVALID_TRANSITION'; end if;
    update public.visits v set status = 'cancelled', cancelled_at = now(), cancel_reason = 'left_without_being_seen',
        left_reason = p_reason, left_queue_at = now(), next_stop = null, updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit_id returning * into v_visit;
  else
    if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null then
      raise exception 'INVALID_TRANSITION';
    end if;
    perform private.issue_visit_bills(v_visit, v_user);
    update public.visits v set left_reason = p_reason, left_queue_at = now(), next_stop = null,
        after_lab = false, after_pharmacy = false, updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit_id returning * into v_visit;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'left_queue', v_user, jsonb_build_object('reason', p_reason));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.left_queue', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'reason', p_reason));
  v_response := private.visit_json(v_visit) || jsonb_build_object('left_reason', v_visit.left_reason,
    'left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('patient_left', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Pay before service
-- ---------------------------------------------------------------------------
-- Lab (replaced from 20270210000001): samples wait for payment whatever the clinic's payment timing; urgent never waits.
create or replace function private.lab_unpaid_before_sample(p_order public.lab_orders, p_item_ids uuid[]) returns boolean
language sql stable set search_path = '' as $$
  select not p_order.urgent
     and not coalesce((select v.priority = 'urgent' from public.visits v where v.id = p_order.visit_id), false)
     and private.billing_in_use(p_order.organization_id)
     and exists (select 1 from public.lab_order_items it join public.invoices i on i.id = it.invoice_id
                 where it.order_id = p_order.id and it.id = any (p_item_ids) and it.status <> 'cancelled'
                   and it.invoice_item_id is not null and i.status not in ('paid', 'void'));
$$;

-- Pharmacy: the medicine chosen for each prescribed line is billed first (bill_prescription), paid or waived, then
-- given out (dispense_prescription). One bill line per prescribed line; while its bill is a draft it may be changed.
alter table public.invoice_items add constraint invoice_items_org_id unique (organization_id, id);
create table public.prescription_bill_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  note_id uuid not null,
  line_index integer not null check (line_index >= 0),
  item_id uuid not null,
  quantity integer not null check (quantity between 1 and 10000),
  unit_price_minor bigint not null check (unit_price_minor > 0),
  currency char(3) not null,
  invoice_id uuid not null,
  invoice_item_id uuid not null,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (note_id, line_index),
  foreign key (organization_id, note_id) references public.clinical_notes (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  foreign key (organization_id, invoice_item_id) references public.invoice_items (organization_id, id)
);
alter table public.prescription_bill_lines enable row level security;
revoke all on public.prescription_bill_lines from anon, authenticated;

-- Must this prescription's medicine be paid before it is given? Not for urgent visits, nor when the clinic does not bill.
create function private.rx_pay_first(p_note public.clinical_notes) returns boolean
language sql stable set search_path = '' as $$
  select private.billing_in_use(p_note.organization_id)
     and not coalesce((select v.priority = 'urgent' from public.visits v where v.id = p_note.visit_id), false);
$$;

create function private.rx_bills_json(p_note_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('index', b.line_index, 'item_id', b.item_id, 'quantity', b.quantity,
           'unit_price_minor', b.unit_price_minor, 'currency', b.currency, 'invoice_status', i.status,
           'settled', i.status in ('paid', 'void')) order by b.line_index), '[]'::jsonb)
  from public.prescription_bill_lines b join public.invoices i on i.id = b.invoice_id
  where b.note_id = p_note_id;
$$;

create function public.bill_prescription(p_organization_id uuid, p_note_id uuid, p_lines jsonb, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'lines', p_lines);
  v_existing jsonb;
  v_n public.clinical_notes;
  v_meds jsonb;
  v_currency text;
  v_e jsonb;
  v_index integer;
  v_quantity integer;
  v_item public.inventory_items;
  v_service public.services;
  v_price public.service_prices;
  v_old public.prescription_bill_lines;
  v_old_invoice public.invoices;
  v_invoice uuid;
  v_invoice_item uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('bill_prescription', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  select * into v_n from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id
    and n.kind = 'consultation' and n.current_version > 0;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_n.facility_id);
  select coalesce(v.content -> 'prescriptions', '[]'::jsonb) into v_meds from public.clinical_note_versions v
    where v.note_id = v_n.id and v.version = v_n.current_version;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
     or jsonb_array_length(p_lines) > jsonb_array_length(v_meds) then
    raise exception 'INVALID_REQUEST';
  end if;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;

  for v_e in select e.value from jsonb_array_elements(p_lines) e loop
    if jsonb_typeof(v_e) <> 'object' or jsonb_typeof(v_e -> 'index') <> 'number' or jsonb_typeof(v_e -> 'quantity') <> 'number'
       or (v_e ->> 'quantity') !~ '^\d{1,5}$' or (v_e ->> 'index') !~ '^\d{1,4}$' then
      raise exception 'INVALID_REQUEST';
    end if;
    v_index := (v_e ->> 'index')::integer;
    v_quantity := (v_e ->> 'quantity')::integer;
    if v_index >= jsonb_array_length(v_meds) then raise exception 'INVALID_REQUEST'; end if;
    if v_quantity not between 1 and 10000 then raise exception 'WHOLE_UNITS'; end if;
    if private.rx_line_state(v_n.id, v_index) in ('done', 'closed') then raise exception 'ALREADY_DISPENSED'; end if;
    select * into v_item from public.inventory_items i where i.organization_id = p_organization_id
      and i.id = case when v_e ->> 'item_id' ~ '^[0-9a-fA-F-]{36}$' then (v_e ->> 'item_id')::uuid end;
    if not found or v_item.archived then raise exception 'ITEM_UNAVAILABLE'; end if;
    select * into v_service from public.services s where s.id = v_item.service_id and s.archived_at is null;
    v_price := case when v_service.id is not null then private.current_price(v_service.id) end;
    if v_price.id is null or v_price.currency <> v_currency then raise exception 'NO_PRICE'; end if;

    -- A line billed before: replaced while its bill is a draft; final once issued.
    select * into v_old from public.prescription_bill_lines b where b.note_id = v_n.id and b.line_index = v_index for update;
    if found then
      select * into v_old_invoice from public.invoices i where i.id = v_old.invoice_id for update;
      if v_old_invoice.status <> 'draft' then raise exception 'ALREADY_BILLED'; end if;
      delete from public.prescription_bill_lines b where b.id = v_old.id;
      delete from public.invoice_items it where it.id = v_old.invoice_item_id;
      update public.invoices i set total_minor = i.total_minor - v_old.unit_price_minor * v_old.quantity,
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_old.invoice_id;
    end if;

    select b.o_invoice, b.o_item into v_invoice, v_invoice_item
      from private.bill_dispensed(p_organization_id, v_n.facility_id, v_n.visit_id, v_n.patient_id, v_service,
        v_price.amount_minor, v_currency, v_quantity, v_user) b;
    insert into public.prescription_bill_lines (organization_id, note_id, line_index, item_id, quantity, unit_price_minor,
        currency, invoice_id, invoice_item_id, created_by)
      values (p_organization_id, v_n.id, v_index, v_item.id, v_quantity, v_price.amount_minor, v_currency, v_invoice,
              v_invoice_item, v_user);
  end loop;
  perform private.write_audit(p_organization_id, v_n.facility_id, 'pharmacy.bill', 'patient', v_n.patient_id,
    jsonb_build_object('lines', jsonb_array_length(p_lines)));
  v_response := private.rx_dispensing_json(v_n.id);
  perform private.idempotency_store('bill_prescription', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- One prescription as the pharmacy sees it (replaced from 20270119000001): + its bill lines and whether it must be paid
-- before it is given.
create or replace function private.rx_dispensing_json(p_note_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  with base as (
    select n.id, n.visit_id, n.patient_id, n.facility_id, v.version, v.signed_at, v.signed_by,
           coalesce(v.content -> 'prescriptions', '[]'::jsonb) as meds, n as note
    from public.clinical_notes n
    join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
    where n.id = p_note_id),
  lines as (
    select e.ordinality::integer - 1 as idx, e.value as med
    from base b, jsonb_array_elements(b.meds) with ordinality e),
  states as (
    select l.idx, l.med, private.rx_line_state(b.id, l.idx) as state from lines l, base b)
  select jsonb_build_object(
    'note_id', b.id, 'visit_id', b.visit_id, 'version', b.version, 'amended', b.version > 1, 'signed_at', b.signed_at,
    'doctor_name', (select pr.full_name from public.profiles pr where pr.id = b.signed_by),
    'facility_id', b.facility_id, 'timezone', f.timezone,
    'ticket_number', vi.ticket_number, 'ticket_date', vi.ticket_date, 'visit_status', vi.status,
    'service_label', private.service_label(vi),
    'patient', private.lab_patient_json(b.patient_id),
    'state', case when not exists (select 1 from states s where s.state in ('open', 'partial')) then 'done'
                  when exists (select 1 from states s where s.state <> 'open') then 'partial' else 'open' end,
    'pay_first', private.rx_pay_first(b.note),
    'bills', private.rx_bills_json(b.id),
    'lines', (select coalesce(jsonb_agg(s.med || jsonb_build_object('index', s.idx, 'state', s.state,
                'given', private.rx_line_given(b.id, s.idx)) order by s.idx), '[]'::jsonb) from states s))
  from base b
  join public.facilities f on f.id = b.facility_id
  join public.visits vi on vi.id = b.visit_id;
$$;

-- Give out (replaced from 20270119000001): a priced medicine is given only once its bill line (bill_prescription) is
-- paid or waived, unless the visit is urgent or the clinic does not bill (then it is billed after, as before).
create or replace function public.dispense_prescription(
  p_organization_id uuid, p_note_id uuid, p_location_id uuid, p_lines jsonb, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'location', p_location_id,
                       'lines', p_lines, 'text', p_note);
  v_existing jsonb;
  v_n public.clinical_notes;
  v_version public.clinical_note_versions;
  v_meds jsonb;
  v_location public.stock_locations;
  v_patient public.patients;
  v_today date;
  v_currency text;
  v_text text := nullif(btrim(coalesce(p_note, '')), '');
  v_dispensation uuid;
  v_e jsonb;
  v_index integer;
  v_outcome text;
  v_item public.inventory_items;
  v_quantity numeric;
  v_lot public.stock_lots;
  v_service public.services;
  v_price public.service_prices;
  v_line uuid;
  v_left numeric;
  v_invoice uuid;
  v_invoice_item uuid;
  v_seen integer[] := '{}';
  v_given integer := 0;
  v_billed bigint := 0;
  v_pay_first boolean;
  v_bill public.prescription_bill_lines;
  v_bill_status text;
  v_given_before numeric;
  v_unit bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('dispense_prescription', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');

  select * into v_n from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id
    and n.kind = 'consultation' and n.current_version > 0;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_version from public.clinical_note_versions v where v.note_id = v_n.id and v.version = v_n.current_version;
  v_meds := coalesce(v_version.content -> 'prescriptions', '[]'::jsonb);
  if jsonb_array_length(v_meds) = 0 then raise exception 'NO_PRESCRIPTION'; end if;

  select * into v_location from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_location_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_location.facility_id);
  if v_location.archived then raise exception 'LOCATION_UNAVAILABLE'; end if;
  if v_location.kind <> 'pharmacy' or v_location.facility_id <> v_n.facility_id then raise exception 'NOT_A_PHARMACY'; end if;

  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
     or jsonb_array_length(p_lines) > jsonb_array_length(v_meds) or char_length(coalesce(v_text, '')) > 300 then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_patient from public.patients p where p.id = v_n.patient_id;
  select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_n.facility_id;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  v_pay_first := private.rx_pay_first(v_n);

  insert into public.dispensations (organization_id, facility_id, location_id, patient_id, visit_id, note_id, note_version,
      note, dispensed_by)
    values (p_organization_id, v_n.facility_id, v_location.id, v_n.patient_id, v_n.visit_id, v_n.id, v_version.version,
      v_text, v_user)
    returning id into v_dispensation;

  for v_e in select e.value from jsonb_array_elements(p_lines) e loop
    if jsonb_typeof(v_e) <> 'object' or exists (select 1 from jsonb_object_keys(v_e) k
         where k not in ('index', 'outcome', 'item_id', 'quantity', 'lot_id'))
       or jsonb_typeof(v_e -> 'index') <> 'number' then
      raise exception 'INVALID_REQUEST';
    end if;
    v_index := (v_e ->> 'index')::numeric;
    if v_index::numeric <> (v_e ->> 'index')::numeric or v_index < 0 or v_index >= jsonb_array_length(v_meds)
       or v_index = any (v_seen) then
      raise exception 'INVALID_REQUEST';
    end if;
    v_seen := v_seen || v_index;
    v_outcome := v_e ->> 'outcome';
    if v_outcome is null or v_outcome not in ('full', 'partial', 'unavailable', 'declined') then
      raise exception 'INVALID_REQUEST';
    end if;
    if private.rx_line_state(v_n.id, v_index) in ('done', 'closed') then raise exception 'ALREADY_DISPENSED'; end if;
    v_line := gen_random_uuid();

    if v_outcome in ('unavailable', 'declined') then
      if v_e ? 'item_id' or v_e ? 'quantity' or v_e ? 'lot_id' then raise exception 'INVALID_REQUEST'; end if;
      insert into public.dispensation_lines (id, organization_id, dispensation_id, line_index, medicine, outcome)
        values (v_line, p_organization_id, v_dispensation, v_index, v_meds -> v_index ->> 'medicine', v_outcome);
      continue;
    end if;

    begin
      v_quantity := (v_e ->> 'quantity')::numeric;
    exception when others then raise exception 'INVALID_QUANTITY';
    end;
    perform private.check_quantity(v_quantity);
    select * into v_item from public.inventory_items i where i.organization_id = p_organization_id
      and i.id = case when v_e ->> 'item_id' ~ '^[0-9a-fA-F-]{36}$' then (v_e ->> 'item_id')::uuid end;
    if not found or v_item.archived then raise exception 'ITEM_UNAVAILABLE'; end if;

    v_service := null;
    v_price := null;
    if v_item.service_id is not null then
      select * into v_service from public.services s where s.id = v_item.service_id and s.archived_at is null;
      if v_service.id is not null then
        v_price := private.current_price(v_service.id);
        if v_price.id is null or v_price.currency <> v_currency then v_price := null; end if;
      end if;
    end if;
    if v_price.id is not null and (v_quantity <> trunc(v_quantity) or v_quantity > 10000) then
      raise exception 'WHOLE_UNITS';
    end if;

    -- The bill line made first, if any: same medicine, no more than billed, paid or waived.
    v_bill := null;
    select * into v_bill from public.prescription_bill_lines b where b.note_id = v_n.id and b.line_index = v_index;
    if v_bill.id is not null then
      if v_bill.item_id <> v_item.id then raise exception 'NOT_BILLED'; end if;
      select coalesce(sum(l.quantity), 0) into v_given_before from public.dispensation_lines l
        where l.invoice_item_id = v_bill.invoice_item_id;
      if v_given_before + v_quantity > v_bill.quantity then raise exception 'MORE_THAN_BILLED'; end if;
      select i.status into v_bill_status from public.invoices i where i.id = v_bill.invoice_id;
      if v_pay_first and v_bill_status not in ('paid', 'void') then raise exception 'NOT_PAID'; end if;
    elsif v_price.id is not null and v_pay_first then
      raise exception 'NOT_BILLED';
    end if;

    v_lot := null;
    if v_e ? 'lot_id' and jsonb_typeof(v_e -> 'lot_id') <> 'null' then
      select * into v_lot from public.stock_lots l where l.organization_id = p_organization_id and l.item_id = v_item.id
        and l.facility_id = v_n.facility_id
        and l.id = case when v_e ->> 'lot_id' ~ '^[0-9a-fA-F-]{36}$' then (v_e ->> 'lot_id')::uuid end;
      if not found then raise exception 'NOT_FOUND'; end if;
      if v_lot.expiry_date < v_today then raise exception 'BATCH_EXPIRED'; end if;
    end if;

    perform private.lock_location_item(v_location.id, v_item.id);
    v_left := private.take_stock(p_organization_id, v_n.facility_id, v_location.id, v_item.id, v_quantity, v_lot.id,
      'out', 'care', null, null, v_dispensation, v_user, 'dispensation_line', v_line);
    if v_left > 0 then raise exception 'INSUFFICIENT_STOCK'; end if;

    v_invoice := null;
    v_invoice_item := null;
    v_unit := null;
    if v_bill.id is not null then
      v_invoice := v_bill.invoice_id;
      v_invoice_item := v_bill.invoice_item_id;
      v_unit := v_bill.unit_price_minor;
    elsif v_price.id is not null then
      select b.o_invoice, b.o_item into v_invoice, v_invoice_item
        from private.bill_dispensed(p_organization_id, v_n.facility_id, v_n.visit_id, v_n.patient_id, v_service,
          v_price.amount_minor, v_currency, v_quantity::integer, v_user) b;
      v_billed := v_billed + v_price.amount_minor * v_quantity::bigint;
      v_unit := v_price.amount_minor;
    end if;
    insert into public.dispensation_lines (id, organization_id, dispensation_id, line_index, medicine, outcome, item_id,
        quantity, unit_price_minor, currency, invoice_id, invoice_item_id)
      values (v_line, p_organization_id, v_dispensation, v_index, v_meds -> v_index ->> 'medicine', v_outcome, v_item.id,
        v_quantity, v_unit, case when v_unit is not null then v_currency end, v_invoice, v_invoice_item);
    v_given := v_given + 1;
  end loop;

  perform private.write_audit(p_organization_id, v_n.facility_id, 'pharmacy.dispense', 'patient', v_n.patient_id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'dispensation_id', v_dispensation,
                       'lines', jsonb_array_length(p_lines), 'given', v_given, 'billed_minor', v_billed));
  v_response := private.rx_dispensing_json(v_n.id) || jsonb_build_object('dispensation_id', v_dispensation);
  perform private.idempotency_store('dispense_prescription', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 11. Cash from the board needs the cashier's open register (replaced from 20270214000001)
-- ---------------------------------------------------------------------------
create or replace function public.take_visit_payment(
  p_organization_id uuid, p_visit_id uuid, p_method text, p_provider text, p_reference text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'method', p_method,
                       'provider', p_provider, 'reference', p_reference);
  v_existing jsonb;
  v_visit public.visits;
  v_invoice public.invoices;
  v_receipts jsonb := '[]'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('take_visit_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'payment.record');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if p_method = 'cash' and not exists (select 1 from public.cash_sessions s
       where s.organization_id = p_organization_id and s.facility_id = v_visit.facility_id and s.cashier_id = v_user
         and s.status = 'open') then
    raise exception 'NO_OPEN_REGISTER';
  end if;
  if exists (select 1 from public.visit_waivers w where w.visit_id = p_visit_id and w.status = 'pending') then
    raise exception 'WAIVER_PENDING';
  end if;

  perform 1 from public.invoices i where i.visit_id = p_visit_id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  for v_invoice in
    select * from public.invoices i where i.visit_id = p_visit_id and i.billed_later_at is null
      and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
    order by i.created_at
  loop
    if v_invoice.status = 'draft' then
      v_invoice := private.issue_visit_draft(v_invoice, v_user, 'queue');
    end if;
    v_receipts := v_receipts || private.pay_invoice(p_organization_id, v_invoice,
      jsonb_build_array(jsonb_build_object('method', p_method, 'provider', p_provider, 'reference', p_reference,
                                           'amount_minor', v_invoice.total_minor - v_invoice.paid_minor)), v_user);
  end loop;
  if jsonb_array_length(v_receipts) = 0 then raise exception 'NOTHING_TO_PAY'; end if;

  select * into v_visit from public.visits v where v.id = p_visit_id;
  v_response := jsonb_build_object('receipts', v_receipts, 'flow', private.visit_flow(v_visit));
  perform private.idempotency_store('take_visit_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 12. The receipt (replaced from 20270125000001): + the visit's ticket, and the waiver (reason, approver).
-- ---------------------------------------------------------------------------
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
    'visit_id', v_receipt.visit_id,
    'ticket', (select private.service_label(v) from public.visits v where v.id = v_receipt.visit_id),
    'waiver', (select jsonb_build_object('reason', w.reason, 'approved_by', ap.full_name, 'requested_by', rq.full_name,
                 'approved_at', w.decided_at)
               from public.visit_waivers w join public.profiles ap on ap.id = w.decided_by
               join public.profiles rq on rq.id = w.requested_by
               where w.id = v_receipt.waiver_id),
    'clinic', (select jsonb_build_object('name', o.name, 'logo_path', o.logo_path) from public.organizations o
               where o.id = p_organization_id),
    'site', (select jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone)
             from public.facilities f where f.id = v_receipt.facility_id),
    'patient', (select jsonb_build_object('patient_number', p.patient_number, 'family_name', p.family_name,
                  'given_names', p.given_names) from public.patients p where p.id = v_receipt.patient_id),
    'counter_sale', v_receipt.patient_id is null,
    'buyer_name', (select i.buyer_name from public.payments pm join public.payment_allocations a on a.payment_id = pm.id
                   join public.invoices i on i.id = a.invoice_id
                   where pm.receipt_id = v_receipt.id and i.kind = 'counter' limit 1),
    'contact', case when v_receipt.patient_id is not null then
        (select jsonb_build_object(
           'whatsapp_phone', case when p.message_consent = 'yes' then p.whatsapp_phone end,
           'phone', p.phone_primary,
           'language', coalesce(p.message_language, p.preferred_language))
         from public.patients p where p.organization_id = p_organization_id and p.id = v_receipt.patient_id)
      else jsonb_build_object('whatsapp_phone', null, 'language', null,
        'phone', (select i.buyer_phone from public.payments pm join public.payment_allocations a on a.payment_id = pm.id
                  join public.invoices i on i.id = a.invoice_id
                  where pm.receipt_id = v_receipt.id and i.kind = 'counter' limit 1))
      end,
    'parts', (select jsonb_agg(jsonb_build_object('method', pm.method, 'provider', pm.provider, 'reference', pm.reference,
                'amount_minor', pm.amount_minor) order by pm.position)
              from public.payments pm where pm.receipt_id = v_receipt.id),
    -- A waived receipt shows the visit's waived bills (paid nothing now).
    'invoices', case when v_receipt.waiver_id is not null then
        (select jsonb_agg(private.invoice_json(i.id) || jsonb_build_object('paid_now_minor', 0) order by i.created_at)
         from public.invoices i where i.visit_id = v_receipt.visit_id and i.status in ('paid', 'void')
           and i.discount_minor + i.total_minor > 0 and i.paid_minor = 0)
      else (select jsonb_agg(private.invoice_json(x.invoice_id) || jsonb_build_object('paid_now_minor', x.amount))
            from (select a.invoice_id, sum(a.amount_minor) as amount
                  from public.payment_allocations a join public.payments pm on pm.id = a.payment_id
                  where pm.receipt_id = v_receipt.id group by a.invoice_id) x) end);
end $$;

-- ---------------------------------------------------------------------------
-- 13. The board (replaced from 20270222000001): five columns. Waiting, With doctor and After consultation (doctor
--     visits after the doctor, and Lab / Pharmacy / Imaging walk-ins); Done (today, collapsed). Each visit carries its
--     next stop, whether its bill is settled, its waiver and the doctor; the doctors with a patient in the room.
-- ---------------------------------------------------------------------------
create or replace function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_currency text;
  v_walk_in_fee bigint;
begin
  perform private.require_user();
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  v_walk_in_fee := private.visit_type_fee(p_organization_id, 'consultation');
  return jsonb_build_object(
    'today', v_today, 'timezone', v_tz, 'currency', v_currency,
    'closes_at', (select o ->> 'end' from public.facilities f, jsonb_array_elements(coalesce(f.opening_hours, '[]'::jsonb)) o
                  where f.id = p_facility_id and (o ->> 'day')::int = extract(isodow from v_today)::int limit 1),
    'walk_in_pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
    'billing_in_use', private.billing_in_use(p_organization_id),
    'services', (select coalesce(jsonb_agg(e || jsonb_build_object(
                   'price_minor', case e ->> 'service' when 'consultation' then v_walk_in_fee
                                    when 'imaging' then private.visit_type_fee(p_organization_id, 'imaging_only') end)), '[]'::jsonb)
                 from public.organizations o, jsonb_array_elements(o.queue_services) e
                 where o.id = p_organization_id and (e ->> 'enabled')::boolean),
    -- Doctors with a patient in the room (any site of the clinic): Call in is not offered for them.
    'in_room', coalesce((select jsonb_agg(jsonb_build_object('membership_id', v.with_membership_id, 'name', pr.full_name,
                   'ticket', coalesce(private.service_label(v), v.ticket_number::text), 'visit_id', v.id))
                 from public.visits v
                 join public.memberships m on m.organization_id = v.organization_id and m.id = v.with_membership_id
                 join public.profiles pr on pr.id = m.user_id
                 where v.organization_id = p_organization_id and v.status = 'in_care' and v.waiting_for = 'doctor'
                   and v.with_membership_id is not null), '[]'::jsonb),
    'booked', coalesce((
      select jsonb_agg(x.j order by x.at, x.id) from (
        select a.starts_at as at, a.id, jsonb_build_object(
                 'appointment_id', a.id, 'walk_in_id', null, 'row_version', a.row_version, 'starts_at', a.starts_at,
                 'appointment_type', a.appointment_type, 'membership_id', a.membership_id, 'doctor_name', pr.full_name,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
                 'pay_choice', a.pay_choice, 'payer_kind', a.payer_kind, 'payer_name', a.payer_name,
                 'payer_due_on', a.payer_due_on, 'prepaid_minor', private.appointment_prepaid(a.id),
                 'credit_minor', private.patient_credit(p_organization_id, p.id),
                 'fee_minor', coalesce(fee.minor, 0), 'pay_first', private.pay_first(p_organization_id, fee.minor),
                 'price_missing', private.billing_in_use(p_organization_id) and fee.minor is null,
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.appointments a
        join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
        left join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
        left join public.profiles pr on pr.id = m.user_id
        cross join lateral (select private.visit_type_fee(p_organization_id, a.appointment_type) as minor) fee
        where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
          and (a.starts_at at time zone v_tz)::date = v_today
        union all
        select c.created_at as at, c.id, jsonb_build_object(
                 'appointment_id', null, 'walk_in_id', c.id, 'row_version', c.row_version, 'starts_at', c.created_at,
                 'appointment_type', 'consultation', 'membership_id', null, 'doctor_name', null,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
                 'pay_choice', null, 'prepaid_minor', 0, 'credit_minor', private.patient_credit(p_organization_id, p.id),
                 'fee_minor', coalesce(v_walk_in_fee, 0), 'pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
                 'price_missing', private.billing_in_use(p_organization_id) and v_walk_in_fee is null,
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.walk_in_cards c
        join public.patients p on p.organization_id = c.organization_id and p.id = c.patient_id
        where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.card_date = v_today
          and c.visit_id is null and c.removed_at is null) x), '[]'::jsonb),
    'visits', coalesce((
      select jsonb_agg(x.j order by x.urgent desc, x.checked_in_at, x.ticket) from (
        select v.priority = 'urgent' as urgent, v.checked_in_at, v.ticket_number as ticket,
               private.board_visit_json(v) as j
        from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
          and ((v.status in ('checked_in', 'in_care'))
               or (v.status = 'clinically_closed' and v.left_queue_at is null and v.outcome is distinct from 'left_open'))) x),
      '[]'::jsonb),
    'done', coalesce((
      select jsonb_agg(private.board_visit_json(v) order by coalesce(v.left_queue_at, v.cancelled_at) desc)
      from public.visits v
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
        -- A cancelled visit never keeps left_queue_at (visits_left_queue); "left before being seen" still counts.
        and ((v.status = 'clinically_closed' and v.left_queue_at is not null)
             or (v.status = 'cancelled' and v.left_reason is not null))), '[]'::jsonb));
end $$;

-- One visit as a board card. No clinical content.
create function private.board_visit_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
      'visit_id', p_visit.id, 'row_version', p_visit.row_version, 'ticket_number', p_visit.ticket_number,
      'pay_choice', p_visit.pay_choice, 'visit_type', p_visit.visit_type, 'priority', p_visit.priority,
      'status', p_visit.status, 'waiting_for', p_visit.waiting_for,
      'checked_in_at', p_visit.checked_in_at, 'called_at', p_visit.called_at, 'closed_at', p_visit.closed_at,
      'left_queue_at', p_visit.left_queue_at, 'left_reason', p_visit.left_reason,
      'column', case when p_visit.left_queue_at is not null or p_visit.status = 'cancelled' then 'done'
                     when p_visit.status = 'checked_in' and p_visit.waiting_for in ('triage', 'doctor') then 'waiting'
                     when p_visit.status = 'in_care' and p_visit.waiting_for in ('triage', 'doctor') then 'with_doctor'
                     else 'after' end,
      'next_stop', case when p_visit.status in ('checked_in', 'in_care') and p_visit.waiting_for in ('lab', 'pharmacy', 'imaging')
                          then p_visit.waiting_for
                        when p_visit.next_stop is not null then p_visit.next_stop
                        when p_visit.after_lab then 'lab' when p_visit.after_pharmacy then 'pharmacy'
                        when p_visit.status = 'clinically_closed' then 'cashier' end,
      'after_lab', p_visit.after_lab, 'after_pharmacy', p_visit.after_pharmacy,
      'settled', private.visit_settled(p_visit),
      'waiver', (select w.status from public.visit_waivers w where w.visit_id = p_visit.id
                 order by w.requested_at desc limit 1),
      'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
      'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
      'dob_is_estimated', p.dob_is_estimated,
      'assigned_membership_id', p_visit.assigned_membership_id, 'assigned_name', ap.full_name,
      'with_membership_id', p_visit.with_membership_id, 'with_name', wp.full_name,
      'department_id', p_visit.department_id,
      'department_name', (select d.name from public.departments d where d.id = p_visit.department_id),
      'appointment_id', p_visit.appointment_id)
    || (private.visit_flow(p_visit) - 'journey' - 'to_pay')
  from public.patients p
  left join public.memberships am on am.organization_id = p_visit.organization_id and am.id = p_visit.assigned_membership_id
  left join public.profiles ap on ap.id = am.user_id
  left join public.memberships wm on wm.organization_id = p_visit.organization_id and wm.id = p_visit.with_membership_id
  left join public.profiles wp on wp.id = wm.user_id
  where p.id = p_visit.patient_id;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.visit_settled(public.visits), private.member_has_permission(uuid, uuid, text),
  private.visit_waivable(public.visits), private.request_waiver(public.visits, text, uuid, uuid),
  private.waive_visit_bills(public.visits, uuid, text), private.require_check_in_price(uuid, text, boolean),
  private.protect_visit_waiver(), private.rx_pay_first(public.clinical_notes), private.rx_bills_json(uuid),
  private.board_visit_json(public.visits) from public, anon, authenticated;
revoke execute on function public.list_waiver_approvers(uuid, uuid), public.request_visit_waiver(uuid, uuid, text, uuid, text),
  public.decide_visit_waiver(uuid, uuid, boolean, text, text), public.list_pending_waivers(uuid),
  public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text, text, uuid),
  public.start_visit(uuid, uuid, integer, text, uuid),
  public.send_visit_on(uuid, uuid, integer, text, text, date, timestamptz, text, text),
  public.set_next_stop(uuid, uuid, integer, text, text), public.patient_left(uuid, uuid, integer, text, text),
  public.bill_prescription(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.list_waiver_approvers(uuid, uuid), public.request_visit_waiver(uuid, uuid, text, uuid, text),
  public.decide_visit_waiver(uuid, uuid, boolean, text, text), public.list_pending_waivers(uuid),
  public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text, text, uuid),
  public.start_visit(uuid, uuid, integer, text, uuid),
  public.send_visit_on(uuid, uuid, integer, text, text, date, timestamptz, text, text),
  public.set_next_stop(uuid, uuid, integer, text, text), public.patient_left(uuid, uuid, integer, text, text),
  public.bill_prescription(uuid, uuid, jsonb, text) to authenticated;
