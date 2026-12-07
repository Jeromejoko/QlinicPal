-- Group 6: vital signs (05.01), medical history (05.02), allergies and current medicines (05.03).
-- Spec: docs/feature-specs/05.01-05.03-vitals-history-allergies.md.
-- Clinical content: never written to the audit log, only the kind of change.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
-- One set of measures taken during a visit. Whole numbers only: tenths for temperature (°C), weight (kg) and
-- blood sugar (mmol/L). Never changed: a mistake is marked "entered in error", once.
create table public.vital_signs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  visit_id uuid not null,
  recorded_by uuid not null references public.profiles (id),
  recorded_at timestamptz not null default now(),
  temperature_tenths smallint check (temperature_tenths between 250 and 450),
  pulse smallint check (pulse between 20 and 250),
  respiratory_rate smallint check (respiratory_rate between 4 and 80),
  systolic smallint check (systolic between 50 and 260),
  diastolic smallint check (diastolic between 20 and 160),
  spo2 smallint check (spo2 between 50 and 100),
  weight_tenths smallint check (weight_tenths between 3 and 3000),
  height_cm smallint check (height_cm between 30 and 250),
  glucose_tenths smallint check (glucose_tenths between 10 and 400),
  pain smallint check (pain between 0 and 10),
  note text check (char_length(note) between 1 and 300),
  struck_at timestamptz,
  struck_by uuid references public.profiles (id),
  struck_reason text check (char_length(struck_reason) between 1 and 200),
  unique (organization_id, id),
  check ((systolic is null) = (diastolic is null) and (diastolic is null or diastolic < systolic)),
  check (num_nonnulls(temperature_tenths, pulse, respiratory_rate, systolic, spo2, weight_tenths, height_cm, glucose_tenths, pain) > 0),
  check ((struck_at is null) = (struck_reason is null) and (struck_at is null) = (struck_by is null)),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id)
);
create index vital_signs_patient on public.vital_signs (patient_id, recorded_at desc);
create index vital_signs_visit on public.vital_signs (visit_id);

-- Only two changes are allowed: marking a set entered in error (once), and moving it to the kept record of a merge.
create function private.guard_vital_signs() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_fixed text[] := array['struck_at', 'struck_by', 'struck_reason', 'patient_id'];
begin
  if tg_op = 'DELETE' then raise exception 'APPEND_ONLY'; end if;
  if (to_jsonb(new) - v_fixed) <> (to_jsonb(old) - v_fixed) then raise exception 'APPEND_ONLY'; end if;
  if old.struck_at is not null and (new.struck_at, new.struck_by, new.struck_reason)
       is distinct from (old.struck_at, old.struck_by, old.struck_reason) then
    raise exception 'APPEND_ONLY';
  end if;
  return new;
end $$;
create trigger vital_signs_guard before update or delete on public.vital_signs
  for each row execute function private.guard_vital_signs();

-- Allergies, medicines, illnesses, operations and family history. They belong to the patient, not to a visit.
create table public.patient_background_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  patient_id uuid not null,
  kind text not null check (kind in ('allergy', 'medication', 'condition', 'surgery', 'family')),
  label text not null check (char_length(label) between 2 and 200),
  -- The reaction for an allergy, how a medicine is taken, any note for history.
  detail text check (char_length(detail) between 1 and 300),
  year smallint check (year between 1900 and 2100),
  status text,
  allergy_type text check (allergy_type in ('drug', 'food', 'other')),
  severity text check (severity in ('mild', 'moderate', 'severe', 'unknown')),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references public.profiles (id),
  removed_reason text check (char_length(removed_reason) between 1 and 200),
  row_version integer not null default 1,
  unique (organization_id, id),
  check (case kind
    when 'allergy' then status = 'active' and allergy_type is not null and severity is not null
    when 'medication' then status in ('current', 'stopped') and allergy_type is null and severity is null
    when 'condition' then status in ('ongoing', 'past') and allergy_type is null and severity is null
    else status is null and allergy_type is null and severity is null end),
  check ((removed_at is null) = (removed_reason is null)),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);
create index patient_background_items_patient on public.patient_background_items (patient_id) where removed_at is null;

-- "No known allergies", confirmed by a person. No row: not asked yet.
create table public.patient_allergy_status (
  patient_id uuid primary key,
  organization_id uuid not null references public.organizations (id),
  confirmed_by uuid not null references public.profiles (id),
  confirmed_at timestamptz not null default now(),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);

