-- Queue board buttons (docs/feature-specs/queue-board-buttons.md).
-- 1. The board shows when vital signs were taken ("Vitals ✓ 09:42"): visit_flow gains vitals_at.
-- 2. "Send to doctor": the desk, the nurse or the doctor may press it (was the doctor alone). Pressed by someone who
--    is not a doctor, the visit goes to the doctor it was booked or assigned with.
-- 3. Cancelling an appointment for "Other" needs a short note.

-- ---------------------------------------------------------------------------
-- 1. One status for a visit (replaced from 20270214000001): + vitals_at, the latest vital signs not struck out.
-- ---------------------------------------------------------------------------
create or replace function private.visit_flow(p_visit public.visits) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_lab uuid;
  v_rx uuid;
  v_due boolean;
  v_today date;
  v_pay jsonb;
  v_journey text;
begin
  select o.id into v_lab from public.lab_orders o
    where o.visit_id = p_visit.id
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id
                    and it.status in ('requested', 'collected', 'resulted'))
    order by o.created_at limit 1;
  select n.id into v_rx from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    where n.visit_id = p_visit.id and n.kind = 'consultation' and n.current_version > 0
      and jsonb_array_length(coalesce(cv.content -> 'prescriptions', '[]'::jsonb)) > 0
      and private.rx_dispensing_json(n.id) ->> 'state' <> 'done'
    order by cv.signed_at limit 1;
  v_due := exists (select 1 from public.invoices i where i.visit_id = p_visit.id and i.total_minor > i.paid_minor
                     and i.status <> 'void');
  v_pay := private.visit_payment(p_visit);
  if p_visit.status = 'clinically_closed' and p_visit.left_queue_at is null then
    v_today := (now() at time zone private.site_timezone(p_visit.organization_id, p_visit.facility_id))::date;
  end if;
  v_journey := case
    when p_visit.status = 'cancelled' then 'cancelled'
    when p_visit.waiting_for = 'lab' and p_visit.status in ('checked_in', 'in_care') then 'after_doctor'
    when p_visit.status = 'checked_in' then case when p_visit.waiting_for = 'doctor' then 'waiting_doctor' else 'waiting_nurse' end
    when p_visit.status = 'in_care' then 'being_seen'
    when p_visit.left_queue_at is null
         and (p_visit.ticket_date >= v_today or v_lab is not null or v_rx is not null or v_due) then 'after_doctor'
    else 'done' end;
  return jsonb_build_object('journey', v_journey, 'lab_order_id', v_lab, 'rx_note_id', v_rx, 'to_pay', v_due,
    'pay_tag', v_pay ->> 'pay_tag', 'due_minor', (v_pay ->> 'due_minor')::bigint,
    'invoiced_minor', (v_pay ->> 'invoiced_minor')::bigint, 'payer_kind', v_pay ->> 'payer_kind',
    'currency', v_pay ->> 'currency', 'fee_missing', (v_pay ->> 'fee_missing')::boolean,
    'has_vitals', private.has_vitals(p_visit.id), 'payment_required', private.payment_required(p_visit),
    'vitals_at', (select max(s.recorded_at) from public.vital_signs s where s.visit_id = p_visit.id and s.struck_at is null));
end $$;


