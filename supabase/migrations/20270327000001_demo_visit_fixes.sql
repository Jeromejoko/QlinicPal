-- Four fixes from the first demo visit (docs/feature-specs/demo-visit-fixes.md, ADR 0016).
--
-- NEEDS HUMAN REVIEW: the payment gate (financial) and what a clinician sees of a colleague's note.
--   1. "Emergency, pay later" stays pay later when no price is known; before, it was recorded as Already covered and its
--      reason was lost.
--   2. The board and the bill page say when a visit was paid in advance, so that "Paid" means money was received.
--   3. New list: the visits that went on without a price and have no bill yet (Finance → Unpaid).
--   4. Opening a visit's notes tells that a colleague has an unsigned consultation note, never its text.
-- No table, column, policy, permission or row changes. The app works before and after this file (TD-325).

-- ── 1. The payment gate ─────────────────────────────────────────────────────────────────────────────────────────
-- Whether money paid in advance, or the patient's credit, was used for this visit.
create function private.visit_prepaid(p_visit_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.prepayment_uses u where u.visit_id = p_visit_id);
$$;
revoke execute on function private.visit_prepaid(uuid) from public, anon, authenticated;

-- The body of 20270319000001; only the "nothing due" rule changes.
create or replace function private.gate_decide(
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
  if v_due = 0 and (p_outcome <> 'pay_later' or private.visit_prepaid(p_visit.id)) then
    -- Nothing to settle: the gate passes as Already covered. "Emergency, pay later" stays what was chosen, with its reason
    -- (ADR 0016): no amount is due only because no price was known. Money paid in advance does settle it.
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

-- ── 2. What the board and the bill page are told ────────────────────────────────────────────────────────────────
-- The body of 20270319000001 with `gate_prepaid`.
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
      'gate_prepaid', private.visit_prepaid(p_visit.id),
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

-- The body of 20270321000001 with `prepaid`.
create or replace function private.payment_decision_json(p_decision public.payment_decisions) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_decision.id, 'lab_order_id', p_decision.lab_order_id,
    'lab_order_number', (select o.order_number from public.lab_orders o where o.id = p_decision.lab_order_id),
    'outcome', p_decision.outcome,
    'prepaid', p_decision.lab_order_id is null and private.visit_prepaid(p_decision.visit_id), 'source', p_decision.source, 'reason', p_decision.reason,
    'payer_kind', p_decision.payer_kind, 'payer_name', p_decision.payer_name, 'due_on', p_decision.due_on,
    'amount_minor', p_decision.amount_minor, 'currency', p_decision.currency, 'method', p_decision.method,
    'invoice_ids', to_jsonb(p_decision.invoice_ids),
    'decided_at', p_decision.decided_at,
    'decided_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.decided_by),
    'requested_by_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = p_decision.requested_by));
$$;

-- ── 3. Visits with no bill yet ──────────────────────────────────────────────────────────────────────────────────
-- Visits that passed the gate with nothing due although they were to be paid later, because no price was known: not paid in
-- advance, and nothing on their bills but tests and medicines. Adding the service to the bill (Finance) takes a visit off
-- this list; the bill is then in list_unpaid_invoices. Visits recorded as Already covered before this file are found by the
-- choice kept on the visit (pay_choice); their reason was not kept.
create function public.list_unbilled_visits(p_organization_id uuid, p_facility_id uuid default null)
returns table (visit_id uuid, ticket_date date, service_label text, facility_id uuid, facility_name text, patient_id uuid,
               patient_number text, family_name text, given_names text, visit_type text, gate_reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select v.id, v.ticket_date, private.service_label(v), f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names,
           v.visit_type, d.reason
    from public.payment_decisions d
    join public.visits v on v.organization_id = d.organization_id and v.id = d.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where d.organization_id = p_organization_id and d.lab_order_id is null and d.amount_minor = 0
      and (d.outcome = 'pay_later' or (d.outcome = 'covered' and v.pay_choice = 'invoiced'))
      -- The clinic was billing: a bill was opened at check-in.
      and cardinality(d.invoice_ids) > 0
      and v.status <> 'cancelled'
      and (p_facility_id is null or v.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, v.facility_id)
      and not private.visit_prepaid(v.id)
      and not exists (select 1 from public.invoices i
                      join public.invoice_items it on it.organization_id = i.organization_id and it.invoice_id = i.id
                      join public.services s on s.organization_id = it.organization_id and s.id = it.service_id
                      where i.organization_id = v.organization_id and i.visit_id = v.id and i.status <> 'void'
                        and s.category not in ('laboratory', 'medication'))
    order by v.ticket_date, v.ticket_number, v.id
    limit 201;
end $$;
revoke execute on function public.list_unbilled_visits(uuid, uuid) from public, anon;
grant execute on function public.list_unbilled_visits(uuid, uuid) to authenticated;

-- ── 4. A colleague's unsigned note ──────────────────────────────────────────────────────────────────────────────
-- The body of 20270324000001 with `unsigned_notes`.
create or replace function public.open_visit_notes(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_patient from public.patients p where p.id = v_visit.patient_id;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'patient.notes_open', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'notes', 'ticket', v_visit.ticket_number));
  return jsonb_build_object(
    'visit', private.visit_json(v_visit) || jsonb_build_object('closed_at', v_visit.closed_at, 'outcome', v_visit.outcome,
      'facility_name', (select f.name from public.facilities f where f.id = v_visit.facility_id),
      'timezone', (select f.timezone from public.facilities f where f.id = v_visit.facility_id)),
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number, 'family_name', v_patient.family_name,
      'given_names', v_patient.given_names, 'sex', v_patient.sex, 'date_of_birth', v_patient.date_of_birth,
      'dob_is_estimated', v_patient.dob_is_estimated),
    'allergies', coalesce((select jsonb_agg(jsonb_build_object('label', b.label, 'severity', b.severity) order by b.label)
                           from public.patient_background_items b
                           where b.organization_id = p_organization_id and b.patient_id = v_patient.id and b.kind = 'allergy'
                             and b.removed_at is null), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(private.note_json(n) order by n.started_at)
                       from public.clinical_notes n
                       where n.visit_id = v_visit.id and (n.current_version > 0 or n.author_user_id = auth.uid())), '[]'::jsonb),
    -- Consultation notes a colleague started and has not signed: who and since when, never the text (ADR 0016).
    'unsigned_notes', coalesce((select jsonb_agg(jsonb_build_object(
                                  'author_name', (select pr.full_name from public.profiles pr where pr.id = n.author_user_id),
                                  'started_at', n.started_at) order by n.started_at)
                                from public.clinical_notes n
                                where n.visit_id = v_visit.id and n.kind = 'consultation' and n.current_version = 0
                                  and n.author_user_id <> auth.uid()), '[]'::jsonb),
    'can_write_consultation', app.has_permission(p_organization_id, 'visit.close_clinical')
                              and app.has_permission(p_organization_id, 'clinical.write'),
    'can_write_nursing', app.has_permission(p_organization_id, 'triage.record')
                         and app.has_permission(p_organization_id, 'clinical.write'),
    'can_prescribe', app.has_permission(p_organization_id, 'prescription.create'),
    -- Screen standard, phase 3: what Finish needs, and the visit before this one.
    'finish', jsonb_build_object('stage', private.visit_stage(v_visit), 'service', v_visit.service,
      'service_label', private.service_label(v_visit), 'lab_wait', private.visit_lab_wait(v_visit),
      'doctor_membership_id', coalesce(v_visit.with_membership_id, v_visit.assigned_membership_id),
      'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id)),
    'last_visit', private.last_visit_json(v_visit));
end $$;
