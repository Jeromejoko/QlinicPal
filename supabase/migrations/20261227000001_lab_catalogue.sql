-- QlinicPal: laboratory test catalogue, prices and reference ranges (features 06.01, 06.02, 06.09)
-- Spec: docs/feature-specs/06.01-06.02-06.09-lab-catalogue.md
--   * A test says what it measures (parameters): numbers with unit, decimals and reference ranges by sex and age,
--     choices (some abnormal) or free text. Results recorded later copy the unit and range they used.
--   * Its price is the price of a billing service of category 'laboratory' (04.02). No price of its own.
--   * Tests are never deleted, only archived. The catalogue holds no patient data.

create table public.lab_tests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 120),
  code text check (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  section text not null check (section in
    ('haematology', 'biochemistry', 'parasitology', 'microbiology', 'serology', 'urine_stool', 'hormones', 'other')),
  sample_type text not null check (sample_type in
    ('blood', 'serum', 'plasma', 'urine', 'stool', 'swab', 'sputum', 'csf', 'other')),
  turnaround_hours integer check (turnaround_hours between 1 and 720),
  service_id uuid,
  parameters jsonb not null check (jsonb_typeof(parameters) = 'array' and jsonb_array_length(parameters) between 1 and 30),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, service_id) references public.services (organization_id, id)
);
create unique index lab_tests_active_name on public.lab_tests (organization_id, lower(name)) where archived_at is null;
create unique index lab_tests_active_code on public.lab_tests (organization_id, code) where archived_at is null and code is not null;