-- ---------------------------------------------------------------------------
-- 2. Send to doctor (replaced from 20270218000001). Desk, nurse or doctor. A doctor who presses it takes the patient;
--    anyone else sends the patient to the doctor of the booking or assignment (or is named until one takes over).
--    Vital signs never hold anyone: the screen asks "Send anyway?" and the event records whether they were missing.
-- ---------------------------------------------------------------------------
create or replace function public.start_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_doctor boolean;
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
  if v_visit.status <> 'checked_in' or v_visit.waiting_for = 'lab' then raise exception 'INVALID_TRANSITION'; end if;

  update public.visits v set status = 'in_care', waiting_for = 'doctor',
      with_membership_id = case when v_doctor then v_me else coalesce(v.assigned_membership_id, v_me) end,
      called_at = now(), updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'called', v_user,
            jsonb_build_object('vitals', private.has_vitals(p_visit_id), 'unpaid', v_visit.pay_choice = 'unpaid',
                               'sent', not v_doctor));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.called', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'status', v_visit.status, 'waiting_for', v_visit.waiting_for,
                       'sent', not v_doctor));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('start_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Cancel an appointment (replaced from 20270219000001): + p_note, required for "Other". The note stays on the
--    appointment's history (appointment_events); the audit only says there was one.
-- ---------------------------------------------------------------------------
drop function public.cancel_appointment(uuid, uuid, integer, text, text, text);
create function public.cancel_appointment(
  p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_reason text, p_idempotency_key text,
  p_money text default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version,
                       'reason', p_reason, 'money', p_money, 'note', nullif(btrim(p_note), ''));
  v_existing jsonb;
  v_a public.appointments;
  v_p public.prepayments;
  v_invoice public.invoices;
  v_payment public.payments;
  v_adjustment public.billing_adjustments;
  v_left bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if p_reason is null or p_reason not in ('patient_request', 'clinic_request', 'other') then raise exception 'INVALID_REQUEST'; end if;
  if p_reason = 'other' and coalesce(btrim(p_note), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  if char_length(btrim(p_note)) > 300 then raise exception 'INVALID_REQUEST'; end if;

  select * into v_p from public.prepayments p where p.appointment_id = v_a.id and p.state = 'held' for update;
  if found then
    v_left := v_p.amount_minor - v_p.applied_minor;
    if p_money is null or p_money not in ('refund', 'credit') then raise exception 'MONEY_CHOICE_REQUIRED'; end if;
    if p_money = 'credit' then
      update public.prepayments p set state = 'credit', updated_at = now() where p.id = v_p.id;
    else
      select * into v_invoice from public.invoices i where i.id = v_p.invoice_id for update;
      if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
        raise exception 'ADJUSTMENT_PENDING';
      end if;
      -- Given back the way it was paid.
      select pm.* into v_payment from public.payment_allocations pa join public.payments pm on pm.id = pa.payment_id
        where pa.invoice_id = v_invoice.id order by pm.position limit 1;
      insert into public.billing_adjustments (organization_id, facility_id, invoice_id, kind, amount_minor, reason, method,
          provider, reference, invoice_version, requested_by)
        values (p_organization_id, v_invoice.facility_id, v_invoice.id, 'refund', v_left, 'Appointment cancelled',
                coalesce(v_payment.method, 'cash'), case when v_payment.method = 'mobile_money' then v_payment.provider end,
                null, v_invoice.row_version, v_user)
        returning * into v_adjustment;
      perform private.write_audit(p_organization_id, v_invoice.facility_id, 'adjustment.request', 'invoice', v_invoice.id,
        jsonb_build_object('kind', 'refund', 'amount_minor', v_left, 'invoice_number', v_invoice.invoice_number,
                           'source', 'appointment_cancel'));
      update public.prepayments p set state = 'refund_requested', adjustment_id = v_adjustment.id, updated_at = now()
        where p.id = v_p.id;
    end if;
  end if;

  update public.appointments a set status = 'cancelled', cancel_reason = p_reason, updated_at = now(),
      row_version = a.row_version + 1
    where a.id = v_a.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, v_a.facility_id, v_a.id, 'cancelled', v_user,
            jsonb_build_object('reason', p_reason, 'money', case when v_p.id is not null then p_money end,
                               'note', nullif(btrim(p_note), '')));
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.cancel', 'appointment', v_a.id,
    private.appointment_audit(v_a, jsonb_build_object('reason', p_reason,
      'money', case when v_p.id is not null then p_money end, 'amount_minor', v_left,
      'has_note', coalesce(btrim(p_note), '') <> '')));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('cancel_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.cancel_appointment(uuid, uuid, integer, text, text, text, text) from public, anon;
grant execute on function public.cancel_appointment(uuid, uuid, integer, text, text, text, text) to authenticated;
