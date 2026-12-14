-- Backlog 14 Dec 2026, task 16: the appointment calendar grid (day, week and month views).
--
-- list_calendar_range: the appointments of one site between two dates (at most 6 weeks, in the site's time zone),
-- optionally for one clinician. Unlike get_day_calendar it keeps cancelled appointments (shown greyed out) and says
-- the status of the visit an appointment turned into, so the grid can colour "done" (visit clinically closed).
-- Read only. Same rights as the day calendar: appointment.manage or visit.assign, at a site the person works at.
create function public.list_calendar_range(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date,
  p_membership_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 42 then raise exception 'INVALID_DATES'; end if;
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  return jsonb_build_object(
    'timezone', v_tz,
    'appointments', coalesce((
      select jsonb_agg(private.appointment_json(a) || jsonb_build_object(
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'clinician_name', pr.full_name, 'visit_status', v.status)
             order by a.starts_at, a.id)
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
      join public.profiles pr on pr.id = m.user_id
      left join public.visits v on v.organization_id = a.organization_id and v.id = a.visit_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id
        and (p_membership_id is null or a.membership_id = p_membership_id)
        and a.starts_at >= (p_from::timestamp at time zone v_tz) and a.starts_at < ((p_to + 1)::timestamp at time zone v_tz)),
      '[]'::jsonb));
end $$;

revoke execute on function public.list_calendar_range(uuid, uuid, date, date, uuid) from public, anon;
grant execute on function public.list_calendar_range(uuid, uuid, date, date, uuid) to authenticated;
