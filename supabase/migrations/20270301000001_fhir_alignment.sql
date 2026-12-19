-- 11.13 FHIR R4 alignment (docs/feature-specs/11.13-fhir-alignment.md, docs/fhir-mapping.md, ADR 0010).
-- 1. Diagnoses, medicines and exam requests get a lasting identity (the one schema change the mapping needs).
-- 2. A per-clinic switch for the read-only FHIR API, off by default.
-- 3. The input of the shared mapper (supabase/functions/_shared/fhir), built from our tables.
-- 4. Commands: the patient export (audited) and the API's read and search (audited).
-- Nothing here changes a signed note version or a posted financial record: every function only reads them.

-- ===========================================================================
-- 1. Lasting ids for the items of a signed note version
-- ===========================================================================
-- A diagnosis, medicine or exam request lives inside the content of a signed version and had no id: a FHIR Condition,
-- MedicationRequest or ServiceRequest needs one that does not change when the note is amended. One row per item of each
-- version; an item that is unchanged in the next version keeps its id.
create table public.clinical_note_items (
  organization_id uuid not null references public.organizations (id),
  note_id uuid not null,
  version integer not null check (version > 0),
  kind text not null check (kind in ('diagnosis', 'prescription', 'request')),
  position integer not null check (position > 0),
  item_id uuid not null,
  -- What makes it "the same item" in an amendment (see private.note_item_key).
  match_key text not null,
  primary key (note_id, version, kind, position),
  unique (note_id, version, item_id),
  foreign key (organization_id, note_id) references public.clinical_notes (organization_id, id)
);
create index clinical_note_items_item on public.clinical_note_items (item_id);
create trigger clinical_note_items_append_only before update or delete on public.clinical_note_items
  for each row execute function private.forbid_change();
alter table public.clinical_note_items enable row level security;
revoke all on public.clinical_note_items from anon, authenticated;

-- Diagnosis: code and label (a provisional diagnosis that becomes confirmed is the same one). Medicine: name, strength
-- and form (a changed dose is the same prescription, amended). Request: category and exam.
create function private.note_item_key(p_kind text, p_item jsonb) returns text
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'diagnosis' then lower(coalesce(p_item ->> 'code', '')) || '|' || lower(coalesce(p_item ->> 'label', ''))
    when 'prescription' then lower(coalesce(p_item ->> 'medicine', '')) || '|' || lower(coalesce(p_item ->> 'strength', ''))
      || '|' || coalesce(p_item ->> 'form', '')
    else coalesce(p_item ->> 'category', '') || '|' || lower(coalesce(p_item ->> 'test', ''))
  end;
$$;

create function private.index_note_version(p_organization_id uuid, p_note_id uuid, p_version integer, p_content jsonb)
returns void
language plpgsql set search_path = '' as $$
declare
  v_kind text;
  v_list text;
  r record;
  v_key text;
  v_id uuid;
begin
  foreach v_kind in array array['diagnosis', 'prescription', 'request'] loop
    v_list := case v_kind when 'diagnosis' then 'diagnoses' when 'prescription' then 'prescriptions' else 'requests' end;
    if jsonb_typeof(p_content -> v_list) is distinct from 'array' then continue; end if;
    for r in select e.value, e.ordinality::integer as pos from jsonb_array_elements(p_content -> v_list) with ordinality e loop
      v_key := private.note_item_key(v_kind, r.value);
      -- The first unused item of the previous version with the same key keeps its id.
      select i.item_id into v_id from public.clinical_note_items i
        where i.note_id = p_note_id and i.version = p_version - 1 and i.kind = v_kind and i.match_key = v_key
          and not exists (select 1 from public.clinical_note_items j
                          where j.note_id = p_note_id and j.version = p_version and j.item_id = i.item_id)
        order by i.position limit 1;
      insert into public.clinical_note_items (organization_id, note_id, version, kind, position, item_id, match_key)
        values (p_organization_id, p_note_id, p_version, v_kind, r.pos, coalesce(v_id, gen_random_uuid()), v_key);
      v_id := null;
    end loop;
  end loop;
end $$;

