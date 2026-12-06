-- 02.05 Patient profile, with every opening of a record logged (decision D7, TD-035).
--
-- From now on the browser cannot read the patients tables directly: every read goes through a command.
-- The directory (search_patients) returns list details only; the full record comes from
-- open_patient_record, which writes a "patient.open" audit event in the same transaction, so an opening
-- cannot be hidden by querying the table. The read policies stay as a second line of defence.

revoke select on public.patients, public.patient_identifiers from authenticated;

-- ---------------------------------------------------------------------------
-- Open a patient's record: the full details, and an audit event saying who opened it.
-- ---------------------------------------------------------------------------
create function public.open_patient_record(p_organization_id uuid, p_patient_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_result jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');

  select * into v_patient from public.patients
    where organization_id = p_organization_id and id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;

  select jsonb_build_object(
    'id', v_patient.id,
    'patient_number', v_patient.patient_number,
    'family_name', v_patient.family_name,
    'given_names', v_patient.given_names,
    'sex', v_patient.sex,
    'date_of_birth', v_patient.date_of_birth,
    'dob_is_estimated', v_patient.dob_is_estimated,
    'phone_primary', v_patient.phone_primary,
    'phone_secondary', v_patient.phone_secondary,
    'address_text', v_patient.address_text,
    'city', v_patient.city,
    'preferred_language', v_patient.preferred_language,
    'occupation', v_patient.occupation,
    'status', v_patient.status,
    'merged_into_number', (select m.patient_number from public.patients m
                           where m.organization_id = p_organization_id and m.id = v_patient.merged_into_patient_id),
    'row_version', v_patient.row_version,
    'created_at', v_patient.created_at,
    'updated_at', v_patient.updated_at,
    'registered_site', (select jsonb_build_object('id', f.id, 'name', f.name, 'code', f.code, 'timezone', f.timezone)
                        from public.facilities f
                        where f.organization_id = p_organization_id and f.id = v_patient.registered_facility_id),
    'registered_by', (select pr.full_name from public.profiles pr where pr.id = v_patient.created_by),
    'identifiers', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'type', i.type, 'value', i.value)
                                              order by i.type = 'other', i.type, i.created_at, i.id)
                             from public.patient_identifiers i
                             where i.organization_id = p_organization_id and i.patient_id = v_patient.id), '[]'::jsonb)
  ) into v_result;

  -- Only the patient number in the summary: never names or other personal details.
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.open', 'patient',
    v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number));
  return v_result;
end $$;

-- ---------------------------------------------------------------------------
-- Who opened or changed this record, most recent first. For people who may read the audit log (owner,
-- clinic admin); they also need patient.read to reach the profile page in the first place.
-- ---------------------------------------------------------------------------
create function public.list_patient_access(p_organization_id uuid, p_patient_id uuid, p_limit integer default 20)
returns table (occurred_at timestamptz, actor_name text, action text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'audit.read');
  if p_limit not between 1 and 100 then raise exception 'INVALID_REQUEST'; end if;
  return query
    select a.occurred_at, coalesce(nullif(pr.full_name, ''), '?'), a.action
    from public.audit_events a
    left join public.profiles pr on pr.id = a.actor_user_id
    where a.organization_id = p_organization_id and a.entity_type = 'patient' and a.entity_id = p_patient_id
    order by a.seq desc
    limit p_limit;
end $$;

create index audit_events_org_entity on public.audit_events (organization_id, entity_type, entity_id, seq desc);

revoke execute on function public.open_patient_record, public.list_patient_access from public, anon;
grant execute on function public.open_patient_record, public.list_patient_access to authenticated;
