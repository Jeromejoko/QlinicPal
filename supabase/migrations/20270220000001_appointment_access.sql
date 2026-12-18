-- Future appointments, part 2 (docs/feature-specs/appointment-access.md): find a patient's next appointment from
-- search, and see all their appointments on the patient page. Read-only: no audit event.

-- ---------------------------------------------------------------------------
-- 1. The next appointment of the patients on a page of search results
-- ---------------------------------------------------------------------------
-- For each patient (at most 100): the soonest booked appointment from today on, at a site the person may see.
-- Needs the right to see appointments (appointment.manage or visit.assign) and patient.read; people without it get
-- nothing (no error), so the list still shows.
create function public.next_appointments(p_organization_id uuid, p_patient_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  if coalesce(cardinality(p_patient_ids), 0) > 100 then raise exception 'INVALID_REQUEST'; end if;
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('patient_id', x.patient_id, 'appointment_id', x.id, 'starts_at', x.starts_at,
             'timezone', x.timezone, 'clinician_name', x.clinician_name, 'appointment_type', x.appointment_type,
             'pay_choice', x.pay_choice))
    from (
      select distinct on (a.patient_id) a.patient_id, a.id, a.starts_at, f.timezone, pr.full_name as clinician_name,
             a.appointment_type, a.pay_choice
      from public.appointments a
      join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
      join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
      join public.profiles pr on pr.id = m.user_id
      where a.organization_id = p_organization_id and a.patient_id = any(p_patient_ids) and a.status = 'booked'
        and (a.starts_at at time zone f.timezone)::date >= (now() at time zone f.timezone)::date
        and app.can_access_facility(p_organization_id, a.facility_id)
      order by a.patient_id, a.starts_at) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- 2. The patient's appointments (replaced from 20261220000001)
-- ---------------------------------------------------------------------------
-- Every appointment still to come (booked, from today on, at most 50), and the 20 most recent others (done, missed,
-- cancelled, or booked on a day already gone), soonest first. Was: from 30 days ago on.
create or replace function public.list_patient_appointments(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  return coalesce((
    select jsonb_agg(y.j order by y.starts_at) from (
      (select x.starts_at, x.j from (
         select a.starts_at, private.appointment_json(a) || jsonb_build_object('facility_name', f.name, 'timezone', f.timezone,
                  'clinician_name', pr.full_name, 'upcoming', true) as j
         from public.appointments a
         join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
         join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
         join public.profiles pr on pr.id = m.user_id
         where a.organization_id = p_organization_id and a.patient_id = p_patient_id and a.status = 'booked'
           and (a.starts_at at time zone f.timezone)::date >= (now() at time zone f.timezone)::date
           and app.can_access_facility(p_organization_id, a.facility_id)
         order by a.starts_at limit 50) x)
      union all
      (select x.starts_at, x.j from (
         select a.starts_at, private.appointment_json(a) || jsonb_build_object('facility_name', f.name, 'timezone', f.timezone,
                  'clinician_name', pr.full_name, 'upcoming', false) as j
         from public.appointments a
         join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
         join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
         join public.profiles pr on pr.id = m.user_id
         where a.organization_id = p_organization_id and a.patient_id = p_patient_id
           and not (a.status = 'booked' and (a.starts_at at time zone f.timezone)::date >= (now() at time zone f.timezone)::date)
           and app.can_access_facility(p_organization_id, a.facility_id)
         order by a.starts_at desc limit 20) x)) y), '[]'::jsonb);
end $$;

revoke execute on function public.next_appointments(uuid, uuid[]) from public, anon;
grant execute on function public.next_appointments(uuid, uuid[]) to authenticated;