create function private.index_note_items() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.index_note_version(new.organization_id, new.note_id, new.version, new.content);
  return new;
end $$;
create trigger clinical_note_versions_items after insert on public.clinical_note_versions
  for each row execute function private.index_note_items();

-- Versions signed before this migration, oldest first so that amendments find their earlier items.
do $$
declare
  v record;
begin
  for v in select cv.organization_id, cv.note_id, cv.version, cv.content from public.clinical_note_versions cv
           order by cv.note_id, cv.version loop
    perform private.index_note_version(v.organization_id, v.note_id, v.version, v.content);
  end loop;
end $$;

-- ===========================================================================
-- 2. The clinic's FHIR API switch (off by default)
-- ===========================================================================
alter table public.organizations
  add column fhir_api_enabled boolean not null default false,
  add column fhir_api_enabled_by uuid references public.profiles (id),
  add column fhir_api_enabled_at timestamptz,
  add constraint organizations_fhir_api check (not fhir_api_enabled or fhir_api_enabled_at is not null);

-- Turn the read-only FHIR API on or off. Owner only (clinic.settings.manage and the owner role), like AI reading.
create function public.set_fhir_api(p_organization_id uuid, p_enabled boolean, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'enabled', p_enabled);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_fhir_api', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if not app.has_role(p_organization_id, 'owner') then raise exception 'PERMISSION_DENIED'; end if;
  if p_enabled is null then raise exception 'INVALID_REQUEST'; end if;
  update public.organizations o set fhir_api_enabled = p_enabled,
      fhir_api_enabled_by = case when p_enabled and not o.fhir_api_enabled then v_user else o.fhir_api_enabled_by end,
      fhir_api_enabled_at = case when p_enabled and not o.fhir_api_enabled then now() else o.fhir_api_enabled_at end
    where o.id = p_organization_id returning * into v_org;
  perform private.write_audit(p_organization_id, null, 'clinic.fhir_api', 'organization', p_organization_id,
    jsonb_build_object('enabled', p_enabled));
  v_response := private.fhir_api_json(v_org);
  perform private.idempotency_store('set_fhir_api', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function private.fhir_api_json(p_org public.organizations) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('enabled', p_org.fhir_api_enabled, 'enabled_at', p_org.fhir_api_enabled_at,
    'enabled_by', (select pr.full_name from public.profiles pr where pr.id = p_org.fhir_api_enabled_by));
$$;

-- For Settings: the switch as it is now. Anyone who may manage settings may look.
create function public.get_fhir_api(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org public.organizations;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select * into v_org from public.organizations o where o.id = p_organization_id;
  return private.fhir_api_json(v_org);
end $$;

-- ===========================================================================
-- 3. The mapper's input ("source"): our data, with the ids the FHIR resources use
-- ===========================================================================
-- The membership of a user in the clinic (a Practitioner is a membership; vital signs and lab results store the user).
create function private.fhir_membership_of(p_organization_id uuid, p_user_id uuid) returns uuid
language sql stable set search_path = '' as $$
  select m.id from public.memberships m where m.organization_id = p_organization_id and m.user_id = p_user_id;
$$;

create function private.fhir_patient_json(p public.patients) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
    'sex', p.sex, 'date_of_birth', p.date_of_birth, 'dob_is_estimated', p.dob_is_estimated,
    'phone_primary', p.phone_primary, 'phone_secondary', p.phone_secondary, 'address_text', p.address_text,
    'city', p.city, 'preferred_language', p.preferred_language, 'occupation', p.occupation, 'status', p.status,
    'merged_into_id', p.merged_into_patient_id, 'registered_facility_id', p.registered_facility_id,
    'updated_at', p.updated_at,
    'identifiers', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'type', i.type, 'value', i.value)
                                              order by i.type = 'other', i.type, i.created_at, i.id)
                             from public.patient_identifiers i
                             where i.organization_id = p.organization_id and i.patient_id = p.id), '[]'::jsonb),
    'contacts', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'full_name', c.full_name,
                                             'relationship', c.relationship, 'phone', c.phone) order by c.position)
                          from public.patient_emergency_contacts c
                          where c.organization_id = p.organization_id and c.patient_id = p.id), '[]'::jsonb));
