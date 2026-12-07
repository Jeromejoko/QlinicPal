-- 05.15 chronic disease monitoring.
-- Spec: docs/feature-specs/05.15-chronic-disease-monitoring.md

create table public.chronic_enrolments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  patient_id uuid not null,
  facility_id uuid not null,
  programme text not null check (programme in ('hypertension', 'diabetes', 'sickle_cell', 'hiv', 'asthma', 'epilepsy', 'other')),
  -- The condition's name for "other"; null otherwise.
  other_name text check (char_length(other_name) between 2 and 100),
  systolic_max smallint check (systolic_max between 80 and 250),
  diastolic_max smallint check (diastolic_max between 40 and 150),
  glucose_max_tenths smallint check (glucose_max_tenths between 30 and 200),
  review_every_days smallint not null check (review_every_days between 7 and 365),
  enrolled_at timestamptz not null default now(),
  enrolled_by uuid not null references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  ended_at timestamptz,
  ended_by uuid references public.profiles (id),
  end_reason text check (char_length(end_reason) between 1 and 200),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  check ((programme = 'other') = (other_name is not null)),
  check ((systolic_max is null) = (diastolic_max is null)),
  check ((ended_at is null) = (ended_by is null) and (ended_at is null) = (end_reason is null))
);
-- One open follow-up per programme (and per name for "other").
create unique index chronic_enrolments_open on public.chronic_enrolments
  (patient_id, programme, lower(coalesce(other_name, ''))) where ended_at is null;
create index chronic_enrolments_facility on public.chronic_enrolments (facility_id) where ended_at is null;

alter table public.chronic_enrolments enable row level security;
revoke all on public.chronic_enrolments from anon, authenticated;

-- A merged patient's follow-ups move to the kept record; a programme both had keeps the kept record's one.
create function private.move_merged_chronic() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.chronic_enrolments e set ended_at = now(), ended_by = coalesce(auth.uid(), e.enrolled_by), end_reason = 'merged',
      row_version = e.row_version + 1
    where e.patient_id = new.id and e.ended_at is null
      and exists (select 1 from public.chronic_enrolments k
                  where k.patient_id = new.merged_into_patient_id and k.ended_at is null and k.programme = e.programme
                    and lower(coalesce(k.other_name, '')) = lower(coalesce(e.other_name, '')));
  update public.chronic_enrolments e set patient_id = new.merged_into_patient_id, row_version = e.row_version + 1
    where e.organization_id = new.organization_id and e.patient_id = new.id;
  return new;
end $$;
create trigger patients_move_chronic after update of status on public.patients
  for each row when (new.status = 'merged' and old.status is distinct from 'merged')
  execute function private.move_merged_chronic();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- A follow-up as readers see it, with last visit, next due date and overdue (site's today).
create function private.chronic_json(p_e public.chronic_enrolments) returns jsonb
language sql stable set search_path = '' as $$
  with last as (
    select max(v.ticket_date) as d from public.visits v
    where v.organization_id = p_e.organization_id and v.patient_id = p_e.patient_id and v.status <> 'cancelled'
      and v.checked_in_at >= p_e.enrolled_at
  ), due as (
    select coalesce((select d from last), (p_e.enrolled_at at time zone f.timezone)::date) + p_e.review_every_days as d,
           (now() at time zone f.timezone)::date as today, f.name as facility_name
    from public.facilities f where f.id = p_e.facility_id
  )
  select jsonb_build_object(
    'id', p_e.id, 'programme', p_e.programme, 'other_name', p_e.other_name,
    'systolic_max', p_e.systolic_max, 'diastolic_max', p_e.diastolic_max, 'glucose_max', p_e.glucose_max_tenths / 10.0,
    'review_every_days', p_e.review_every_days, 'facility_name', due.facility_name,
    'enrolled_at', p_e.enrolled_at, 'enrolled_by_name', (select pr.full_name from public.profiles pr where pr.id = p_e.enrolled_by),
    'last_visit_on', (select d from last),
    'next_due_on', case when p_e.ended_at is null then due.d end,
    'overdue', p_e.ended_at is null and due.d < due.today,
    'ended_at', p_e.ended_at, 'end_reason', p_e.end_reason, 'row_version', p_e.row_version)
  from due;
$$;

-- The patient's clinical card (replaces group 6's version): adds follow-ups and past diagnoses.
create or replace function private.patient_clinical(p_organization_id uuid, p_patient_id uuid) returns jsonb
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
                order by s.recorded_at desc limit 50) x), '[]'::jsonb),
    'chronic', coalesce((select jsonb_agg(private.chronic_json(e) order by e.ended_at nulls first, e.enrolled_at)
                         from public.chronic_enrolments e
                         where e.organization_id = p_organization_id and e.patient_id = p_patient_id), '[]'::jsonb),
    -- Diagnoses of the latest signed version of each consultation, at sites the reader can access.
    'diagnoses', coalesce((select jsonb_agg(x.j order by x.signed_at desc, x.pos) from (
                  select cv.signed_at, d.ordinality as pos, d.value || jsonb_build_object('signed_at', cv.signed_at,
                    'ticket_date', v.ticket_date, 'visit_id', v.id, 'main', d.ordinality = 1) as j
                  from public.clinical_notes n
                  join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
                  join public.visits v on v.id = n.visit_id
                  cross join lateral jsonb_array_elements(coalesce(cv.content -> 'diagnoses', '[]'::jsonb)) with ordinality d
                  where n.organization_id = p_organization_id and n.patient_id = p_patient_id and n.kind = 'consultation'
                    and n.current_version > 0 and app.can_access_facility(p_organization_id, n.facility_id)
                  order by cv.signed_at desc limit 50) x), '[]'::jsonb));
