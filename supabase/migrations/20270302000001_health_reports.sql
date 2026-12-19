-- 11.12 Government health reporting (DHIS2), phase 1 (docs/feature-specs/11.12-dhis2-reporting.md).
-- 1. Permission report.government.manage (owner, clinic admin); each site's DHIS2 org unit id.
-- 2. Reporting forms: lines (a DHIS2 data element and category option combo) with a counting rule from a fixed list.
-- 3. Monthly reports per site and form: versions, computed and corrected figures, approval (owner), locked when approved.
-- 4. The counters. Counts only: no names, numbers or dates of patients leave these functions.
-- Needs human review: who may prepare and approve, how clinical data is counted.

-- ===========================================================================
-- 1. Permission and org units
-- ===========================================================================
insert into public.permissions (key, category) values ('report.government.manage', 'reports');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'report.government.manage' from public.roles r
  where r.organization_id is null and r.key in ('owner', 'clinic_admin');

-- A DHIS2 id: a letter, then 10 letters or digits.
alter table public.facilities
  add column dhis2_org_unit text check (dhis2_org_unit ~ '^[A-Za-z][A-Za-z0-9]{10}$');
create unique index facilities_dhis2_org_unit on public.facilities (organization_id, dhis2_org_unit)
  where dhis2_org_unit is not null;

-- ===========================================================================
-- 2. Forms and their lines
-- ===========================================================================
create table public.health_report_forms (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 120),
  data_set_uid text check (data_set_uid ~ '^[A-Za-z][A-Za-z0-9]{10}$'),
  is_example boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid not null references public.profiles (id),
  row_version integer not null default 1,
  unique (organization_id, id)
);

create table public.health_report_form_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  form_id uuid not null,
  position integer not null check (position between 1 and 500),
  name text not null check (char_length(name) between 1 and 200),
  data_element_uid text check (data_element_uid ~ '^[A-Za-z][A-Za-z0-9]{10}$'),
  category_option_combo_uid text check (category_option_combo_uid ~ '^[A-Za-z][A-Za-z0-9]{10}$'),
  -- A counter and its options (checked by private.health_rule), or null: typed by hand.
  rule jsonb check (rule is null or jsonb_typeof(rule) = 'object'),
  unique (organization_id, id),
  foreign key (organization_id, form_id) references public.health_report_forms (organization_id, id),
  check (category_option_combo_uid is null or data_element_uid is not null),
  constraint health_report_form_lines_position unique (form_id, position) deferrable initially deferred
);
create unique index health_report_form_lines_value on public.health_report_form_lines
  (form_id, data_element_uid, coalesce(category_option_combo_uid, '')) where data_element_uid is not null;

-- ===========================================================================
-- 3. Reports and their versions
-- ===========================================================================
create table public.health_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  form_id uuid not null,
  -- The first day of the month reported.
  period date not null check (extract(day from period) = 1),
  current_version integer not null default 1 check (current_version >= 1),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles (id),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (facility_id, form_id, period),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, form_id) references public.health_report_forms (organization_id, id)
);

create table public.health_report_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  report_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved')),
  -- The form's lines when counted, each with its figures:
  -- [{id, position, name, data_element_uid, category_option_combo_uid, rule, computed, value, reason, corrected_by, corrected_at}]
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  -- {uncoded_diagnoses, no_birth_date}: counts only.
  warnings jsonb not null default '{}'::jsonb,
  counted_at timestamptz not null,
  prepared_at timestamptz not null default now(),
  prepared_by uuid not null references public.profiles (id),
  approved_at timestamptz,
  approved_by uuid references public.profiles (id),
  -- Why this version replaces the one before (version 2 and later).
  reason text check (char_length(reason) between 3 and 300),
  unique (report_id, version),
  foreign key (organization_id, report_id) references public.health_reports (organization_id, id),
  check ((status = 'approved') = (approved_at is not null and approved_by is not null)),
  check ((version = 1) = (reason is null))
);

-- An approved version is never changed; no version is ever deleted.
create function private.health_version_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or old.status = 'approved' then raise exception 'REPORT_LOCKED'; end if;
  if new.report_id <> old.report_id or new.version <> old.version or new.organization_id <> old.organization_id then
    raise exception 'REPORT_LOCKED';
  end if;
  return new;
end $$;
create trigger health_report_versions_guard before update or delete on public.health_report_versions
  for each row execute function private.health_version_guard();
create trigger health_reports_no_delete before delete on public.health_reports
  for each row execute function private.forbid_change();

alter table public.health_report_forms enable row level security;
alter table public.health_report_form_lines enable row level security;
alter table public.health_reports enable row level security;
alter table public.health_report_versions enable row level security;
revoke all on public.health_report_forms, public.health_report_form_lines, public.health_reports,
  public.health_report_versions from anon, authenticated;

-- ===========================================================================
-- 4. Rules and counters
-- ===========================================================================
create function private.require_health_reporter(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'report.government.manage');
end $$;

-- An ICD-10 code without its dot, upper case: "b50.9" → "B509".
create function private.icd_key(p_code text) returns text
language sql immutable set search_path = '' as $$
  select nullif(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), '');
$$;