$$;

-- A visit as an Encounter. No medical content: the API sends this to anyone with patient.read.
create function private.fhir_encounter_json(v public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', v.id, 'patient_id', v.patient_id, 'facility_id', v.facility_id,
    'facility_name', (select f.name from public.facilities f where f.id = v.facility_id),
    'visit_type', v.visit_type, 'service', v.service, 'priority', v.priority, 'status', v.status, 'outcome', v.outcome,
    'ticket', coalesce(private.service_label(v), v.ticket_number::text),
    'ticket_date', v.ticket_date, 'checked_in_at', v.checked_in_at, 'closed_at', v.closed_at,
    'cancelled_at', v.cancelled_at, 'cancel_reason', v.cancel_reason, 'assigned_id', v.assigned_membership_id,
    'assigned_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                      where m.id = v.assigned_membership_id));
$$;

create function private.fhir_org_json(p_organization_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'name', o.name, 'country_code', o.country_code, 'currency', o.default_currency)
  from public.organizations o where o.id = p_organization_id;
$$;

-- One patient's whole record, as the person may see it (sites they can access, signed and validated content only).
create function private.fhir_record_source(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_patient public.patients;
  v_encounters jsonb;
  v_vitals jsonb;
  v_conditions jsonb;
  v_medications jsonb;
  v_requests jsonb;
  v_reports jsonb;
  v_invoices jsonb;
  v_people jsonb;
  v_sites jsonb;
begin
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;

  select coalesce(jsonb_agg(private.fhir_encounter_json(v) order by v.checked_in_at, v.id), '[]'::jsonb) into v_encounters
    from public.visits v
    where v.organization_id = p_organization_id and v.patient_id = p_patient_id
      and app.can_access_facility(p_organization_id, v.facility_id);

  -- Vital signs, struck sets included (FHIR status entered-in-error), so the record is complete.
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'visit_id', s.visit_id, 'recorded_at', s.recorded_at,
           'performer_id', private.fhir_membership_of(p_organization_id, s.recorded_by),
           'temperature', s.temperature_tenths / 10.0, 'pulse', s.pulse, 'respiratory_rate', s.respiratory_rate,
           'systolic', s.systolic, 'diastolic', s.diastolic, 'spo2', s.spo2, 'weight', s.weight_tenths / 10.0,
           'height', s.height_cm, 'glucose', s.glucose_tenths / 10.0, 'pain', s.pain, 'note', s.note,
           'struck', s.struck_at is not null, 'struck_reason', s.struck_reason) order by s.recorded_at, s.id), '[]'::jsonb)
    into v_vitals
    from public.vital_signs s
    where s.organization_id = p_organization_id and s.patient_id = p_patient_id
      and app.can_access_facility(p_organization_id, s.facility_id);

  -- The items of the latest signed version of each consultation, with their lasting ids.
  with items as (
    select n.id as note_id, n.visit_id, n.author_membership_id, cv.signed_at, i.kind, i.position, i.item_id,
           case i.kind when 'diagnosis' then cv.content -> 'diagnoses' -> (i.position - 1)
                       when 'prescription' then cv.content -> 'prescriptions' -> (i.position - 1)
                       else cv.content -> 'requests' -> (i.position - 1) end as item
    from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    join public.clinical_note_items i on i.note_id = n.id and i.version = cv.version
    where n.organization_id = p_organization_id and n.patient_id = p_patient_id and n.kind = 'consultation'
      and n.current_version > 0 and app.can_access_facility(p_organization_id, n.facility_id)
  )
  select
    coalesce(jsonb_agg(x.item || jsonb_build_object('id', x.item_id, 'note_id', x.note_id, 'visit_id', x.visit_id,
               'position', x.position, 'recorded_at', x.signed_at, 'recorder_id', x.author_membership_id)
             order by x.signed_at, x.note_id, x.position) filter (where x.kind = 'diagnosis'), '[]'::jsonb),
    coalesce(jsonb_agg(x.item || jsonb_build_object('id', x.item_id, 'note_id', x.note_id, 'visit_id', x.visit_id,
               'position', x.position, 'authored_at', x.signed_at, 'requester_id', x.author_membership_id)
             order by x.signed_at, x.note_id, x.position) filter (where x.kind = 'prescription'), '[]'::jsonb),
    -- A lab request that the clinic's lab received is sent once, as the lab order below.
    coalesce(jsonb_agg(jsonb_build_object('id', x.item_id, 'source', 'note', 'note_id', x.note_id, 'visit_id', x.visit_id,
               'position', x.position, 'category', x.item ->> 'category', 'test', x.item ->> 'test', 'test_code', null,
               'urgent', coalesce((x.item ->> 'urgent')::boolean, false), 'note', x.item ->> 'note', 'status', null,
               'requisition', null, 'authored_at', x.signed_at, 'requester_id', x.author_membership_id)
             order by x.signed_at, x.note_id, x.position)
             filter (where x.kind = 'request' and not (x.item ->> 'category' = 'lab' and exists (
               select 1 from public.lab_orders o where o.organization_id = p_organization_id and o.note_id = x.note_id))),
             '[]'::jsonb)
    into v_conditions, v_medications, v_requests
    from items x;

  -- Lab order items: one ServiceRequest each, and a DiagnosticReport once validated.
  select v_requests || coalesce(jsonb_agg(jsonb_build_object('id', it.id, 'source', 'lab_order', 'note_id', o.note_id,
           'visit_id', o.visit_id, 'position', null, 'category', 'lab', 'test', it.test_name, 'test_code', t.code,
           'urgent', o.urgent, 'note', coalesce(it.note, o.clinical_info), 'status', it.status, 'requisition', o.order_number,
           'authored_at', o.created_at, 'requester_id', private.fhir_membership_of(p_organization_id, o.requested_by))
           order by o.created_at, it.created_at, it.id), '[]'::jsonb)
    into v_requests
    from public.lab_orders o
    join public.lab_order_items it on it.order_id = o.id
    left join public.lab_tests t on t.id = it.test_id
    where o.organization_id = p_organization_id and o.patient_id = p_patient_id
      and app.can_access_facility(p_organization_id, o.facility_id);

  select coalesce(jsonb_agg(jsonb_build_object('id', it.id, 'visit_id', o.visit_id, 'test', it.test_name, 'test_code', t.code,
           'validated_at', it.validated_at, 'performer_id', private.fhir_membership_of(p_organization_id, it.validated_by),
           'flag', r.flag, 'comment', r.comment, 'version', r.version, 'collected_at', s.collected_at,
           'specimen_number', s.specimen_number, 'values', r."values")
           order by it.validated_at, it.id), '[]'::jsonb)
    into v_reports
    from public.lab_orders o
    join public.lab_order_items it on it.order_id = o.id
    join public.lab_results r on r.item_id = it.id and r.version = it.validated_version
    left join public.lab_tests t on t.id = it.test_id
    left join public.lab_specimens s on s.id = it.specimen_id
    where o.organization_id = p_organization_id and o.patient_id = p_patient_id and it.validated_version > 0
      and it.status <> 'cancelled' and app.can_access_facility(p_organization_id, o.facility_id);

  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'visit_id', i.visit_id, 'facility_id', i.facility_id,
           'invoice_number', i.invoice_number, 'status', i.status, 'currency', i.currency, 'total_minor', i.total_minor,
           'paid_minor', i.paid_minor, 'discount_minor', i.discount_minor, 'refunded_minor', i.refunded_minor,
           'issued_at', i.issued_at, 'created_at', i.created_at, 'void_reason', i.void_reason,
           'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'description', l.description,
                                 'unit_price_minor', l.unit_price_minor, 'quantity', l.quantity, 'line_total_minor', l.line_total_minor)
                               order by l.added_at, l.id)
                             from public.invoice_items l where l.invoice_id = i.id), '[]'::jsonb))
           order by i.created_at, i.id), '[]'::jsonb)
    into v_invoices
    from public.invoices i
    where i.organization_id = p_organization_id and i.patient_id = p_patient_id
      and app.can_access_facility(p_organization_id, i.facility_id);

  -- Everyone the record names, and every site it mentions.
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', pr.full_name, 'job_title', m.job_title,
           'reg_no', m.professional_reg_no) order by m.id), '[]'::jsonb)
    into v_people
    from public.memberships m join public.profiles pr on pr.id = m.user_id
    where m.organization_id = p_organization_id and m.id in (
      select (e ->> k)::uuid from (
        select jsonb_array_elements(v_encounters) e, 'assigned_id' k
        union all select jsonb_array_elements(v_vitals), 'performer_id'
        union all select jsonb_array_elements(v_conditions), 'recorder_id'
        union all select jsonb_array_elements(v_medications), 'requester_id'
        union all select jsonb_array_elements(v_requests), 'requester_id'
        union all select jsonb_array_elements(v_reports), 'performer_id') z
      where e ->> k is not null);

  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'code', f.code, 'address', f.address,
           'phone', f.phone, 'timezone', f.timezone) order by f.name, f.id), '[]'::jsonb)
    into v_sites
    from public.facilities f
    where f.organization_id = p_organization_id and (f.id = v_patient.registered_facility_id or f.id in (
      select (e ->> 'facility_id')::uuid from jsonb_array_elements(v_encounters || v_invoices) e));

  return jsonb_build_object(
    'generated_at', now(),
    'organization', private.fhir_org_json(p_organization_id),
    'facilities', v_sites,
    'practitioners', v_people,
    'patient', private.fhir_patient_json(v_patient),
    'allergies', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'label', b.label, 'allergy_type', b.allergy_type,
                                              'severity', b.severity, 'detail', b.detail, 'recorded_at', b.created_at)
                                            order by b.label, b.id)
                           from public.patient_background_items b
                           where b.organization_id = p_organization_id and b.patient_id = p_patient_id and b.kind = 'allergy'
                             and b.removed_at is null), '[]'::jsonb),
    'encounters', v_encounters,
    'vitals', v_vitals,
    'conditions', v_conditions,
    'medications', v_medications,
    'requests', v_requests,
    'lab_reports', v_reports,
    'invoices', v_invoices);
