-- Part D of the patient-flow request (docs/feature-specs/new-patient-search.md):
-- 1. Confirm an appointment (the patient confirmed by phone). The confirmation belongs to the time it was given for:
--    once the appointment is moved, it shows as booked again.
-- 2. Search the appointments to come by phone, name or patient number (the same search as the patient list).

-- ---------------------------------------------------------------------------
-- 1. Confirmation
-- ---------------------------------------------------------------------------
alter table public.appointments
  add column confirmed_at timestamptz,
  add column confirmed_by uuid references public.profiles (id),
  add column confirmed_starts_at timestamptz,
  add constraint appointments_confirmed check ((confirmed_at is null) = (confirmed_starts_at is null)
                                               and (confirmed_at is null) = (confirmed_by is null));

alter table public.appointment_events drop constraint appointment_events_event_check;
alter table public.appointment_events add constraint appointment_events_event_check
  check (event in ('booked', 'rescheduled', 'cancelled', 'no_show', 'checked_in', 'payment_set', 'confirmed'));

-- Replaced from 20270219000001: adds confirmed_at (only while the appointment is still at the confirmed time).
create or replace function private.appointment_json(p_appointment public.appointments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_appointment.id, 'facility_id', p_appointment.facility_id, 'patient_id', p_appointment.patient_id,
    'membership_id', p_appointment.membership_id, 'starts_at', p_appointment.starts_at, 'ends_at', p_appointment.ends_at,
    'appointment_type', p_appointment.appointment_type, 'note', p_appointment.note, 'status', p_appointment.status,
    'cancel_reason', p_appointment.cancel_reason, 'visit_id', p_appointment.visit_id,
    'reschedule_count', p_appointment.reschedule_count, 'row_version', p_appointment.row_version,
    'fits', p_appointment.status <> 'booked' or private.appointment_fits(p_appointment),
    'pay_choice', p_appointment.pay_choice, 'payer_kind', p_appointment.payer_kind, 'payer_name', p_appointment.payer_name,
    'payer_due_on', p_appointment.payer_due_on, 'prepaid_minor', private.appointment_prepaid(p_appointment.id),
    'fee_minor', coalesce(private.visit_type_fee(p_appointment.organization_id, p_appointment.appointment_type), 0),
    'money', (select p.state from public.prepayments p where p.appointment_id = p_appointment.id),
    'confirmed_at', case when p_appointment.confirmed_starts_at = p_appointment.starts_at then p_appointment.confirmed_at end);
$$;

create function public.confirm_appointment(p_organization_id uuid, p_appointment_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version);
  v_existing jsonb;
  v_a public.appointments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('confirm_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked'
     or (v_a.starts_at at time zone private.site_timezone(p_organization_id, v_a.facility_id))::date
        < (now() at time zone private.site_timezone(p_organization_id, v_a.facility_id))::date then
    raise exception 'APPOINTMENT_CLOSED';
  end if;
  -- Already confirmed for this time: nothing changes.
  if v_a.confirmed_starts_at is distinct from v_a.starts_at then
    update public.appointments a set confirmed_at = now(), confirmed_by = v_user, confirmed_starts_at = a.starts_at,
        updated_at = now(), row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id)
      values (p_organization_id, v_a.facility_id, v_a.id, 'confirmed', v_user);
    perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.confirm', 'appointment', v_a.id,
      private.appointment_audit(v_a));
  end if;
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('confirm_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Appointment search: the patients found by search_patients (phone, name, number, document; at most 10), each with
--    their booked appointments from today on (at most 5, soonest first) at the sites the person may see. Patients with
--    something to come are listed first. Not audited, like the calendar and the patient search.
-- ---------------------------------------------------------------------------
create function public.search_upcoming_appointments(p_organization_id uuid, p_query text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  perform private.require_permission(p_organization_id, 'patient.read');
  if char_length(btrim(coalesce(p_query, ''))) not between 2 and 100 then raise exception 'INVALID_REQUEST'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('patient_id', s.patient_id, 'patient_number', s.patient_number,
             'family_name', s.family_name, 'given_names', s.given_names, 'phone', s.phone_primary,
             'appointments', s.appointments)
           order by jsonb_array_length(s.appointments) = 0, s.ord)
    from (
      select f.*, coalesce((
          select jsonb_agg(x.j order by x.starts_at) from (
            select a.starts_at, private.appointment_json(a) || jsonb_build_object('facility_name', fa.name,
                     'timezone', fa.timezone, 'clinician_name', pr.full_name) as j
            from public.appointments a
            join public.facilities fa on fa.organization_id = a.organization_id and fa.id = a.facility_id
            join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
            join public.profiles pr on pr.id = m.user_id
            where a.organization_id = p_organization_id and a.patient_id = f.patient_id and a.status = 'booked'
              and (a.starts_at at time zone fa.timezone)::date >= (now() at time zone fa.timezone)::date
              and app.can_access_facility(p_organization_id, a.facility_id)
            order by a.starts_at limit 5) x), '[]'::jsonb) as appointments
      from (
        select sp.*, row_number() over () as ord
        from public.search_patients(p_organization_id, p_query, null, null, null, null, 'recent', 10, 0) sp
      ) f
    ) s), '[]'::jsonb);
end $$;

revoke execute on function public.confirm_appointment(uuid, uuid, integer, text),
  public.search_upcoming_appointments(uuid, text) from public, anon;
grant execute on function public.confirm_appointment(uuid, uuid, integer, text),
  public.search_upcoming_appointments(uuid, text) to authenticated;