alter table public.vital_signs enable row level security;
alter table public.patient_background_items enable row level security;
alter table public.patient_allergy_status enable row level security;
revoke all on public.vital_signs, public.patient_background_items, public.patient_allergy_status from anon, authenticated;

-- A merged patient's clinical background follows them to the record that is kept (02.10).
create function private.move_merged_clinical() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.vital_signs s set patient_id = new.merged_into_patient_id
    where s.organization_id = new.organization_id and s.patient_id = new.id;
  update public.patient_background_items b set patient_id = new.merged_into_patient_id, updated_at = now(),
      row_version = b.row_version + 1
    where b.organization_id = new.organization_id and b.patient_id = new.id;
  delete from public.patient_allergy_status s where s.patient_id = new.id;
  if exists (select 1 from public.patient_background_items b where b.patient_id = new.merged_into_patient_id
             and b.kind = 'allergy' and b.removed_at is null) then
    delete from public.patient_allergy_status s where s.patient_id = new.merged_into_patient_id;
  end if;
  return new;
end $$;
create trigger patients_move_clinical after update of status on public.patients
  for each row when (new.status = 'merged' and old.status is distinct from 'merged')
  execute function private.move_merged_clinical();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Nurses and doctors. The lab also has clinical.read, but its limited view comes with Epic 06.
create function private.require_clinical_reader(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not (app.has_permission(p_organization_id, 'clinical.read') and app.has_permission(p_organization_id, 'clinical.write')) then
    raise exception 'PERMISSION_DENIED';
  end if;
end $$;

-- The patient, locked, refused if merged.
create function private.lock_clinical_patient(p_organization_id uuid, p_patient_id uuid) returns public.patients
language plpgsql set search_path = '' as $$
declare
  v_patient public.patients;
begin
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  return v_patient;
end $$;

-- One measure from the form: absent or a number in the allowed range, returned times p_scale as a whole number.
create function private.vital_value(p_measures jsonb, p_key text, p_scale integer, p_low numeric, p_high numeric)
returns integer
language plpgsql immutable set search_path = '' as $$
declare
  v numeric;
begin
  if not (p_measures ? p_key) or jsonb_typeof(p_measures -> p_key) = 'null' then return null; end if;
  if jsonb_typeof(p_measures -> p_key) <> 'number' then raise exception 'INVALID_REQUEST'; end if;
  v := (p_measures ->> p_key)::numeric;
  if v < p_low or v > p_high or v * p_scale <> trunc(v * p_scale) then raise exception 'VITAL_OUT_OF_RANGE'; end if;
  return (v * p_scale)::integer;
end $$;

create function private.background_json(p_item public.patient_background_items) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_item.id, 'kind', p_item.kind, 'label', p_item.label, 'detail', p_item.detail, 'year', p_item.year,
    'status', p_item.status, 'allergy_type', p_item.allergy_type, 'severity', p_item.severity,
    'updated_at', p_item.updated_at,
    'updated_by_name', (select pr.full_name from public.profiles pr where pr.id = p_item.updated_by),
    'row_version', p_item.row_version);
$$;

