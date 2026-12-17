-- Reception flow C (docs/feature-specs/reception-appointments.md): the Appointments page hides "Reminders to send" once the
-- clinic sends reminders automatically. Reception cannot read the messaging settings (clinic.settings.manage), so the
-- list they already read says whether sending is automatic. Same body as 20270123000001, plus 'auto_send'.

create or replace function public.list_messages_to_send(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  v_today := (now() at time zone v_tz)::date;
  return jsonb_build_object(
    'clinic_name', (select o.name from public.organizations o where o.id = p_organization_id),
    'site_phone', (select f.phone from public.facilities f where f.id = p_facility_id),
    'timezone', v_tz,
    'auto_send', coalesce((select s.auto_send from public.messaging_settings s where s.organization_id = p_organization_id), false),
    'due', coalesce((
      select jsonb_agg(private.message_to_send_json(n) order by n.target_at, n.scheduled_at)
      from (select * from public.notifications n
            where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.status = 'scheduled'
              and n.scheduled_at <= now() and n.expires_at > now()
            order by n.target_at limit 500) n), '[]'::jsonb),
    'done', coalesce((
      select jsonb_agg(private.message_to_send_json(n) order by n.updated_at desc)
      from (select * from public.notifications n
            where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.sent_by is not null
              and n.status in ('sent', 'failed') and (n.updated_at at time zone v_tz)::date = v_today
            order by n.updated_at desc limit 200) n), '[]'::jsonb));
end $$;
