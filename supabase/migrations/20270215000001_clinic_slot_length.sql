-- Reception flow A (docs/feature-specs/reception-booking.md): one appointment length for the whole clinic.
-- The length per person (clinician_schedules.slot_minutes) stays as a column so every existing function keeps working,
-- but a trigger now always copies the clinic's length into it.

alter table public.organizations
  add column appointment_slot_minutes smallint not null default 30
    check (appointment_slot_minutes in (15, 20, 30, 45, 60));

-- Existing clinics keep the length most of their staff use today, when it is one of the five; else 30. No appointment
-- is moved.
update public.organizations o set appointment_slot_minutes = s.slot
  from (
    select cs.organization_id, mode() within group (order by cs.slot_minutes) as slot
    from public.clinician_schedules cs group by cs.organization_id
  ) s
  where s.organization_id = o.id and s.slot in (15, 20, 30, 45, 60);

-- Every person's schedule takes the clinic's length, and no working block may be shorter than it.
create function private.apply_clinic_slot() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select o.appointment_slot_minutes into new.slot_minutes from public.organizations o where o.id = new.organization_id;
  if exists (select 1 from jsonb_array_elements(new.blocks) x
             where private.minutes(x->>'end') - private.minutes(x->>'start') < new.slot_minutes) then
    raise exception 'INVALID_SCHEDULE';
  end if;
  return new;
end $$;
revoke execute on function private.apply_clinic_slot() from public, anon, authenticated;

-- Bring existing schedules in line before the trigger exists (a block shorter than the clinic's length keeps working:
-- it simply offers no slot until its hours are changed).
update public.clinician_schedules cs set slot_minutes = o.appointment_slot_minutes
  from public.organizations o where o.id = cs.organization_id and cs.slot_minutes <> o.appointment_slot_minutes;

create trigger clinician_schedules_slot before insert or update on public.clinician_schedules
  for each row execute function private.apply_clinic_slot();

-- Settings → Appointments: change the clinic's length. Refused when someone's working block is shorter than it.
create function public.set_appointment_slot_minutes(p_organization_id uuid, p_minutes integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'minutes', p_minutes);
  v_existing jsonb;
  v_old smallint;
  v_outside integer;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_appointment_slot_minutes', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_minutes is null or p_minutes not in (15, 20, 30, 45, 60) then raise exception 'INVALID_SLOT_LENGTH'; end if;
  select o.appointment_slot_minutes into v_old from public.organizations o where o.id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if exists (select 1 from public.clinician_schedules cs, jsonb_array_elements(cs.blocks) x
             where cs.organization_id = p_organization_id
               and private.minutes(x->>'end') - private.minutes(x->>'start') < p_minutes) then
    raise exception 'SLOT_LONGER_THAN_HOURS';
  end if;

  if v_old <> p_minutes then
    update public.organizations o set appointment_slot_minutes = p_minutes where o.id = p_organization_id;
    -- The trigger copies the new length; row_version moves so open forms reload.
    update public.clinician_schedules cs set updated_at = now(), row_version = cs.row_version + 1
      where cs.organization_id = p_organization_id;
    perform private.write_audit(p_organization_id, null, 'appointment.slot_length', 'organization', p_organization_id,
      jsonb_build_object('from', v_old, 'to', p_minutes));
  end if;
  select count(*) into v_outside from public.appointments a
    where a.organization_id = p_organization_id and a.status = 'booked' and a.starts_at >= now()
      and not private.appointment_fits(a);
  v_response := jsonb_build_object('slot_minutes', p_minutes, 'outside_count', v_outside);
  perform private.idempotency_store('set_appointment_slot_minutes', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.set_appointment_slot_minutes(uuid, integer, text) from public, anon;
grant execute on function public.set_appointment_slot_minutes(uuid, integer, text) to authenticated;

-- "Incomplete" patients (no address): which of these patients have none. Used to show the badge on the booking form
-- and, later, to ask at payment and check-in. Names nothing; only ids of the clinic's own patients come back.
create function public.incomplete_patients(p_organization_id uuid, p_patient_ids uuid[]) returns setof uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  if coalesce(cardinality(p_patient_ids), 0) > 100 then raise exception 'INVALID_REQUEST'; end if;
  return query select p.id from public.patients p
    where p.organization_id = p_organization_id and p.id = any(p_patient_ids)
      and coalesce(btrim(p.address_text), '') = '';
end $$;
revoke execute on function public.incomplete_patients(uuid, uuid[]) from public, anon;
grant execute on function public.incomplete_patients(uuid, uuid[]) to authenticated;