$$;

-- Targets from the form: systolic/diastolic both or neither, blood sugar in mmol/L.
create function private.chronic_targets(p_targets jsonb, out o_systolic smallint, out o_diastolic smallint, out o_glucose smallint)
language plpgsql immutable set search_path = '' as $$
declare
  v_glucose numeric;
begin
  if p_targets is null or jsonb_typeof(p_targets) = 'null' then return; end if;
  if jsonb_typeof(p_targets) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_targets) k where k not in ('systolic_max', 'diastolic_max', 'glucose_max')) then
    raise exception 'INVALID_TARGET';
  end if;
  o_systolic := private.json_int(p_targets -> 'systolic_max', 80, 250, 'INVALID_TARGET');
  o_diastolic := private.json_int(p_targets -> 'diastolic_max', 40, 150, 'INVALID_TARGET');
  if (o_systolic is null) <> (o_diastolic is null) then raise exception 'INVALID_TARGET'; end if;
  if p_targets -> 'glucose_max' is not null and jsonb_typeof(p_targets -> 'glucose_max') <> 'null' then
    if jsonb_typeof(p_targets -> 'glucose_max') <> 'number' then raise exception 'INVALID_TARGET'; end if;
    v_glucose := (p_targets ->> 'glucose_max')::numeric;
    if v_glucose < 3 or v_glucose > 20 or v_glucose * 10 <> trunc(v_glucose * 10) then raise exception 'INVALID_TARGET'; end if;
    o_glucose := (v_glucose * 10)::smallint;
  end if;
end $$;

create function private.chronic_audit(p_e public.chronic_enrolments, p_action text) returns void
language plpgsql set search_path = '' as $$
begin
  perform private.write_audit(p_e.organization_id, p_e.facility_id, p_action, 'patient', p_e.patient_id,
    jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = p_e.patient_id),
                       'section', 'chronic', 'programme', p_e.programme));
end $$;

-- The follow-up, locked, with the checks every change needs.
create function private.lock_chronic(p_organization_id uuid, p_id uuid, p_row_version integer) returns public.chronic_enrolments
language plpgsql set search_path = '' as $$
declare
  v_e public.chronic_enrolments;
begin
  perform private.require_clinical_reader(p_organization_id);
  perform private.require_permission(p_organization_id, 'visit.close_clinical');
  select * into v_e from public.chronic_enrolments e where e.organization_id = p_organization_id and e.id = p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_e.ended_at is not null then raise exception 'INVALID_TRANSITION'; end if;
  if v_e.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  return v_e;