-- One pattern: a code (matches itself and its subcodes) or a range of 3-character categories ("A00-A09").
create function private.icd_matches(p_key text, p_patterns jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p_key is not null and exists (
    select 1 from jsonb_array_elements_text(p_patterns) x
    where case when x like '%-%' then left(p_key, 3) between split_part(x, '-', 1) and split_part(x, '-', 2)
               else p_key like x || '%' end);
$$;

create function private.age_months(p_birth date, p_day date) returns integer
language sql immutable set search_path = '' as $$
  select (extract(year from age(p_day, p_birth)) * 12 + extract(month from age(p_day, p_birth)))::integer;
$$;

-- Sex and age band of a rule, for one person on the day of the event. With an age band, no date of birth: left out.
create function private.health_person_matches(p_sex text, p_birth date, p_day date, p_rule jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select (p_rule ->> 'sex' is null or p_sex = p_rule ->> 'sex')
    and (p_rule ->> 'age_min_months' is null and p_rule ->> 'age_max_months' is null
         or p_birth is not null
            and private.age_months(p_birth, p_day) >= coalesce((p_rule ->> 'age_min_months')::integer, 0)
            and (p_rule ->> 'age_max_months' is null or private.age_months(p_birth, p_day) < (p_rule ->> 'age_max_months')::integer));
$$;

-- Checks a rule and returns it in its stored form (only known options, no nulls). Null stays null (typed by hand).
create function private.health_rule(p_organization_id uuid, p_rule jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_counter text;
  v_allowed text[];
  v_out jsonb;
  v_min integer;
  v_max integer;
  v_list jsonb;
  v_x text;
begin
  if p_rule is null or jsonb_typeof(p_rule) = 'null' then return null; end if;
  if jsonb_typeof(p_rule) <> 'object' then raise exception 'INVALID_RULE'; end if;
  v_counter := p_rule ->> 'counter';
  v_allowed := case v_counter
    when 'visits' then array['visit_types']
    when 'new_patients' then array[]::text[]
    when 'diagnoses' then array['icd10', 'certainty']
    when 'lab_tests' then array['test_ids', 'result']
    when 'referrals' then array['outcomes'] end;
  if v_allowed is null then raise exception 'INVALID_RULE'; end if;
  v_allowed := v_allowed || array['counter', 'sex', 'age_min_months', 'age_max_months'];
  if exists (select 1 from jsonb_object_keys(p_rule) k where not k = any (v_allowed)) then raise exception 'INVALID_RULE'; end if;
  v_out := jsonb_build_object('counter', v_counter);

  if jsonb_typeof(p_rule -> 'sex') = 'string' then
    if p_rule ->> 'sex' not in ('female', 'male') then raise exception 'INVALID_RULE'; end if;
    v_out := v_out || jsonb_build_object('sex', p_rule ->> 'sex');
  elsif p_rule ? 'sex' and jsonb_typeof(p_rule -> 'sex') <> 'null' then raise exception 'INVALID_RULE';
  end if;
  begin
    v_min := (p_rule ->> 'age_min_months')::integer;
    v_max := (p_rule ->> 'age_max_months')::integer;
  exception when others then raise exception 'INVALID_RULE';
  end;
  if (v_min is not null and (v_min < 0 or v_min > 1500)) or (v_max is not null and (v_max < 1 or v_max > 1500))
     or (v_min is not null and v_max is not null and v_max <= v_min) then
    raise exception 'INVALID_RULE';
  end if;
  if v_min is not null and v_min > 0 then v_out := v_out || jsonb_build_object('age_min_months', v_min); end if;
  if v_max is not null then v_out := v_out || jsonb_build_object('age_max_months', v_max); end if;

  if v_counter = 'visits' and jsonb_typeof(p_rule -> 'visit_types') <> 'null' and p_rule ? 'visit_types' then
    v_list := p_rule -> 'visit_types';
    if jsonb_typeof(v_list) <> 'array' or jsonb_array_length(v_list) = 0 or exists (
         select 1 from jsonb_array_elements(v_list) e where jsonb_typeof(e) <> 'string' or e #>> '{}' not in
           ('consultation', 'follow_up', 'emergency', 'procedure', 'imaging_only', 'lab_only', 'pharmacy_only')) then
      raise exception 'INVALID_RULE';
    end if;
    v_out := v_out || jsonb_build_object('visit_types', (select jsonb_agg(distinct e) from jsonb_array_elements_text(v_list) e));
  elsif v_counter = 'diagnoses' then
    v_list := p_rule -> 'icd10';
    if jsonb_typeof(v_list) is distinct from 'array' or jsonb_array_length(v_list) not between 1 and 50 then
      raise exception 'INVALID_RULE';
    end if;
    v_out := v_out || jsonb_build_object('icd10', '[]'::jsonb);
    for v_x in select e from jsonb_array_elements(v_list) e loop
      if jsonb_typeof(v_x::jsonb) <> 'string' then raise exception 'INVALID_RULE'; end if;
      v_x := upper(replace(replace(v_x::jsonb #>> '{}', '.', ''), ' ', ''));
      if v_x ~ '^[A-Z][0-9]{2}-[A-Z][0-9]{2}$' then
        if split_part(v_x, '-', 2) < split_part(v_x, '-', 1) then raise exception 'INVALID_RULE'; end if;
      elsif v_x !~ '^[A-Z][0-9]{2}[0-9A-Z]{0,4}$' then
        raise exception 'INVALID_RULE';
      end if;
      if not (v_out -> 'icd10') ? v_x then v_out := jsonb_set(v_out, '{icd10}', (v_out -> 'icd10') || to_jsonb(v_x)); end if;
    end loop;
    if p_rule ->> 'certainty' is not null then
      if p_rule ->> 'certainty' <> 'confirmed' then raise exception 'INVALID_RULE'; end if;
      v_out := v_out || jsonb_build_object('certainty', 'confirmed');
    end if;
  elsif v_counter = 'lab_tests' then
    v_list := p_rule -> 'test_ids';
    if jsonb_typeof(v_list) is distinct from 'array' or jsonb_array_length(v_list) not between 1 and 20 then
      raise exception 'INVALID_RULE';
    end if;
    begin
      if (select count(*) from jsonb_array_elements_text(v_list) e) <> (select count(*) from public.lab_tests t
            where t.organization_id = p_organization_id and t.id in (select e::uuid from jsonb_array_elements_text(v_list) e)) then
        raise exception 'INVALID_RULE';
      end if;
    exception when invalid_text_representation then raise exception 'INVALID_RULE';
    end;
    v_out := v_out || jsonb_build_object('test_ids', (select jsonb_agg(distinct e) from jsonb_array_elements_text(v_list) e),
      'result', coalesce(p_rule ->> 'result', 'any'));
    if v_out ->> 'result' not in ('any', 'positive') then raise exception 'INVALID_RULE'; end if;
  elsif v_counter = 'referrals' then
    v_list := coalesce(nullif(p_rule -> 'outcomes', 'null'::jsonb), '["referred", "transferred"]'::jsonb);
    if jsonb_typeof(v_list) <> 'array' or jsonb_array_length(v_list) = 0 or exists (
         select 1 from jsonb_array_elements(v_list) e where jsonb_typeof(e) <> 'string' or e #>> '{}' not in ('referred', 'transferred')) then
      raise exception 'INVALID_RULE';
    end if;
    v_out := v_out || jsonb_build_object('outcomes', (select jsonb_agg(distinct e) from jsonb_array_elements_text(v_list) e));
  end if;
  return v_out;
end $$;

-- One line's figure for one site and month (the site's days). The rule was checked by private.health_rule.
create function private.health_count(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date, p_rule jsonb)
returns integer
language plpgsql stable set search_path = '' as $$
declare
  v_tz text := (select f.timezone from public.facilities f where f.id = p_facility_id and f.organization_id = p_organization_id);
  v_counter text := p_rule ->> 'counter';
  v_n integer;
begin
  if v_counter = 'visits' then
    select count(*) into v_n
    from public.visits v join public.patients p on p.id = v.patient_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
      and v.status <> 'cancelled' and p.status <> 'removed'
      and (p_rule -> 'visit_types' is null or v.visit_type in (select jsonb_array_elements_text(p_rule -> 'visit_types')))
      and private.health_person_matches(p.sex, p.date_of_birth, v.ticket_date, p_rule);
  elsif v_counter = 'new_patients' then
    -- Registered here; patients brought in from paper registers (02.12) are not new.
    select count(*) into v_n
    from public.patients p
    where p.organization_id = p_organization_id and p.registered_facility_id = p_facility_id
      and p.source = 'qlinicpal' and p.status <> 'removed'
      and (p.created_at at time zone v_tz)::date between p_from and p_to
      and private.health_person_matches(p.sex, p.date_of_birth, (p.created_at at time zone v_tz)::date, p_rule);
  elsif v_counter = 'diagnoses' then
    -- Each diagnosis of the latest signed version of each consultation of a visit of the month.
    select count(*) into v_n
    from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    join public.visits v on v.id = n.visit_id
    join public.patients p on p.id = n.patient_id
    cross join lateral jsonb_array_elements(case when jsonb_typeof(cv.content -> 'diagnoses') = 'array'
                                                 then cv.content -> 'diagnoses' else '[]'::jsonb end) d
    where n.organization_id = p_organization_id and n.kind = 'consultation' and n.current_version > 0
      and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to and p.status <> 'removed'
      and private.icd_matches(private.icd_key(d.value ->> 'code'), p_rule -> 'icd10')
      and (p_rule ->> 'certainty' is null or d.value ->> 'certainty' = 'confirmed')
      and private.health_person_matches(p.sex, p.date_of_birth, v.ticket_date, p_rule);
  elsif v_counter = 'lab_tests' then
    select count(*) into v_n
    from public.lab_order_items it
    join public.lab_orders o on o.id = it.order_id
    join public.patients p on p.id = o.patient_id
    left join public.lab_results r on r.item_id = it.id and r.version = it.validated_version
    where it.organization_id = p_organization_id and o.facility_id = p_facility_id
      and it.validated_version > 0 and it.status <> 'cancelled' and p.status <> 'removed'
      and (it.validated_at at time zone v_tz)::date between p_from and p_to
      and it.test_id in (select e::uuid from jsonb_array_elements_text(p_rule -> 'test_ids') e)
      and (p_rule ->> 'result' = 'any' or r.flag in ('abnormal', 'critical'))
      and private.health_person_matches(p.sex, p.date_of_birth, (it.validated_at at time zone v_tz)::date, p_rule);
  elsif v_counter = 'referrals' then
    select count(*) into v_n
    from public.visits v join public.patients p on p.id = v.patient_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
      and v.status <> 'cancelled' and p.status <> 'removed'
      and v.outcome in (select jsonb_array_elements_text(p_rule -> 'outcomes'))
      and private.health_person_matches(p.sex, p.date_of_birth, v.ticket_date, p_rule);
  else
    raise exception 'INVALID_RULE';
  end if;
  return v_n;
end $$;

-- What cannot be counted well this month: diagnoses without a code, patients seen without a date of birth.
create function private.health_warnings(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'uncoded_diagnoses', (
      select count(*) from public.clinical_notes n
      join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
      join public.visits v on v.id = n.visit_id
      cross join lateral jsonb_array_elements(case when jsonb_typeof(cv.content -> 'diagnoses') = 'array'
                                                   then cv.content -> 'diagnoses' else '[]'::jsonb end) d
      where n.organization_id = p_organization_id and n.kind = 'consultation' and n.current_version > 0
        and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
        and private.icd_key(d.value ->> 'code') is null),
    'no_birth_date', (
      select count(distinct v.patient_id) from public.visits v join public.patients p on p.id = v.patient_id
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
        and v.status <> 'cancelled' and p.status <> 'removed' and p.date_of_birth is null));
$$;

-- The form's lines with their figures; corrections of the lines before (by line id) are kept.
create function private.health_count_lines(p_organization_id uuid, p_facility_id uuid, p_form_id uuid, p_period date,
  p_before jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'position', l.position, 'name', l.name, 'data_element_uid', l.data_element_uid,
      'category_option_combo_uid', l.category_option_combo_uid, 'rule', l.rule,
      'computed', case when l.rule is null then null
                       else private.health_count(p_organization_id, p_facility_id, p_period,
                              (p_period + interval '1 month' - interval '1 day')::date, l.rule) end,
      'value', b.item -> 'value', 'reason', b.item -> 'reason', 'corrected_by', b.item -> 'corrected_by',
      'corrected_at', b.item -> 'corrected_at') order by l.position), '[]'::jsonb)
  from public.health_report_form_lines l
  left join lateral (select x as item from jsonb_array_elements(coalesce(p_before, '[]'::jsonb)) x
                     where x ->> 'id' = l.id::text and x ->> 'reason' is not null limit 1) b on true
  where l.organization_id = p_organization_id and l.form_id = p_form_id;
$$;

-- ===========================================================================
-- 5. Reading
-- ===========================================================================
create function private.health_form_json(p_form public.health_report_forms) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_form.id, 'name', p_form.name, 'data_set_uid', p_form.data_set_uid,
    'is_example', p_form.is_example, 'archived', p_form.archived_at is not null, 'row_version', p_form.row_version,
    'updated_at', p_form.updated_at,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'position', l.position, 'name', l.name,
                         'data_element_uid', l.data_element_uid, 'category_option_combo_uid', l.category_option_combo_uid,
                         'rule', l.rule) order by l.position)
                       from public.health_report_form_lines l where l.form_id = p_form.id), '[]'::jsonb));