alter table public.lab_tests enable row level security;
revoke all on public.lab_tests from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------
-- A number (any size within the limits) or null.
create function private.json_num(p_value jsonb, p_min numeric, p_max numeric, p_error text) returns numeric
language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then return null; end if;
  if jsonb_typeof(p_value) <> 'number' or (p_value #>> '{}')::numeric not between p_min and p_max then
    raise exception '%', p_error;
  end if;
  return (p_value #>> '{}')::numeric;
end $$;

-- One reference range of a number: sex, ages in days, normal and critical limits.
create function private.lab_range(p_range jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_sex text := coalesce(p_range ->> 'sex', 'any');
  v_from integer;
  v_to integer;
  v_low numeric;
  v_high numeric;
  v_clow numeric;
  v_chigh numeric;
begin
  if jsonb_typeof(p_range) <> 'object' then raise exception 'INVALID_RANGE'; end if;
  if v_sex not in ('any', 'male', 'female') then raise exception 'INVALID_RANGE'; end if;
  v_from := coalesce(private.json_int(p_range -> 'age_from_days', 0, 54750, 'INVALID_RANGE'), 0);
  v_to := private.json_int(p_range -> 'age_to_days', 1, 54750, 'INVALID_RANGE');
  if v_to is not null and v_to <= v_from then raise exception 'INVALID_RANGE'; end if;
  v_low := private.json_num(p_range -> 'low', -1e9, 1e9, 'INVALID_RANGE');
  v_high := private.json_num(p_range -> 'high', -1e9, 1e9, 'INVALID_RANGE');
  v_clow := private.json_num(p_range -> 'critical_low', -1e9, 1e9, 'INVALID_RANGE');
  v_chigh := private.json_num(p_range -> 'critical_high', -1e9, 1e9, 'INVALID_RANGE');
  if v_low is null and v_high is null then raise exception 'INVALID_RANGE'; end if;
  if v_low > v_high then raise exception 'INVALID_RANGE'; end if;
  if v_clow is not null and v_clow > coalesce(v_low, v_high) then raise exception 'INVALID_RANGE'; end if;
  if v_chigh is not null and v_chigh < coalesce(v_high, v_low) then raise exception 'INVALID_RANGE'; end if;
  return jsonb_build_object('sex', v_sex, 'age_from_days', v_from, 'age_to_days', v_to, 'low', v_low, 'high', v_high,
    'critical_low', v_clow, 'critical_high', v_chigh);
end $$;

-- One thing a test measures, cleaned.
create function private.lab_parameter(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_name text;
  v_kind text;
  v_unit text;
  v_decimals integer;
  v_ranges jsonb := '[]'::jsonb;
  v_choices jsonb := '[]'::jsonb;
  v_abnormal jsonb := '[]'::jsonb;
  v_x jsonb;
  v_text text;
begin
  if jsonb_typeof(p_item) <> 'object' then raise exception 'INVALID_PARAMETERS'; end if;
  v_key := p_item ->> 'key';
  if v_key is null or v_key !~ '^[a-z0-9_]{1,30}$' then raise exception 'INVALID_PARAMETERS'; end if;
  v_name := private.json_text(p_item -> 'name', 80, 'INVALID_PARAMETERS');
  if v_name is null then raise exception 'INVALID_PARAMETERS'; end if;
  v_kind := p_item ->> 'kind';
  if v_kind = 'number' then
    v_unit := private.json_text(p_item -> 'unit', 20, 'INVALID_PARAMETERS');
    v_decimals := coalesce(private.json_int(p_item -> 'decimals', 0, 3, 'INVALID_PARAMETERS'), 0);
    for v_x in select value from jsonb_array_elements(private.json_list(p_item -> 'ranges', 10, 'INVALID_PARAMETERS')) loop
      v_ranges := v_ranges || jsonb_build_array(private.lab_range(v_x));
    end loop;
  elsif v_kind = 'choice' then
    for v_x in select value from jsonb_array_elements(private.json_list(p_item -> 'choices', 10, 'INVALID_PARAMETERS')) loop
      v_text := private.json_text(v_x, 40, 'INVALID_PARAMETERS');
      if v_text is null or exists (select 1 from jsonb_array_elements_text(v_choices) c where lower(c) = lower(v_text)) then
        raise exception 'INVALID_PARAMETERS';
      end if;
      v_choices := v_choices || to_jsonb(v_text);
    end loop;
    if jsonb_array_length(v_choices) < 2 then raise exception 'INVALID_PARAMETERS'; end if;
    for v_x in select value from jsonb_array_elements(private.json_list(p_item -> 'abnormal', 10, 'INVALID_PARAMETERS')) loop
      v_text := private.json_text(v_x, 40, 'INVALID_PARAMETERS');
      if not v_choices ? v_text then raise exception 'INVALID_PARAMETERS'; end if;
      if not v_abnormal ? v_text then v_abnormal := v_abnormal || to_jsonb(v_text); end if;
    end loop;
  elsif v_kind = 'text' then
    null;
  else
    raise exception 'INVALID_PARAMETERS';
  end if;
  if v_kind <> 'number' and (p_item ? 'unit' and jsonb_typeof(p_item -> 'unit') <> 'null'
                             or jsonb_array_length(coalesce(nullif(p_item -> 'ranges', 'null'::jsonb), '[]'::jsonb)) > 0) then
    raise exception 'INVALID_PARAMETERS';
  end if;
  return jsonb_strip_nulls(jsonb_build_object('key', v_key, 'name', v_name, 'kind', v_kind, 'unit', v_unit,
      'decimals', v_decimals))
    || case when v_kind = 'number' then jsonb_build_object('ranges', v_ranges) else '{}'::jsonb end
    || case when v_kind = 'choice' then jsonb_build_object('choices', v_choices, 'abnormal', v_abnormal) else '{}'::jsonb end;
end $$;

create function private.lab_parameters(p_value jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_x jsonb;
  v_p jsonb;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) not between 1 and 30 then
    raise exception 'INVALID_PARAMETERS';
  end if;
  for v_x in select value from jsonb_array_elements(p_value) loop
    v_p := private.lab_parameter(v_x);
    if exists (select 1 from jsonb_array_elements(v_out) o where o ->> 'key' = v_p ->> 'key') then
      raise exception 'INVALID_PARAMETERS';
    end if;
    v_out := v_out || jsonb_build_array(v_p);
  end loop;
  return v_out;
end $$;

create function private.lab_test_json(p_test_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'name', t.name, 'code', t.code, 'section', t.section, 'sample_type', t.sample_type,
    'turnaround_hours', t.turnaround_hours, 'parameters', t.parameters, 'archived', t.archived_at is not null,
    'service_id', t.service_id, 'service_name', s.name, 'amount_minor', p.amount_minor, 'currency', p.currency,
    'updated_at', t.updated_at, 'updated_by_name', (select pr.full_name from public.profiles pr where pr.id = t.updated_by),
    'row_version', t.row_version)
  from public.lab_tests t
  left join public.services s on s.id = t.service_id
  left join lateral (select * from private.current_price(s.id)) p on true
  where t.id = p_test_id;
$$;

-- The cleaned definition of a test, checked against the clinic's other tests and services.
create function private.lab_definition(p_organization_id uuid, p_test_id uuid, p_definition jsonb, p_archived boolean,
  out o_name text, out o_code text, out o_section text, out o_sample text, out o_hours integer, out o_service uuid,
  out o_parameters jsonb)
language plpgsql stable set search_path = '' as $$
begin
  if p_definition is null or jsonb_typeof(p_definition) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  o_name := private.clean_label(p_definition ->> 'name');
  if char_length(o_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  o_code := private.clean_service_code(p_definition ->> 'code');
  if o_code is not null and o_code !~ '^[A-Z0-9][A-Z0-9-]{0,19}$' then raise exception 'INVALID_CODE'; end if;
  o_section := p_definition ->> 'section';
  if o_section is null or o_section not in
     ('haematology', 'biochemistry', 'parasitology', 'microbiology', 'serology', 'urine_stool', 'hormones', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  o_sample := p_definition ->> 'sample_type';
  if o_sample is null or o_sample not in ('blood', 'serum', 'plasma', 'urine', 'stool', 'swab', 'sputum', 'csf', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  o_hours := private.json_int(p_definition -> 'turnaround_hours', 1, 720, 'INVALID_REQUEST');
  o_parameters := private.lab_parameters(p_definition -> 'parameters');
  if p_definition ? 'service_id' and jsonb_typeof(p_definition -> 'service_id') <> 'null' then
    begin
      o_service := (p_definition ->> 'service_id')::uuid;
    exception when others then
      raise exception 'INVALID_SERVICE';
    end;
    if not exists (select 1 from public.services s where s.organization_id = p_organization_id and s.id = o_service
                   and s.category = 'laboratory' and s.archived_at is null) then
      raise exception 'INVALID_SERVICE';
    end if;
  end if;
  if not p_archived then
    if exists (select 1 from public.lab_tests t where t.organization_id = p_organization_id and t.archived_at is null
               and lower(t.name) = lower(o_name) and t.id is distinct from p_test_id) then
      raise exception 'NAME_TAKEN';
    end if;
    if o_code is not null and exists (select 1 from public.lab_tests t where t.organization_id = p_organization_id
               and t.archived_at is null and t.code = o_code and t.id is distinct from p_test_id) then
      raise exception 'LAB_CODE_TAKEN';
    end if;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------
-- 06.01: add a test to the catalogue.
create function public.create_lab_test(p_organization_id uuid, p_definition jsonb, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'definition', p_definition);
  v_existing jsonb;
  v_d record;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_lab_test', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.catalog.manage');
  select * into v_d from private.lab_definition(p_organization_id, null, p_definition, false);
  insert into public.lab_tests (organization_id, name, code, section, sample_type, turnaround_hours, service_id, parameters,
      created_by, updated_by)
    values (p_organization_id, v_d.o_name, v_d.o_code, v_d.o_section, v_d.o_sample, v_d.o_hours, v_d.o_service,
      v_d.o_parameters, v_user, v_user)
    returning id into v_id;
  perform private.write_audit(p_organization_id, null, 'lab.test_create', 'lab_test', v_id,
    jsonb_build_object('name', v_d.o_name, 'section', v_d.o_section, 'parameters', jsonb_array_length(v_d.o_parameters),
      'service_id', v_d.o_service));
  v_response := private.lab_test_json(v_id);
  perform private.idempotency_store('create_lab_test', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.01 / 06.02 / 06.09: change a test (definition, results, ranges, billing service), archive or restore it.
create function public.update_lab_test(
  p_organization_id uuid, p_test_id uuid, p_row_version integer, p_definition jsonb, p_archived boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'test', p_test_id, 'version', p_row_version,
                       'definition', p_definition, 'archived', p_archived);
  v_existing jsonb;
  v_t public.lab_tests;
  v_d record;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_lab_test', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.catalog.manage');
  if p_archived is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_t from public.lab_tests t where t.organization_id = p_organization_id and t.id = p_test_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_t.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  select * into v_d from private.lab_definition(p_organization_id, p_test_id, p_definition, p_archived);

  v_changes := private.diff(v_changes, 'name', v_t.name, v_d.o_name);
  v_changes := private.diff(v_changes, 'code', v_t.code, v_d.o_code);
  v_changes := private.diff(v_changes, 'section', v_t.section, v_d.o_section);
  v_changes := private.diff(v_changes, 'sample_type', v_t.sample_type, v_d.o_sample);
  v_changes := private.diff(v_changes, 'turnaround_hours', v_t.turnaround_hours, v_d.o_hours);
  v_changes := private.diff(v_changes, 'service_id', v_t.service_id, v_d.o_service);
  v_changes := private.diff(v_changes, 'archived', v_t.archived_at is not null, p_archived);
  -- The definition of the results is long; the audit says which results changed, by key.
  if v_t.parameters is distinct from v_d.o_parameters then
    v_changes := v_changes || jsonb_build_object('parameters', (
      select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from (
        select coalesce(n.value ->> 'key', o.value ->> 'key') as k
        from jsonb_array_elements(v_d.o_parameters) n
        full join jsonb_array_elements(v_t.parameters) o on o.value ->> 'key' = n.value ->> 'key'
        where n.value is distinct from o.value) x));
  end if;
  if v_changes <> '{}'::jsonb then
    update public.lab_tests t set name = v_d.o_name, code = v_d.o_code, section = v_d.o_section, sample_type = v_d.o_sample,
        turnaround_hours = v_d.o_hours, service_id = v_d.o_service, parameters = v_d.o_parameters,
        archived_at = case when p_archived then coalesce(t.archived_at, now()) end,
        updated_at = now(), updated_by = v_user, row_version = t.row_version + 1
      where t.id = p_test_id;
    perform private.write_audit(p_organization_id, null, 'lab.test_update', 'lab_test', p_test_id,
      jsonb_build_object('name', v_d.o_name, 'changes', v_changes));
  end if;
  v_response := private.lab_test_json(p_test_id);
  perform private.idempotency_store('update_lab_test', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.01: the catalogue with prices, for every member of the clinic.
create function public.list_lab_tests(p_organization_id uuid, p_include_archived boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(private.lab_test_json(t.id) order by t.archived_at nulls first, t.section, lower(t.name))
                   from public.lab_tests t
                   where t.organization_id = p_organization_id and (p_include_archived or t.archived_at is null)),
                  '[]'::jsonb);
end $$;

revoke execute on function public.create_lab_test, public.update_lab_test, public.list_lab_tests from public, anon;
grant execute on function public.create_lab_test, public.update_lab_test, public.list_lab_tests to authenticated;
revoke execute on function private.json_num, private.lab_range, private.lab_parameter, private.lab_parameters,
  private.lab_test_json, private.lab_definition from public;
