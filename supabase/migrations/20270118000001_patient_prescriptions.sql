-- UX restructure PR 7: the patient file's Prescriptions tab. Spec: docs/feature-specs/ux-restructure.md ("PR 7").
-- Read-only (it writes only the access log). Needs human review (clinical content, who may read it).
-- A prescription is the medicines of a signed consultation note (05.09): this lists, for one patient, the latest signed
-- version of each consultation that has medicines, newest first, at the sites the person may access. Drafts and the
-- text being amended are never shown. Nurses and doctors only (clinical.read + clinical.write), as the visit's notes.
-- Opening the list is written to the record's access list, with the count only.

create function public.list_patient_prescriptions(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_rows jsonb;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'note_id', n.id, 'visit_id', n.visit_id, 'version', v.version, 'signed_at', v.signed_at,
      'amended', v.version > 1,
      'doctor_name', (select pr.full_name from public.profiles pr where pr.id = v.signed_by),
      'facility_name', f.name, 'timezone', f.timezone,
      'ticket_number', vi.ticket_number, 'ticket_date', vi.ticket_date,
      'medicines', v.content -> 'prescriptions',
      'review_in_days', v.content -> 'review_in_days')
    order by v.signed_at desc), '[]'::jsonb) into v_rows
    from public.clinical_notes n
    join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
    join public.facilities f on f.id = n.facility_id
    join public.visits vi on vi.id = n.visit_id
    where n.organization_id = p_organization_id and n.patient_id = v_patient.id and n.kind = 'consultation'
      and n.current_version > 0 and app.can_access_facility(p_organization_id, n.facility_id)
      and jsonb_array_length(coalesce(v.content -> 'prescriptions', '[]'::jsonb)) > 0;
  perform private.write_audit(p_organization_id, null, 'patient.prescriptions_open', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'prescriptions',
                       'prescriptions', jsonb_array_length(v_rows)));
  return v_rows;
end $$;

revoke execute on function public.list_patient_prescriptions from public, anon;
grant execute on function public.list_patient_prescriptions to authenticated;