$$;

-- Forms (with their line counts) and the sites the person can access, with their org unit ids.
create function public.get_health_reporting(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_health_reporter(p_organization_id);
  return jsonb_build_object(
    'forms', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'data_set_uid', f.data_set_uid,
                'is_example', f.is_example, 'archived', f.archived_at is not null, 'row_version', f.row_version,
                'lines', (select count(*) from public.health_report_form_lines l where l.form_id = f.id),
                'covered', (select count(*) from public.health_report_form_lines l where l.form_id = f.id and l.rule is not null))
              order by f.archived_at nulls first, f.created_at), '[]'::jsonb)
              from public.health_report_forms f where f.organization_id = p_organization_id),
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'code', f.code, 'timezone', f.timezone,
                'dhis2_org_unit', f.dhis2_org_unit, 'row_version', f.row_version) order by f.name), '[]'::jsonb)
              from public.facilities f
              where f.organization_id = p_organization_id and f.archived_at is null
                and app.can_access_facility(p_organization_id, f.id)),
    'can_approve', app.has_role(p_organization_id, 'owner'));
end $$;

create function public.get_health_report_form(p_organization_id uuid, p_form_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_form public.health_report_forms;
begin
  perform private.require_health_reporter(p_organization_id);
  select * into v_form from public.health_report_forms f where f.organization_id = p_organization_id and f.id = p_form_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return private.health_form_json(v_form);
end $$;

create function private.health_report_json(p_report public.health_reports, p_version integer) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_report.id, 'period', p_report.period, 'current_version', p_report.current_version,
    'row_version', p_report.row_version,
    'site', (select jsonb_build_object('id', f.id, 'name', f.name, 'code', f.code, 'timezone', f.timezone,
               'dhis2_org_unit', f.dhis2_org_unit) from public.facilities f where f.id = p_report.facility_id),
    'form', (select jsonb_build_object('id', f.id, 'name', f.name, 'data_set_uid', f.data_set_uid, 'is_example', f.is_example)
             from public.health_report_forms f where f.id = p_report.form_id),
    'versions', (select jsonb_agg(jsonb_build_object('version', v.version, 'status', v.status, 'prepared_at', v.prepared_at,
                   'prepared_by', (select pr.full_name from public.profiles pr where pr.id = v.prepared_by),
                   'approved_at', v.approved_at,
                   'approved_by', (select pr.full_name from public.profiles pr where pr.id = v.approved_by),
                   'reason', v.reason) order by v.version desc)
                 from public.health_report_versions v where v.report_id = p_report.id),
    'version', (select jsonb_build_object('version', v.version, 'status', v.status, 'lines', v.lines, 'warnings', v.warnings,
                  'counted_at', v.counted_at, 'approved_at', v.approved_at,
                  'approved_by', (select pr.full_name from public.profiles pr where pr.id = v.approved_by), 'reason', v.reason)
                from public.health_report_versions v
                where v.report_id = p_report.id and v.version = coalesce(p_version, p_report.current_version)));
