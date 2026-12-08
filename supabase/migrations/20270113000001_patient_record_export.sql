-- TD-171: print a patient's whole record (docs/feature-specs/td-171-patient-record-printout.md).
-- A doctor answers a patient's request for their record, or a transfer of care, in one printout. Reading only: nothing is
-- stored apart from the audit event, which holds the reason and counts, never medical content.

insert into public.permissions (key, category) values ('patient.record.export', 'patients');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'patient.record.export' from public.roles r where r.key = 'doctor' and r.organization_id is null;

create function public.export_patient_record(p_organization_id uuid, p_patient_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_visits jsonb;
  v_lab jsonb;
  v_documents jsonb;
  v_notes integer;
  v_letterhead public.facilities;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.record.export');
  -- The permission alone never shows medical content to someone who cannot read it on screen.
  perform private.require_clinical_reader(p_organization_id);
  if p_reason is null or p_reason not in ('patient_request', 'transfer_of_care', 'legal_request', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;

  -- Every visit at a site the person may access, oldest first, with its signed notes only (never a draft).
  select coalesce(jsonb_agg(private.visit_outcome_json(v) || jsonb_build_object(
           'facility_name', f.name, 'timezone', f.timezone,
           'assigned_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                             where m.id = v.assigned_membership_id),
           'notes', coalesce((select jsonb_agg((private.note_json(n) - 'draft' - 'amend_reason') order by n.started_at)
                              from public.clinical_notes n where n.visit_id = v.id and n.current_version > 0), '[]'::jsonb))
           order by v.checked_in_at), '[]'::jsonb)
    into v_visits
    from public.visits v join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where v.organization_id = p_organization_id and v.patient_id = v_patient.id
      and app.can_access_facility(p_organization_id, v.facility_id);
  select coalesce(sum(jsonb_array_length(x -> 'notes')), 0) into v_notes from jsonb_array_elements(v_visits) x;

  -- Validated lab results, as the record shows them (06.13), oldest first.
  select coalesce(jsonb_agg(private.lab_order_reader_json(o.id) || jsonb_build_object('timezone', f.timezone, 'facility_name', f.name)
           order by o.created_at), '[]'::jsonb) into v_lab
    from public.lab_orders o join public.facilities f on f.id = o.facility_id
    where o.organization_id = p_organization_id and o.patient_id = v_patient.id
      and app.can_access_facility(p_organization_id, o.facility_id)
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.validated_version > 0 and it.status <> 'cancelled');

  -- Uploaded files: titles and dates only; the files are opened one by one from the record.
  select coalesce(jsonb_agg(private.document_json(d) order by d.uploaded_at), '[]'::jsonb) into v_documents
    from public.patient_documents d
    where d.organization_id = p_organization_id and d.patient_id = v_patient.id and d.removed_at is null;

  select * into v_letterhead from public.facilities f
    where f.organization_id = p_organization_id and f.id = v_patient.registered_facility_id;

  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.record_export', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', p_reason,
      'visits', jsonb_array_length(v_visits), 'notes', v_notes, 'lab_orders', jsonb_array_length(v_lab),
      'documents', jsonb_array_length(v_documents)));

  return jsonb_build_object(
    'clinic', jsonb_build_object('name', (select o.name from public.organizations o where o.id = p_organization_id)),
    'site', jsonb_build_object('name', v_letterhead.name, 'address', v_letterhead.address, 'phone', v_letterhead.phone,
      'timezone', v_letterhead.timezone),
    'sites', coalesce((select jsonb_agg(f.name order by f.name) from public.facilities f
                       where f.organization_id = p_organization_id and app.can_access_facility(p_organization_id, f.id)), '[]'::jsonb),
    'printed_at', now(),
    'printed_by', (select pr.full_name from public.profiles pr where pr.id = auth.uid()),
    'reason', p_reason,
    'patient', private.patient_record(p_organization_id, v_patient.id),
    'clinical', private.patient_clinical(p_organization_id, v_patient.id),
    'visits', v_visits,
    'lab', v_lab,
    'documents', v_documents);
end $$;

revoke execute on function public.export_patient_record(uuid, uuid, text) from public, anon;
grant execute on function public.export_patient_record(uuid, uuid, text) to authenticated;