-- The whole Clinical card. Vital signs only from sites the person can access.
create function private.patient_clinical(p_organization_id uuid, p_patient_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'patient_id', p_patient_id,
    'no_known_allergies', (select jsonb_build_object('confirmed_at', s.confirmed_at,
                             'confirmed_by_name', (select pr.full_name from public.profiles pr where pr.id = s.confirmed_by))
                           from public.patient_allergy_status s where s.patient_id = p_patient_id),
    'items', coalesce((select jsonb_agg(private.background_json(b) order by b.kind, b.created_at)
                       from public.patient_background_items b
                       where b.organization_id = p_organization_id and b.patient_id = p_patient_id and b.removed_at is null),
                      '[]'::jsonb),
    'vitals', coalesce((select jsonb_agg(x.j order by x.recorded_at desc) from (
                select s.recorded_at, jsonb_build_object(
                  'id', s.id, 'visit_id', s.visit_id, 'ticket_number', v.ticket_number, 'ticket_date', v.ticket_date,
                  'facility_name', f.name, 'recorded_at', s.recorded_at,
                  'recorded_by_name', (select pr.full_name from public.profiles pr where pr.id = s.recorded_by),
                  'temperature', s.temperature_tenths / 10.0, 'pulse', s.pulse, 'respiratory_rate', s.respiratory_rate,
                  'systolic', s.systolic, 'diastolic', s.diastolic, 'spo2', s.spo2, 'weight', s.weight_tenths / 10.0,
                  'height', s.height_cm, 'glucose', s.glucose_tenths / 10.0, 'pain', s.pain, 'note', s.note,
                  'struck_at', s.struck_at, 'struck_reason', s.struck_reason,
                  'can_strike', s.struck_at is null and s.recorded_by = auth.uid()) as j
                from public.vital_signs s
                join public.visits v on v.id = s.visit_id
                join public.facilities f on f.id = s.facility_id
                where s.organization_id = p_organization_id and s.patient_id = p_patient_id
                  and app.can_access_facility(p_organization_id, s.facility_id)
                order by s.recorded_at desc limit 50) x), '[]'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- Reading: one audit entry per opening
-- ---------------------------------------------------------------------------
create function public.get_patient_clinical(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.clinical_open', 'patient',
    p_patient_id, jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'clinical'));
  return private.patient_clinical(p_organization_id, p_patient_id);
end $$;

-- ---------------------------------------------------------------------------
-- 05.01: vital signs
-- ---------------------------------------------------------------------------
create function public.record_vital_signs(
  p_organization_id uuid, p_visit_id uuid, p_measures jsonb, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'measures', p_measures, 'note', p_note);
  v_existing jsonb;
  v_visit public.visits;
  v_patient public.patients;
  v_note text := nullif(btrim(p_note), '');
  v_row public.vital_signs;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_vital_signs', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'triage.record');
  perform private.require_clinical_reader(p_organization_id);
  if p_measures is null or jsonb_typeof(p_measures) <> 'object' or exists (select 1 from jsonb_object_keys(p_measures) k
       where k not in ('temperature', 'pulse', 'respiratory_rate', 'systolic', 'diastolic', 'spo2', 'weight', 'height', 'glucose', 'pain')) then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status not in ('checked_in', 'in_care') then raise exception 'VISIT_NOT_ACTIVE'; end if;
  v_patient := private.lock_clinical_patient(p_organization_id, v_visit.patient_id);
  if char_length(v_note) > 300 then raise exception 'NOTE_TOO_LONG'; end if;

  v_row := row(gen_random_uuid(), p_organization_id, v_visit.facility_id, v_visit.patient_id, v_visit.id, v_user, now(),
    private.vital_value(p_measures, 'temperature', 10, 25, 45),
    private.vital_value(p_measures, 'pulse', 1, 20, 250),
    private.vital_value(p_measures, 'respiratory_rate', 1, 4, 80),
    private.vital_value(p_measures, 'systolic', 1, 50, 260),
    private.vital_value(p_measures, 'diastolic', 1, 20, 160),
    private.vital_value(p_measures, 'spo2', 1, 50, 100),
    private.vital_value(p_measures, 'weight', 10, 0.3, 300),
    private.vital_value(p_measures, 'height', 1, 30, 250),
    private.vital_value(p_measures, 'glucose', 10, 1, 40),
    private.vital_value(p_measures, 'pain', 1, 0, 10),
    v_note, null, null, null)::public.vital_signs;
  if (v_row.systolic is null) <> (v_row.diastolic is null) or v_row.diastolic >= v_row.systolic then
    raise exception 'VITAL_OUT_OF_RANGE';
  end if;
  if num_nonnulls(v_row.temperature_tenths, v_row.pulse, v_row.respiratory_rate, v_row.systolic, v_row.spo2,
                  v_row.weight_tenths, v_row.height_cm, v_row.glucose_tenths, v_row.pain) = 0 then
    raise exception 'NO_MEASURE';
  end if;
  insert into public.vital_signs select v_row.*;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'patient.vitals_record', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'vitals', 'ticket', v_visit.ticket_number));
  v_response := private.patient_clinical(p_organization_id, v_patient.id);
  perform private.idempotency_store('record_vital_signs', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.strike_vital_signs(p_organization_id uuid, p_vital_signs_id uuid, p_reason text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'id', p_vital_signs_id, 'reason', p_reason);
  v_existing jsonb;
  v_row public.vital_signs;
  v_patient public.patients;
  v_reason text := nullif(btrim(p_reason), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('strike_vital_signs', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'triage.record');
  perform private.require_clinical_reader(p_organization_id);
  select * into v_row from public.vital_signs s where s.organization_id = p_organization_id and s.id = p_vital_signs_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_row.facility_id);
  if v_row.recorded_by <> v_user then raise exception 'PERMISSION_DENIED'; end if;
  if v_row.struck_at is not null then raise exception 'ALREADY_STRUCK'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 200 then raise exception 'INVALID_REASON'; end if;
  update public.vital_signs s set struck_at = now(), struck_by = v_user, struck_reason = v_reason where s.id = v_row.id;
  select * into v_patient from public.patients p where p.id = v_row.patient_id;
  perform private.write_audit(p_organization_id, v_row.facility_id, 'patient.vitals_strike', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'vitals'));
  v_response := private.patient_clinical(p_organization_id, v_patient.id);
  perform private.idempotency_store('strike_vital_signs', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 05.02 / 05.03: allergies, medicines and history
-- ---------------------------------------------------------------------------
-- Checks the fields for a kind; returns the status to store (with defaults).
create function private.check_background(
  p_kind text, p_label text, p_detail text, p_year integer, p_status text, p_allergy_type text, p_severity text
) returns text
language plpgsql stable set search_path = '' as $$
begin
  if p_kind is null or p_kind not in ('allergy', 'medication', 'condition', 'surgery', 'family') then raise exception 'INVALID_REQUEST'; end if;
  if p_label is null or char_length(p_label) not between 2 and 200 then raise exception 'INVALID_LABEL'; end if;
  if char_length(p_detail) > 300 then raise exception 'DETAIL_TOO_LONG'; end if;
  if p_year is not null and (p_year < 1900 or p_year > extract(year from now())::integer) then raise exception 'INVALID_YEAR'; end if;
  if p_kind = 'allergy' then
    if p_allergy_type is null or p_allergy_type not in ('drug', 'food', 'other')
       or coalesce(p_severity, 'unknown') not in ('mild', 'moderate', 'severe', 'unknown') then
      raise exception 'INVALID_REQUEST';
    end if;
    return 'active';
  elsif p_allergy_type is not null or p_severity is not null then
    raise exception 'INVALID_REQUEST';
  elsif p_kind = 'medication' then
    if coalesce(p_status, 'current') not in ('current', 'stopped') then raise exception 'INVALID_REQUEST'; end if;
    return coalesce(p_status, 'current');
  elsif p_kind = 'condition' then
    if coalesce(p_status, 'ongoing') not in ('ongoing', 'past') then raise exception 'INVALID_REQUEST'; end if;
    return coalesce(p_status, 'ongoing');
  end if;
  if p_status is not null then raise exception 'INVALID_REQUEST'; end if;
  return null;
end $$;

create function public.add_background_item(
  p_organization_id uuid, p_patient_id uuid, p_kind text, p_label text, p_detail text, p_year integer, p_status text,
  p_allergy_type text, p_severity text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'kind', p_kind, 'label', p_label,
                       'detail', p_detail, 'year', p_year, 'status', p_status, 'type', p_allergy_type, 'severity', p_severity);
  v_existing jsonb;
  v_patient public.patients;
  v_label text := private.clean_label(p_label);
  v_detail text := nullif(btrim(p_detail), '');
  v_status text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_background_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinical.write');
  perform private.require_clinical_reader(p_organization_id);
  v_patient := private.lock_clinical_patient(p_organization_id, p_patient_id);
  v_status := private.check_background(p_kind, v_label, v_detail, p_year, p_status, p_allergy_type, p_severity);
  insert into public.patient_background_items (organization_id, patient_id, kind, label, detail, year, status, allergy_type,
      severity, created_by, updated_by)
    values (p_organization_id, p_patient_id, p_kind, v_label, v_detail, p_year, v_status, p_allergy_type,
      case when p_kind = 'allergy' then coalesce(p_severity, 'unknown') end, v_user, v_user);
  if p_kind = 'allergy' then delete from public.patient_allergy_status s where s.patient_id = p_patient_id; end if;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.background_add', 'patient',
    p_patient_id, jsonb_build_object('patient_number', v_patient.patient_number, 'section', p_kind));
  v_response := private.patient_clinical(p_organization_id, p_patient_id);
  perform private.idempotency_store('add_background_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.update_background_item(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_label text, p_detail text, p_year integer, p_status text,
  p_allergy_type text, p_severity text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version, 'label', p_label,
                       'detail', p_detail, 'year', p_year, 'status', p_status, 'type', p_allergy_type, 'severity', p_severity);
  v_existing jsonb;
  v_item public.patient_background_items;
  v_patient public.patients;
  v_label text := private.clean_label(p_label);
  v_detail text := nullif(btrim(p_detail), '');
  v_status text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_background_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinical.write');
  perform private.require_clinical_reader(p_organization_id);
  select * into v_item from public.patient_background_items b where b.organization_id = p_organization_id and b.id = p_item_id;
  if not found or v_item.removed_at is not null then raise exception 'NOT_FOUND'; end if;
  v_patient := private.lock_clinical_patient(p_organization_id, v_item.patient_id);
  select * into v_item from public.patient_background_items b where b.id = p_item_id for update;
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_status := private.check_background(v_item.kind, v_label, v_detail, p_year, p_status, p_allergy_type, p_severity);
  update public.patient_background_items b set label = v_label, detail = v_detail, year = p_year, status = v_status,
      allergy_type = p_allergy_type, severity = case when b.kind = 'allergy' then coalesce(p_severity, 'unknown') end,
      updated_by = v_user, updated_at = now(), row_version = b.row_version + 1
    where b.id = p_item_id;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.background_update', 'patient',
    v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number, 'section', v_item.kind));
  v_response := private.patient_clinical(p_organization_id, v_patient.id);
  perform private.idempotency_store('update_background_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- For an item typed by mistake or on the wrong patient. A stopped medicine or a past illness is updated instead.
create function public.remove_background_item(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_item public.patient_background_items;
  v_patient public.patients;
  v_reason text := nullif(btrim(p_reason), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('remove_background_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinical.write');
  perform private.require_clinical_reader(p_organization_id);
  select * into v_item from public.patient_background_items b where b.organization_id = p_organization_id and b.id = p_item_id;
  if not found or v_item.removed_at is not null then raise exception 'NOT_FOUND'; end if;
  v_patient := private.lock_clinical_patient(p_organization_id, v_item.patient_id);
  select * into v_item from public.patient_background_items b where b.id = p_item_id for update;
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 200 then raise exception 'INVALID_REASON'; end if;
  update public.patient_background_items b set removed_at = now(), removed_by = v_user, removed_reason = v_reason,
      updated_by = v_user, updated_at = now(), row_version = b.row_version + 1
    where b.id = p_item_id;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.background_remove', 'patient',
    v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number, 'section', v_item.kind));
  v_response := private.patient_clinical(p_organization_id, v_patient.id);
  perform private.idempotency_store('remove_background_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.confirm_no_known_allergies(p_organization_id uuid, p_patient_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id);
  v_existing jsonb;
  v_patient public.patients;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('confirm_no_known_allergies', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinical.write');
  perform private.require_clinical_reader(p_organization_id);
  v_patient := private.lock_clinical_patient(p_organization_id, p_patient_id);
  if exists (select 1 from public.patient_background_items b where b.patient_id = p_patient_id and b.kind = 'allergy'
             and b.removed_at is null) then
    raise exception 'HAS_ALLERGIES';
  end if;
  insert into public.patient_allergy_status (patient_id, organization_id, confirmed_by) values (p_patient_id, p_organization_id, v_user)
    on conflict (patient_id) do update set confirmed_by = excluded.confirmed_by, confirmed_at = now();
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.no_known_allergies', 'patient',
    p_patient_id, jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'allergy'));
  v_response := private.patient_clinical(p_organization_id, p_patient_id);
  perform private.idempotency_store('confirm_no_known_allergies', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.get_patient_clinical, public.record_vital_signs, public.strike_vital_signs,
  public.add_background_item, public.update_background_item, public.remove_background_item,
  public.confirm_no_known_allergies from public, anon;
grant execute on function public.get_patient_clinical, public.record_vital_signs, public.strike_vital_signs,
  public.add_background_item, public.update_background_item, public.remove_background_item,
  public.confirm_no_known_allergies to authenticated;
revoke execute on function private.guard_vital_signs, private.move_merged_clinical, private.require_clinical_reader,
  private.lock_clinical_patient, private.vital_value, private.background_json, private.patient_clinical,
  private.check_background from public;
