-- 01.02 setup checklist (docs/feature-specs/01.02-setup-checklist.md).
-- The dashboard shows owners and clinic admins what is left to set up. Each task is detected from data that
-- already exists; the answer holds yes/no values only (no names, counts or medical content).

alter table public.organizations add column setup_checklist_dismissed_at timestamptz;

create function public.setup_progress(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_dismissed timestamptz;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select o.setup_checklist_dismissed_at into v_dismissed from public.organizations o where o.id = p_organization_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object(
    'dismissed_at', v_dismissed,
    'tasks', jsonb_build_object(
      'clinic_details',
        exists (select 1 from public.organizations o where o.id = p_organization_id and o.logo_path is not null)
        or exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.archived_at is null
          and (nullif(btrim(f.address), '') is not null or nullif(btrim(f.phone), '') is not null)),
      'departments',
        exists (select 1 from public.departments d where d.organization_id = p_organization_id and d.archived_at is null),
      'prices',
        exists (select 1 from public.services s join public.service_prices p
          on p.organization_id = s.organization_id and p.service_id = s.id
          where s.organization_id = p_organization_id and s.archived_at is null),
      'team',
        (select count(*) from public.memberships m where m.organization_id = p_organization_id
          and m.status in ('invited', 'active')) > 1,
      'opening_hours',
        exists (select 1 from public.clinician_schedules cs where cs.organization_id = p_organization_id
          and jsonb_array_length(cs.blocks) > 0),
      'first_patient',
        exists (select 1 from public.patients pa where pa.organization_id = p_organization_id),
      'first_visit',
        exists (select 1 from public.visits v where v.organization_id = p_organization_id)
    ));
end $$;
revoke execute on function public.setup_progress(uuid) from public, anon;
grant execute on function public.setup_progress(uuid) to authenticated;

create function public.dismiss_setup_checklist(p_organization_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id);
  v_existing jsonb;
  v_dismissed timestamptz;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('dismiss_setup_checklist', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select o.setup_checklist_dismissed_at into v_dismissed from public.organizations o where o.id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  -- Hiding twice keeps the first date. row_version is left alone so an open settings form does not get a CONFLICT.
  if v_dismissed is null then
    update public.organizations o set setup_checklist_dismissed_at = now()
      where o.id = p_organization_id returning o.setup_checklist_dismissed_at into v_dismissed;
    perform private.write_audit(p_organization_id, null, 'clinic.setup_checklist_dismissed', 'organization', p_organization_id,
      '{}'::jsonb);
  end if;
  v_response := jsonb_build_object('dismissed_at', v_dismissed);
  perform private.idempotency_store('dismiss_setup_checklist', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.dismiss_setup_checklist(uuid, text) from public, anon;
grant execute on function public.dismiss_setup_checklist(uuid, text) to authenticated;