end $$;

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------
create function public.enrol_chronic(p_organization_id uuid, p_patient_id uuid, p_facility_id uuid, p_programme text,
  p_other_name text, p_targets jsonb, p_review_every_days integer, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'site', p_facility_id,
    'programme', p_programme, 'name', p_other_name, 'targets', p_targets, 'every', p_review_every_days);
  v_existing jsonb;
  v_name text := nullif(btrim(p_other_name), '');
  v_t record;
  v_e public.chronic_enrolments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('enrol_chronic', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_clinical_reader(p_organization_id);
  perform private.require_permission(p_organization_id, 'visit.close_clinical');
  perform private.require_site_member(p_organization_id, p_facility_id);
  perform private.lock_clinical_patient(p_organization_id, p_patient_id);
  if p_programme is null or p_programme not in ('hypertension', 'diabetes', 'sickle_cell', 'hiv', 'asthma', 'epilepsy', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  if p_programme = 'other' then
    if v_name is null or char_length(v_name) not between 2 and 100 then raise exception 'INVALID_NAME'; end if;
  else
    v_name := null;
  end if;
  if p_review_every_days is null or p_review_every_days not between 7 and 365 then raise exception 'INVALID_INTERVAL'; end if;
  select * into v_t from private.chronic_targets(p_targets);
  if exists (select 1 from public.chronic_enrolments e where e.patient_id = p_patient_id and e.ended_at is null
             and e.programme = p_programme and lower(coalesce(e.other_name, '')) = lower(coalesce(v_name, ''))) then
    raise exception 'ALREADY_FOLLOWED';
  end if;
  insert into public.chronic_enrolments (organization_id, patient_id, facility_id, programme, other_name, systolic_max, diastolic_max,
      glucose_max_tenths, review_every_days, enrolled_by)
    values (p_organization_id, p_patient_id, p_facility_id, p_programme, v_name, v_t.o_systolic, v_t.o_diastolic, v_t.o_glucose,
      p_review_every_days, v_user)
    returning * into v_e;
  perform private.chronic_audit(v_e, 'patient.chronic_enrol');
  v_response := private.patient_clinical(p_organization_id, p_patient_id);
  perform private.idempotency_store('enrol_chronic', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.update_chronic(p_organization_id uuid, p_enrolment_id uuid, p_row_version integer, p_targets jsonb,
  p_review_every_days integer, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'id', p_enrolment_id, 'version', p_row_version, 'targets', p_targets,
    'every', p_review_every_days);
  v_existing jsonb;
  v_t record;
  v_e public.chronic_enrolments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_chronic', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_e := private.lock_chronic(p_organization_id, p_enrolment_id, p_row_version);
  if p_review_every_days is null or p_review_every_days not between 7 and 365 then raise exception 'INVALID_INTERVAL'; end if;
  select * into v_t from private.chronic_targets(p_targets);
  update public.chronic_enrolments e set systolic_max = v_t.o_systolic, diastolic_max = v_t.o_diastolic,
      glucose_max_tenths = v_t.o_glucose, review_every_days = p_review_every_days, updated_at = now(), updated_by = v_user,
      row_version = e.row_version + 1
    where e.id = v_e.id returning * into v_e;
  perform private.chronic_audit(v_e, 'patient.chronic_update');
  v_response := private.patient_clinical(p_organization_id, v_e.patient_id);
  perform private.idempotency_store('update_chronic', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.end_chronic(p_organization_id uuid, p_enrolment_id uuid, p_row_version integer, p_reason text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'id', p_enrolment_id, 'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_reason text := nullif(btrim(p_reason), '');
  v_e public.chronic_enrolments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('end_chronic', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_e := private.lock_chronic(p_organization_id, p_enrolment_id, p_row_version);
  if v_reason is null then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 200 then raise exception 'INVALID_REASON'; end if;
  update public.chronic_enrolments e set ended_at = now(), ended_by = v_user, end_reason = v_reason, updated_at = now(),
      updated_by = v_user, row_version = e.row_version + 1
    where e.id = v_e.id returning * into v_e;
  perform private.chronic_audit(v_e, 'patient.chronic_end');
  v_response := private.patient_clinical(p_organization_id, v_e.patient_id);
  perform private.idempotency_store('end_chronic', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Patients of a site due back within p_within_days (0 to 60) or overdue, overdue first.
create function public.list_chronic_due(p_organization_id uuid, p_facility_id uuid, p_within_days integer default 14) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rows jsonb;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  if not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_within_days is null or p_within_days not between 0 and 60 then raise exception 'INVALID_REQUEST'; end if;
  select coalesce(jsonb_agg(x.j order by (x.j ->> 'next_due_on'), x.j ->> 'family_name'), '[]'::jsonb) into v_rows
  from (
    select private.chronic_json(e) || jsonb_build_object('patient_id', p.id, 'patient_number', p.patient_number,
             'family_name', p.family_name, 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
             'dob_is_estimated', p.dob_is_estimated, 'phone_primary', p.phone_primary) as j
    from public.chronic_enrolments e
    join public.patients p on p.id = e.patient_id
    where e.organization_id = p_organization_id and e.facility_id = p_facility_id and e.ended_at is null and p.status = 'active'
  ) x
  where (x.j ->> 'next_due_on')::date <= (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date
                                         + p_within_days;
  perform private.write_audit(p_organization_id, p_facility_id, 'clinical.chronic_list', 'facility', p_facility_id,
    jsonb_build_object('count', jsonb_array_length(v_rows), 'within_days', p_within_days));
  return v_rows;
end $$;

revoke execute on function public.enrol_chronic, public.update_chronic, public.end_chronic, public.list_chronic_due from public, anon;
grant execute on function public.enrol_chronic, public.update_chronic, public.end_chronic, public.list_chronic_due to authenticated;
revoke execute on function private.move_merged_chronic, private.chronic_json, private.chronic_targets, private.chronic_audit,
  private.lock_chronic from public;