$$;

-- The report, if the person may reach its site.
create function private.health_report_for(p_organization_id uuid, p_report_id uuid) returns public.health_reports
language plpgsql stable set search_path = '' as $$
declare
  v_report public.health_reports;
begin
  select * into v_report from public.health_reports r where r.organization_id = p_organization_id and r.id = p_report_id;
  if not found or not app.can_access_facility(p_organization_id, v_report.facility_id) then raise exception 'NOT_FOUND'; end if;
  return v_report;
end $$;

create function public.list_health_reports(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_health_reporter(p_organization_id);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'period', r.period, 'current_version', r.current_version,
            'status', v.status, 'approved_at', v.approved_at, 'site_id', f.id, 'site_name', f.name,
            'form_id', hf.id, 'form_name', hf.name, 'updated_at', r.updated_at)
          order by r.period desc, f.name, hf.name), '[]'::jsonb)
    from public.health_reports r
    join public.health_report_versions v on v.report_id = r.id and v.version = r.current_version
    join public.facilities f on f.id = r.facility_id
    join public.health_report_forms hf on hf.id = r.form_id
    where r.organization_id = p_organization_id and (p_facility_id is null or r.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, r.facility_id));
end $$;

create function public.get_health_report(p_organization_id uuid, p_report_id uuid, p_version integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_report public.health_reports;
  v_json jsonb;
begin
  perform private.require_health_reporter(p_organization_id);
  v_report := private.health_report_for(p_organization_id, p_report_id);
  v_json := private.health_report_json(v_report, p_version);
  if v_json -> 'version' is null or jsonb_typeof(v_json -> 'version') = 'null' then raise exception 'NOT_FOUND'; end if;
  return v_json;
end $$;

-- ===========================================================================
-- 6. Setting up
-- ===========================================================================
create function public.set_facility_org_unit(p_organization_id uuid, p_facility_id uuid, p_org_unit text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'unit', p_org_unit);
  v_existing jsonb;
  v_unit text := nullif(btrim(coalesce(p_org_unit, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_facility_org_unit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id)
     or not app.can_access_facility(p_organization_id, p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  if v_unit is not null and v_unit !~ '^[A-Za-z][A-Za-z0-9]{10}$' then raise exception 'INVALID_ORG_UNIT'; end if;
  if v_unit is not null and exists (select 1 from public.facilities f where f.organization_id = p_organization_id
       and f.dhis2_org_unit = v_unit and f.id <> p_facility_id) then
    raise exception 'ORG_UNIT_TAKEN';
  end if;
  update public.facilities f set dhis2_org_unit = v_unit, updated_at = now(), row_version = f.row_version + 1
    where f.id = p_facility_id;
  perform private.write_audit(p_organization_id, p_facility_id, 'facility.org_unit', 'facility', p_facility_id,
    jsonb_build_object('set', v_unit is not null));
  v_response := jsonb_build_object('id', p_facility_id, 'dhis2_org_unit', v_unit);
  perform private.idempotency_store('set_facility_org_unit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Creates (p_form_id null) or replaces a form's name and lines. Lines keep their id when sent with it.
-- p_definition: {name, data_set_uid, lines: [{id?, name, data_element_uid, category_option_combo_uid, rule}]}
create function public.save_health_report_form(p_organization_id uuid, p_form_id uuid, p_row_version integer,
  p_definition jsonb, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'form', p_form_id, 'row', p_row_version, 'def', p_definition);
  v_existing jsonb;
  v_form public.health_report_forms;
  v_name text;
  v_set text;
  v_lines jsonb;
  v_line jsonb;
  v_pos integer := 0;
  v_id uuid;
  v_kept uuid[] := array[]::uuid[];
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('save_health_report_form', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  if p_definition is null or jsonb_typeof(p_definition) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  v_name := btrim(coalesce(p_definition ->> 'name', ''));
  if char_length(v_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  v_set := nullif(btrim(coalesce(p_definition ->> 'data_set_uid', '')), '');
  if v_set is not null and v_set !~ '^[A-Za-z][A-Za-z0-9]{10}$' then raise exception 'INVALID_UID'; end if;
  v_lines := p_definition -> 'lines';
  if jsonb_typeof(v_lines) is distinct from 'array' or jsonb_array_length(v_lines) > 500 then raise exception 'INVALID_REQUEST'; end if;

  if p_form_id is null then
    insert into public.health_report_forms (organization_id, name, data_set_uid, created_by, updated_by)
      values (p_organization_id, v_name, v_set, v_user, v_user) returning * into v_form;
  else
    select * into v_form from public.health_report_forms f
      where f.organization_id = p_organization_id and f.id = p_form_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_form.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    update public.health_report_forms f set name = v_name, data_set_uid = v_set, updated_at = now(), updated_by = v_user,
        row_version = f.row_version + 1
      where f.id = v_form.id returning * into v_form;
  end if;

  -- Lines sent with an id of this form keep it; the others are new. Lines not sent are removed.
  for v_line in select value from jsonb_array_elements(v_lines) loop
    if jsonb_typeof(v_line) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
    v_pos := v_pos + 1;
    begin
      v_id := nullif(v_line ->> 'id', '')::uuid;
    exception when invalid_text_representation then raise exception 'INVALID_REQUEST';
    end;
    if v_id is not null and not exists (select 1 from public.health_report_form_lines l where l.id = v_id and l.form_id = v_form.id) then
      v_id := null;
    end if;
    if v_id is null or v_id = any (v_kept) then v_id := gen_random_uuid(); end if;
    v_kept := v_kept || v_id;
  end loop;
  delete from public.health_report_form_lines l where l.form_id = v_form.id and not l.id = any (v_kept);

  v_pos := 0;
  for v_line in select value from jsonb_array_elements(v_lines) loop
    v_pos := v_pos + 1;
    v_id := v_kept[v_pos];
    if char_length(btrim(coalesce(v_line ->> 'name', ''))) not between 1 and 200 then raise exception 'INVALID_NAME'; end if;
    if nullif(v_line ->> 'data_element_uid', '') !~ '^[A-Za-z][A-Za-z0-9]{10}$'
       or nullif(v_line ->> 'category_option_combo_uid', '') !~ '^[A-Za-z][A-Za-z0-9]{10}$'
       or (nullif(v_line ->> 'category_option_combo_uid', '') is not null and nullif(v_line ->> 'data_element_uid', '') is null) then
      raise exception 'INVALID_UID';
    end if;
    insert into public.health_report_form_lines (id, organization_id, form_id, position, name, data_element_uid,
        category_option_combo_uid, rule)
      values (v_id, p_organization_id, v_form.id, v_pos, btrim(v_line ->> 'name'), nullif(v_line ->> 'data_element_uid', ''),
        nullif(v_line ->> 'category_option_combo_uid', ''), private.health_rule(p_organization_id, v_line -> 'rule'))
      on conflict (id) do update set position = excluded.position, name = excluded.name,
        data_element_uid = excluded.data_element_uid, category_option_combo_uid = excluded.category_option_combo_uid,
        rule = excluded.rule;
  end loop;

  begin
    set constraints public.health_report_form_lines_position immediate;
  exception when unique_violation then raise exception 'INVALID_REQUEST';
  end;
  perform private.write_audit(p_organization_id, null, 'health_report_form.saved', 'health_report_form', v_form.id,
    jsonb_build_object('lines', v_pos,
      'covered', (select count(*) from public.health_report_form_lines l where l.form_id = v_form.id and l.rule is not null),
      'created', p_form_id is null));
  v_response := private.health_form_json(v_form);
  perform private.idempotency_store('save_health_report_form', p_idempotency_key, v_request, v_response);
  return v_response;
exception when unique_violation then
  raise exception 'DUPLICATE_LINE';
end $$;

-- A starting point while the clinic gets the official form: typical outpatient lines with rules, no DHIS2 ids.
create function public.create_example_health_report_form(p_organization_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id);
  v_existing jsonb;
  v_fr boolean;
  v_form public.health_report_forms;
  v_lines jsonb;
  v_line jsonb;
  v_pos integer := 0;
  v_response jsonb;
  c constant jsonb := '["consultation", "emergency"]';
begin
  v_existing := private.idempotency_lookup('create_example_health_report_form', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  v_fr := coalesce((select o.default_locale like 'fr%' from public.organizations o where o.id = p_organization_id), true);
  -- [English name, French name, rule]
  v_lines := jsonb_build_array(
    jsonb_build_array('New consultations — female, under 5', 'Nouvelles consultations — féminin, moins de 5 ans',
      jsonb_build_object('counter', 'visits', 'visit_types', c, 'sex', 'female', 'age_max_months', 60)),
    jsonb_build_array('New consultations — male, under 5', 'Nouvelles consultations — masculin, moins de 5 ans',
      jsonb_build_object('counter', 'visits', 'visit_types', c, 'sex', 'male', 'age_max_months', 60)),
    jsonb_build_array('New consultations — female, 5 and over', 'Nouvelles consultations — féminin, 5 ans et plus',
      jsonb_build_object('counter', 'visits', 'visit_types', c, 'sex', 'female', 'age_min_months', 60)),
    jsonb_build_array('New consultations — male, 5 and over', 'Nouvelles consultations — masculin, 5 ans et plus',
      jsonb_build_object('counter', 'visits', 'visit_types', c, 'sex', 'male', 'age_min_months', 60)),
    jsonb_build_array('Follow-up visits', 'Consultations de suivi',
      jsonb_build_object('counter', 'visits', 'visit_types', '["follow_up"]'::jsonb)),
    jsonb_build_array('New patients registered', 'Nouveaux patients enregistrés', jsonb_build_object('counter', 'new_patients')),
    jsonb_build_array('Malaria, all cases (B50–B54)', 'Paludisme, tous les cas (B50–B54)',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["B50-B54"]'::jsonb)),
    jsonb_build_array('Confirmed malaria — under 5', 'Paludisme confirmé — moins de 5 ans',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["B50-B54"]'::jsonb, 'certainty', 'confirmed', 'age_max_months', 60)),
    jsonb_build_array('Confirmed malaria — 5 and over', 'Paludisme confirmé — 5 ans et plus',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["B50-B54"]'::jsonb, 'certainty', 'confirmed', 'age_min_months', 60)),
    jsonb_build_array('Malaria tests done (choose the tests)', 'Tests du paludisme réalisés (choisir les examens)', null),
    jsonb_build_array('Malaria tests positive (choose the tests)', 'Tests du paludisme positifs (choisir les examens)', null),
    jsonb_build_array('Diarrhoea (A00–A09) — under 5', 'Diarrhées (A00–A09) — moins de 5 ans',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["A00-A09"]'::jsonb, 'age_max_months', 60)),
    jsonb_build_array('Acute respiratory infections (J00–J22)', 'Infections respiratoires aiguës (J00–J22)',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["J00-J22"]'::jsonb)),
    jsonb_build_array('Typhoid fever (A01)', 'Fièvre typhoïde (A01)',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["A01"]'::jsonb)),
    jsonb_build_array('Hypertension (I10–I15)', 'Hypertension artérielle (I10–I15)',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["I10-I15"]'::jsonb)),
    jsonb_build_array('Diabetes (E10–E14)', 'Diabète (E10–E14)',
      jsonb_build_object('counter', 'diagnoses', 'icd10', '["E10-E14"]'::jsonb)),
    jsonb_build_array('Referrals to another facility', 'Références vers une autre structure',
      jsonb_build_object('counter', 'referrals')));

  insert into public.health_report_forms (organization_id, name, is_example, created_by, updated_by)
    values (p_organization_id, case when v_fr then 'Exemple — rapport mensuel de consultations (pas le formulaire officiel)'
                                    else 'Example — monthly outpatient report (not the official form)' end,
            true, v_user, v_user)
    returning * into v_form;
  for v_line in select value from jsonb_array_elements(v_lines) loop
    v_pos := v_pos + 1;
    insert into public.health_report_form_lines (organization_id, form_id, position, name, rule)
      values (p_organization_id, v_form.id, v_pos, case when v_fr then v_line ->> 1 else v_line ->> 0 end,
              private.health_rule(p_organization_id, v_line -> 2));
  end loop;
  perform private.write_audit(p_organization_id, null, 'health_report_form.saved', 'health_report_form', v_form.id,
    jsonb_build_object('lines', v_pos, 'covered', v_pos - 2, 'created', true, 'example', true));
  v_response := private.health_form_json(v_form);
  perform private.idempotency_store('create_example_health_report_form', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.archive_health_report_form(p_organization_id uuid, p_form_id uuid, p_row_version integer,
  p_archived boolean, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'form', p_form_id, 'row', p_row_version, 'archived', p_archived);
  v_existing jsonb;
  v_form public.health_report_forms;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('archive_health_report_form', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  if p_archived is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_form from public.health_report_forms f where f.organization_id = p_organization_id and f.id = p_form_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_form.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  update public.health_report_forms f set archived_at = case when p_archived then coalesce(f.archived_at, now()) end,
      updated_at = now(), updated_by = v_user, row_version = f.row_version + 1
    where f.id = v_form.id returning * into v_form;
  perform private.write_audit(p_organization_id, null, 'health_report_form.archived', 'health_report_form', v_form.id,
    jsonb_build_object('archived', p_archived));
  v_response := private.health_form_json(v_form);
  perform private.idempotency_store('archive_health_report_form', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 7. The monthly report
-- ===========================================================================
-- Prepares the report of a month that has ended at the site; an existing report is returned as it is.
create function public.prepare_health_report(p_organization_id uuid, p_facility_id uuid, p_form_id uuid, p_period date,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'form', p_form_id, 'period', p_period);
  v_existing jsonb;
  v_tz text;
  v_today date;
  v_report public.health_reports;
  v_lines jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('prepare_health_report', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  if not found or not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'NOT_FOUND'; end if;
  if not exists (select 1 from public.health_report_forms f where f.organization_id = p_organization_id and f.id = p_form_id
                 and f.archived_at is null) then
    raise exception 'NOT_FOUND';
  end if;
  v_today := (now() at time zone v_tz)::date;
  if p_period is null or extract(day from p_period) <> 1 or p_period < (date_trunc('month', v_today) - interval '5 years')::date then
    raise exception 'INVALID_PERIOD';
  end if;
  if p_period + interval '1 month' > v_today then raise exception 'PERIOD_NOT_ENDED'; end if;

  select * into v_report from public.health_reports r
    where r.facility_id = p_facility_id and r.form_id = p_form_id and r.period = p_period;
  if not found then
    v_lines := private.health_count_lines(p_organization_id, p_facility_id, p_form_id, p_period, null);
    if jsonb_array_length(v_lines) = 0 then raise exception 'EMPTY_FORM'; end if;
    insert into public.health_reports (organization_id, facility_id, form_id, period, created_by)
      values (p_organization_id, p_facility_id, p_form_id, p_period, v_user) returning * into v_report;
    insert into public.health_report_versions (organization_id, report_id, version, lines, warnings, counted_at, prepared_by)
      values (p_organization_id, v_report.id, 1, v_lines,
              private.health_warnings(p_organization_id, p_facility_id, p_period, (p_period + interval '1 month' - interval '1 day')::date),
              now(), v_user);
    perform private.write_audit(p_organization_id, p_facility_id, 'health_report.prepared', 'health_report', v_report.id,
      jsonb_build_object('period', to_char(p_period, 'YYYY-MM'), 'version', 1, 'lines', jsonb_array_length(v_lines)));
  end if;
  v_response := private.health_report_json(v_report, null);
  perform private.idempotency_store('prepare_health_report', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The report, locked for a change, at the row version the person saw.
create function private.health_lock(p_organization_id uuid, p_report_id uuid, p_row_version integer)
returns public.health_reports
language plpgsql set search_path = '' as $$
declare
  v_report public.health_reports;
begin
  v_report := private.health_report_for(p_organization_id, p_report_id);
  select * into v_report from public.health_reports r where r.id = v_report.id for update;
  if v_report.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  return v_report;
end $$;

-- Its current version, which must be a draft.
create function private.health_draft(p_report public.health_reports) returns public.health_report_versions
language plpgsql set search_path = '' as $$
declare
  v_version public.health_report_versions;
begin
  select * into v_version from public.health_report_versions v
    where v.report_id = p_report.id and v.version = p_report.current_version for update;
  if v_version.status <> 'draft' then raise exception 'REPORT_APPROVED'; end if;
  return v_version;
end $$;

-- Counts every line of the draft again, with the form as it is now; corrections are kept.
create function public.recount_health_report(p_organization_id uuid, p_report_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'report', p_report_id, 'row', p_row_version);
  v_existing jsonb;
  v_report public.health_reports;
  v_version public.health_report_versions;
  v_lines jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('recount_health_report', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  v_report := private.health_lock(p_organization_id, p_report_id, p_row_version);
  v_version := private.health_draft(v_report);
  v_lines := private.health_count_lines(p_organization_id, v_report.facility_id, v_report.form_id, v_report.period, v_version.lines);
  if jsonb_array_length(v_lines) = 0 then raise exception 'EMPTY_FORM'; end if;
  update public.health_report_versions v set lines = v_lines, counted_at = now(),
      warnings = private.health_warnings(p_organization_id, v_report.facility_id, v_report.period,
                   (v_report.period + interval '1 month' - interval '1 day')::date)
    where v.id = v_version.id;
  update public.health_reports r set row_version = r.row_version + 1, updated_at = now() where r.id = v_report.id
    returning * into v_report;
  perform private.write_audit(p_organization_id, v_report.facility_id, 'health_report.recounted', 'health_report', v_report.id,
    jsonb_build_object('period', to_char(v_report.period, 'YYYY-MM'), 'version', v_version.version));
  v_response := private.health_report_json(v_report, null);
  perform private.idempotency_store('recount_health_report', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Sets a line's figure (with a reason), or removes the correction (p_value null): the computed figure is used again.
create function public.correct_health_report_value(p_organization_id uuid, p_report_id uuid, p_row_version integer,
  p_line_id uuid, p_value integer, p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'report', p_report_id, 'row', p_row_version, 'line', p_line_id,
                                        'value', p_value, 'reason', p_reason);
  v_existing jsonb;
  v_report public.health_reports;
  v_version public.health_report_versions;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_index integer;
  v_line jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('correct_health_report_value', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  v_report := private.health_lock(p_organization_id, p_report_id, p_row_version);
  v_version := private.health_draft(v_report);
  select x.i - 1, x.line into v_index, v_line from jsonb_array_elements(v_version.lines) with ordinality as x(line, i)
    where x.line ->> 'id' = p_line_id::text;
  if v_index is null then raise exception 'NOT_FOUND'; end if;
  if p_value is not null then
    if p_value < 0 or p_value > 9999999 then raise exception 'INVALID_VALUE'; end if;
    if v_reason is null or char_length(v_reason) not between 3 and 300 then raise exception 'INVALID_REASON'; end if;
    v_line := v_line || jsonb_build_object('value', p_value, 'reason', v_reason,
      'corrected_by', (select pr.full_name from public.profiles pr where pr.id = v_user), 'corrected_at', now());
  else
    v_line := v_line || jsonb_build_object('value', null, 'reason', null, 'corrected_by', null, 'corrected_at', null);
  end if;
  update public.health_report_versions v set lines = jsonb_set(v.lines, array[v_index::text], v_line) where v.id = v_version.id;
  update public.health_reports r set row_version = r.row_version + 1, updated_at = now() where r.id = v_report.id
    returning * into v_report;
  perform private.write_audit(p_organization_id, v_report.facility_id, 'health_report.corrected', 'health_report', v_report.id,
    jsonb_build_object('period', to_char(v_report.period, 'YYYY-MM'), 'version', v_version.version, 'line', v_line ->> 'name',
                       'reason', v_reason, 'cleared', p_value is null));
  v_response := private.health_report_json(v_report, null);
  perform private.idempotency_store('correct_health_report_value', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The owner approves the draft: it is locked.
create function public.approve_health_report(p_organization_id uuid, p_report_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'report', p_report_id, 'row', p_row_version);
  v_existing jsonb;
  v_report public.health_reports;
  v_version public.health_report_versions;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('approve_health_report', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  if not app.has_role(p_organization_id, 'owner') then raise exception 'PERMISSION_DENIED'; end if;
  v_report := private.health_lock(p_organization_id, p_report_id, p_row_version);
  v_version := private.health_draft(v_report);
  update public.health_report_versions v set status = 'approved', approved_at = now(), approved_by = v_user where v.id = v_version.id;
  update public.health_reports r set row_version = r.row_version + 1, updated_at = now() where r.id = v_report.id
    returning * into v_report;
  perform private.write_audit(p_organization_id, v_report.facility_id, 'health_report.approved', 'health_report', v_report.id,
    jsonb_build_object('period', to_char(v_report.period, 'YYYY-MM'), 'version', v_version.version,
      'corrected', (select count(*) from jsonb_array_elements(v_version.lines) x where x ->> 'reason' is not null)));
  v_response := private.health_report_json(v_report, null);
  perform private.idempotency_store('approve_health_report', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- A new draft version after an approved one: counted again with the form as it is now, corrections carried over.
create function public.revise_health_report(p_organization_id uuid, p_report_id uuid, p_row_version integer, p_reason text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'report', p_report_id, 'row', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_report public.health_reports;
  v_version public.health_report_versions;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_lines jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('revise_health_report', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_health_reporter(p_organization_id);
  if v_reason is null or char_length(v_reason) not between 3 and 300 then raise exception 'INVALID_REASON'; end if;
  v_report := private.health_report_for(p_organization_id, p_report_id);
  select * into v_report from public.health_reports r where r.id = v_report.id for update;
  if v_report.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  select * into v_version from public.health_report_versions v where v.report_id = v_report.id and v.version = v_report.current_version;
  if v_version.status <> 'approved' then raise exception 'REPORT_NOT_APPROVED'; end if;
  v_lines := private.health_count_lines(p_organization_id, v_report.facility_id, v_report.form_id, v_report.period, v_version.lines);
  if jsonb_array_length(v_lines) = 0 then raise exception 'EMPTY_FORM'; end if;
  insert into public.health_report_versions (organization_id, report_id, version, lines, warnings, counted_at, prepared_by, reason)
    values (p_organization_id, v_report.id, v_version.version + 1, v_lines,
            private.health_warnings(p_organization_id, v_report.facility_id, v_report.period,
              (v_report.period + interval '1 month' - interval '1 day')::date), now(), v_user, v_reason);
  update public.health_reports r set current_version = v_version.version + 1, row_version = r.row_version + 1, updated_at = now()
    where r.id = v_report.id returning * into v_report;
  perform private.write_audit(p_organization_id, v_report.facility_id, 'health_report.revised', 'health_report', v_report.id,
    jsonb_build_object('period', to_char(v_report.period, 'YYYY-MM'), 'version', v_report.current_version, 'reason', v_reason));
  v_response := private.health_report_json(v_report, null);
  perform private.idempotency_store('revise_health_report', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Notes a file or printout before it is made (format and version, never the figures). DHIS2 files: approved versions
-- of a site with an org unit only.
create function public.record_health_report_export(p_organization_id uuid, p_report_id uuid, p_version integer, p_format text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_report public.health_reports;
  v_status text;
begin
  perform private.require_health_reporter(p_organization_id);
  if p_format is null or p_format not in ('json', 'csv', 'print') then raise exception 'INVALID_REQUEST'; end if;
  v_report := private.health_report_for(p_organization_id, p_report_id);
  select v.status into v_status from public.health_report_versions v where v.report_id = v_report.id and v.version = p_version;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_format <> 'print' then
    if v_status <> 'approved' then raise exception 'REPORT_NOT_APPROVED'; end if;
    if (select f.dhis2_org_unit from public.facilities f where f.id = v_report.facility_id) is null then
      raise exception 'ORG_UNIT_MISSING';
    end if;
  end if;
  perform private.write_audit(p_organization_id, v_report.facility_id, 'health_report.export', 'health_report', v_report.id,
    jsonb_build_object('period', to_char(v_report.period, 'YYYY-MM'), 'version', p_version, 'format', p_format,
                       'status', v_status));
  return jsonb_build_object('ok', true);
end $$;

-- ===========================================================================
-- 8. Grants
-- ===========================================================================
revoke execute on function public.get_health_reporting(uuid) from public, anon;
revoke execute on function public.get_health_report_form(uuid, uuid) from public, anon;
revoke execute on function public.list_health_reports(uuid, uuid) from public, anon;
revoke execute on function public.get_health_report(uuid, uuid, integer) from public, anon;
revoke execute on function public.set_facility_org_unit(uuid, uuid, text, text) from public, anon;
revoke execute on function public.save_health_report_form(uuid, uuid, integer, jsonb, text) from public, anon;
revoke execute on function public.create_example_health_report_form(uuid, text) from public, anon;
revoke execute on function public.archive_health_report_form(uuid, uuid, integer, boolean, text) from public, anon;
revoke execute on function public.prepare_health_report(uuid, uuid, uuid, date, text) from public, anon;
revoke execute on function public.recount_health_report(uuid, uuid, integer, text) from public, anon;
revoke execute on function public.correct_health_report_value(uuid, uuid, integer, uuid, integer, text, text) from public, anon;
revoke execute on function public.approve_health_report(uuid, uuid, integer, text) from public, anon;
revoke execute on function public.revise_health_report(uuid, uuid, integer, text, text) from public, anon;
revoke execute on function public.record_health_report_export(uuid, uuid, integer, text) from public, anon;
grant execute on function public.get_health_reporting(uuid) to authenticated;
grant execute on function public.get_health_report_form(uuid, uuid) to authenticated;
grant execute on function public.list_health_reports(uuid, uuid) to authenticated;
grant execute on function public.get_health_report(uuid, uuid, integer) to authenticated;
grant execute on function public.set_facility_org_unit(uuid, uuid, text, text) to authenticated;
grant execute on function public.save_health_report_form(uuid, uuid, integer, jsonb, text) to authenticated;
grant execute on function public.create_example_health_report_form(uuid, text) to authenticated;
grant execute on function public.archive_health_report_form(uuid, uuid, integer, boolean, text) to authenticated;
grant execute on function public.prepare_health_report(uuid, uuid, uuid, date, text) to authenticated;
grant execute on function public.recount_health_report(uuid, uuid, integer, text) to authenticated;
grant execute on function public.correct_health_report_value(uuid, uuid, integer, uuid, integer, text, text) to authenticated;
grant execute on function public.approve_health_report(uuid, uuid, integer, text) to authenticated;
grant execute on function public.revise_health_report(uuid, uuid, integer, text, text) to authenticated;
grant execute on function public.record_health_report_export(uuid, uuid, integer, text) to authenticated;