end $$;

-- ===========================================================================
-- 4. Commands
-- ===========================================================================
-- The patient's whole record for the FHIR file and the referral summary (ADR 0010): data.export, patient.record.export
-- and clinical access, all three. The audit event holds the reason and counts, never medical content.
create function public.export_patient_fhir(p_organization_id uuid, p_patient_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_source jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_key text;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'data.export');
  perform private.require_permission(p_organization_id, 'patient.record.export');
  perform private.require_clinical_reader(p_organization_id);
  if p_reason is null or p_reason not in ('patient_request', 'transfer_of_care', 'legal_request', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;

  v_source := private.fhir_record_source(p_organization_id, v_patient.id);
  foreach v_key in array array['allergies', 'encounters', 'vitals', 'conditions', 'medications', 'requests', 'lab_reports',
                               'invoices'] loop
    v_counts := v_counts || jsonb_build_object(v_key, jsonb_array_length(v_source -> v_key));
  end loop;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.fhir_export', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', p_reason) || v_counts);

  return v_source || jsonb_build_object('reason', p_reason,
    'exported_by', (select pr.full_name from public.profiles pr where pr.id = auth.uid()));
end $$;

-- The API: the clinic's switch and patient.read, for every request.
create function private.require_fhir_reader(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_permission(p_organization_id, 'patient.read');
  if not coalesce((select o.fhir_api_enabled from public.organizations o where o.id = p_organization_id), false) then
    raise exception 'FHIR_API_OFF';
  end if;
end $$;

-- One Patient or Encounter by id. NOT_FOUND for another clinic's ids and for an encounter at a site the caller cannot see.
create function public.fhir_read(p_organization_id uuid, p_resource text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_visit public.visits;
  v_item jsonb;
  v_facility uuid;
begin
  perform private.require_user();
  perform private.require_fhir_reader(p_organization_id);
  if p_resource = 'Patient' then
    select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_item := private.fhir_patient_json(v_patient);
    v_facility := v_patient.registered_facility_id;
  elsif p_resource = 'Encounter' then
    select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_id;
    if not found or not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'NOT_FOUND'; end if;
    v_item := private.fhir_encounter_json(v_visit);
    v_facility := v_visit.facility_id;
  else
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.write_audit(p_organization_id, v_facility, 'fhir.read', lower(p_resource), p_id,
    jsonb_build_object('resource', p_resource, 'interaction', 'read', 'results', 1));
  return jsonb_build_object('organization', private.fhir_org_json(p_organization_id), 'items', jsonb_build_array(v_item));
end $$;

-- Search. Patient: identifier (our patient number or an identity document, optionally "system|value") or name.
-- Encounter: patient. _count from 1 to 50 (default 20). At least one search parameter is required.
create function public.fhir_search(p_organization_id uuid, p_resource text, p_params jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
  v_identifier text;
  v_name text;
  v_patient uuid;
  v_items jsonb;
begin
  perform private.require_user();
  perform private.require_fhir_reader(p_organization_id);
  if p_params is null or jsonb_typeof(p_params) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  v_count := coalesce(nullif(p_params ->> '_count', '')::integer, 20);
  if v_count not between 1 and 50 then raise exception 'INVALID_REQUEST'; end if;

  if p_resource = 'Patient' then
    v_identifier := nullif(btrim(regexp_replace(coalesce(p_params ->> 'identifier', ''), '^.*\|', '')), '');
    v_name := nullif(private.normalize_name(coalesce(p_params ->> 'name', '')), '');
    if v_identifier is null and (v_name is null or char_length(v_name) < 2) then raise exception 'INVALID_REQUEST'; end if;
    select coalesce(jsonb_agg(private.fhir_patient_json(p) order by p.family_name, p.given_names, p.id), '[]'::jsonb)
      into v_items
      from (select p.* from public.patients p
            where p.organization_id = p_organization_id
              and (v_identifier is null or upper(p.patient_number) = upper(v_identifier) or exists (
                     select 1 from public.patient_identifiers i
                     where i.organization_id = p_organization_id and i.patient_id = p.id
                       and i.normalized_value = upper(regexp_replace(v_identifier, '[\s.-]', '', 'g'))))
              and (v_name is null or p.search_name like '%' || v_name || '%')
            order by p.family_name, p.given_names, p.id limit v_count) p;
  elsif p_resource = 'Encounter' then
    begin
      v_patient := nullif(regexp_replace(coalesce(p_params ->> 'patient', ''), '^Patient/', ''), '')::uuid;
    exception when others then
      raise exception 'INVALID_REQUEST';
    end;
    if v_patient is null then raise exception 'INVALID_REQUEST'; end if;
    select coalesce(jsonb_agg(private.fhir_encounter_json(v) order by v.checked_in_at desc, v.id), '[]'::jsonb)
      into v_items
      from (select v.* from public.visits v
            where v.organization_id = p_organization_id and v.patient_id = v_patient
              and app.can_access_facility(p_organization_id, v.facility_id)
            order by v.checked_in_at desc, v.id limit v_count) v;
  else
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.write_audit(p_organization_id, null, 'fhir.read', lower(p_resource), null,
    jsonb_build_object('resource', p_resource, 'interaction', 'search', 'results', jsonb_array_length(v_items)));
  return jsonb_build_object('organization', private.fhir_org_json(p_organization_id), 'items', v_items);
end $$;

revoke execute on function public.set_fhir_api(uuid, boolean, text) from public, anon;
revoke execute on function public.get_fhir_api(uuid) from public, anon;
revoke execute on function public.export_patient_fhir(uuid, uuid, text) from public, anon;
revoke execute on function public.fhir_read(uuid, text, uuid) from public, anon;
revoke execute on function public.fhir_search(uuid, text, jsonb) from public, anon;
grant execute on function public.set_fhir_api(uuid, boolean, text) to authenticated;
grant execute on function public.get_fhir_api(uuid) to authenticated;
grant execute on function public.export_patient_fhir(uuid, uuid, text) to authenticated;
grant execute on function public.fhir_read(uuid, text, uuid) to authenticated;
grant execute on function public.fhir_search(uuid, text, jsonb) to authenticated;
