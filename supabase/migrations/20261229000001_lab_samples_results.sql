-- QlinicPal: samples, sample status, result entry, abnormal and critical flags (features 06.06, 06.07, 06.08, 06.10)
-- Spec: docs/feature-specs/06.06-06.10-lab-samples-results.md
--   * Taking samples records one sample per sample type, numbered per site and year (CODE-S-YYYY-000001).
--   * A rejected sample sends its tests back to "requested".
--   * Each saved result is a new, unchangeable version that copies names, units and the normal range used, with flags.
--   * Audit never names tests or values (a result is medical content).

alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket', 'lab_order', 'specimen'));

create table public.lab_specimens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  order_id uuid not null,
  patient_id uuid not null,
  specimen_number text not null,
  sample_type text not null,
  -- The tests this sample was taken for (kept after a rejection, when the tests leave it).
  item_ids uuid[] not null check (cardinality(item_ids) >= 1),
  collected_at timestamptz not null default now(),
  collected_by uuid not null references public.profiles (id),
  rejected_at timestamptz,
  rejected_by uuid references public.profiles (id),
  reject_reason text check (char_length(reject_reason) between 1 and 200),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, specimen_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, order_id) references public.lab_orders (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  check ((rejected_at is null) = (reject_reason is null))
);
create index lab_specimens_order on public.lab_specimens (order_id);

alter table public.lab_order_items
  add column specimen_id uuid,
  add column result_version integer not null default 0,
  add column result_flag text check (result_flag in ('normal', 'abnormal', 'critical')),
  add foreign key (organization_id, specimen_id) references public.lab_specimens (organization_id, id),
  add check ((status in ('collected', 'resulted', 'validated')) = (specimen_id is not null)),
  add check ((status in ('resulted', 'validated')) = (result_version > 0));

-- Every saved version of a test's result. Never changed.
create table public.lab_results (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  item_id uuid not null,
  version integer not null check (version >= 1),
  -- [{key, name, kind, unit, value, range {low, high, critical_low, critical_high} | null, flag}]
  "values" jsonb not null check (jsonb_typeof("values") = 'array'),
  flag text check (flag in ('normal', 'abnormal', 'critical')),
  comment text check (char_length(comment) between 1 and 500),
  entered_at timestamptz not null default now(),
  entered_by uuid not null references public.profiles (id),
  unique (item_id, version),
  foreign key (organization_id, item_id) references public.lab_order_items (organization_id, id)
);
create trigger lab_results_no_change before update or delete on public.lab_results
  for each row execute function private.forbid_change();

alter table public.lab_specimens enable row level security;
alter table public.lab_results enable row level security;
revoke all on public.lab_specimens, public.lab_results from anon, authenticated;

-- A merged patient's orders and samples follow them (replaces group 12's version).
create or replace function private.move_merged_lab_orders() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.lab_orders o set patient_id = new.merged_into_patient_id, row_version = o.row_version + 1
    where o.organization_id = new.organization_id and o.patient_id = new.id;
  update public.lab_specimens s set patient_id = new.merged_into_patient_id, row_version = s.row_version + 1
    where s.organization_id = new.organization_id and s.patient_id = new.id;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Flags (06.10)
-- ---------------------------------------------------------------------------
-- The normal range that applies: the first whose sex is "any" or the patient's, and whose ages hold the patient's
-- age in days. Without an age, only ranges without age limits.
create function private.lab_pick_range(p_ranges jsonb, p_sex text, p_age_days integer) returns jsonb
language sql immutable set search_path = '' as $$
  select r.value from jsonb_array_elements(coalesce(p_ranges, '[]'::jsonb)) with ordinality r(value, n)
  where (r.value ->> 'sex' = 'any' or r.value ->> 'sex' = p_sex)
    and (case when p_age_days is null
              then coalesce((r.value ->> 'age_from_days')::integer, 0) = 0 and coalesce(r.value -> 'age_to_days', 'null'::jsonb) = 'null'::jsonb
              else p_age_days >= coalesce((r.value ->> 'age_from_days')::integer, 0)
                   and (coalesce(r.value -> 'age_to_days', 'null'::jsonb) = 'null'::jsonb or p_age_days < (r.value ->> 'age_to_days')::integer) end)
  order by r.n limit 1;
$$;

create function private.lab_number_flag(p_value numeric, p_range jsonb) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_range is null then null
    when p_value < (p_range ->> 'critical_low')::numeric then 'critical_low'
    when p_value > (p_range ->> 'critical_high')::numeric then 'critical_high'
    when p_value < (p_range ->> 'low')::numeric then 'low'
    when p_value > (p_range ->> 'high')::numeric then 'high'
    else 'normal' end;
$$;

-- Check the values typed for one test against its current definition, round numbers, copy names, units and the range
-- used, and flag them. Returns {values, flag}.
create function private.lab_result_values(p_parameters jsonb, p_values jsonb, p_sex text, p_age_days integer) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_param jsonb;
  v_key text;
  v_raw jsonb;
  v_num numeric;
  v_text text;
  v_range jsonb;
  v_flag text;
  v_out jsonb := '[]'::jsonb;
  v_worst integer := -1;
begin
  if p_values is null or jsonb_typeof(p_values) <> 'object' then raise exception 'INVALID_RESULT'; end if;
  if exists (select 1 from jsonb_object_keys(p_values) k
             where not exists (select 1 from jsonb_array_elements(p_parameters) p where p.value ->> 'key' = k)) then
    raise exception 'INVALID_RESULT';
  end if;
  for v_param in select value from jsonb_array_elements(p_parameters) loop
    v_key := v_param ->> 'key';
    v_raw := p_values -> v_key;
    v_range := null;
    v_flag := null;
    if v_param ->> 'kind' = 'number' then
      v_num := private.json_num(v_raw, -1e9, 1e9, 'INVALID_RESULT');
      if v_num is null then raise exception 'INVALID_RESULT'; end if;
      v_num := round(v_num, coalesce((v_param ->> 'decimals')::integer, 0));
      v_range := private.lab_pick_range(v_param -> 'ranges', p_sex, p_age_days);
      v_flag := private.lab_number_flag(v_num, v_range);
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'name', v_param ->> 'name', 'kind', 'number',
        'unit', v_param ->> 'unit', 'value', v_num,
        'range', case when v_range is null then null else jsonb_build_object('low', v_range -> 'low', 'high', v_range -> 'high',
                   'critical_low', v_range -> 'critical_low', 'critical_high', v_range -> 'critical_high') end,
        'flag', v_flag));
    elsif v_param ->> 'kind' = 'choice' then
      v_text := private.json_text(v_raw, 40, 'INVALID_RESULT');
      if v_text is null or not (v_param -> 'choices') ? v_text then raise exception 'INVALID_RESULT'; end if;
      v_flag := case when (v_param -> 'abnormal') ? v_text then 'abnormal' else 'normal' end;
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'name', v_param ->> 'name', 'kind', 'choice',
        'unit', null, 'value', v_text, 'range', null, 'flag', v_flag));
    else
      v_text := private.json_text(v_raw, 300, 'INVALID_RESULT');
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'name', v_param ->> 'name', 'kind', 'text',
        'unit', null, 'value', v_text, 'range', null, 'flag', null));
    end if;
    v_worst := greatest(v_worst, case
      when v_flag in ('critical_low', 'critical_high') then 2
      when v_flag in ('low', 'high', 'abnormal') then 1
      when v_flag = 'normal' then 0
      else -1 end);
  end loop;
  return jsonb_build_object('values', v_out,
    'flag', case v_worst when 2 then 'critical' when 1 then 'abnormal' when 0 then 'normal' end);
end $$;

-- ---------------------------------------------------------------------------
-- JSON (replaces group 12's lab_order_json: adds sample and flag per test)
-- ---------------------------------------------------------------------------
create or replace function private.lab_order_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'visit_id', o.visit_id, 'source', o.source,
    'urgent', o.urgent, 'clinical_info', o.clinical_info, 'created_at', o.created_at, 'row_version', o.row_version,
    'prescriber', coalesce(o.external_prescriber, (select pr.full_name from public.profiles pr where pr.id = o.requested_by)),
    'requested_by_me', o.requested_by = auth.uid(),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'test_id', it.test_id, 'test_name', it.test_name,
                 'note', it.note, 'status', it.status, 'price_minor', it.price_minor, 'cancel_reason', it.cancel_reason,
                 'billing', case
                   when it.price_minor is null then 'no_price'
                   when it.invoice_item_id is null then 'removed'
                   when i.status = 'draft' then 'draft'
                   when i.status = 'paid' then 'paid'
                   else 'to_pay' end,
                 'specimen_id', it.specimen_id, 'specimen_number', s.specimen_number, 'result_flag', it.result_flag,
                 'result_version', it.result_version, 'row_version', it.row_version) order by it.created_at, it.id)
               from public.lab_order_items it
               left join public.invoices i on i.id = it.invoice_id
               left join public.lab_specimens s on s.id = it.specimen_id
               where it.order_id = o.id), '[]'::jsonb))
  from public.lab_orders o where o.id = p_order_id;
$$;

-- The lab's page for one order: the order, the patient (basic), its samples, and for each test still open or done its
-- current definition and latest result.
create function private.lab_order_detail(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) || jsonb_build_object(
    'timezone', f.timezone, 'facility_name', f.name,
    'specimens', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'specimen_number', s.specimen_number,
        'sample_type', s.sample_type, 'item_ids', to_jsonb(s.item_ids), 'collected_at', s.collected_at,
        'collected_by_name', (select pr.full_name from public.profiles pr where pr.id = s.collected_by),
        'rejected_at', s.rejected_at, 'reject_reason', s.reject_reason, 'row_version', s.row_version)
        order by s.collected_at, s.specimen_number)
      from public.lab_specimens s where s.order_id = o.id), '[]'::jsonb),
    'results', coalesce((select jsonb_agg(jsonb_build_object('item_id', it.id, 'sample_type', t.sample_type,
        'parameters', t.parameters, 'version', r.version, 'values', r."values", 'flag', r.flag, 'comment', r.comment,
        'entered_at', r.entered_at, 'entered_by_name', (select pr.full_name from public.profiles pr where pr.id = r.entered_by))
        order by it.created_at, it.id)
      from public.lab_order_items it
      join public.lab_tests t on t.id = it.test_id
      left join public.lab_results r on r.item_id = it.id and r.version = it.result_version
      where it.order_id = o.id and it.status <> 'cancelled'), '[]'::jsonb))
  from public.lab_orders o join public.facilities f on f.id = o.facility_id
  where o.id = p_order_id;
$$;

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------
-- 06.05/06.06: open one order (audited).
create function public.get_lab_order(p_organization_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.lab_orders;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  perform private.lab_order_audit(v_order, 'patient.lab_open', '{}'::jsonb);
  return private.lab_order_detail(v_order.id);
end $$;

-- 06.06: samples taken for some requested tests of one order: one sample per sample type.
create function public.collect_lab_samples(
  p_organization_id uuid, p_order_id uuid, p_item_ids uuid[], p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'items', p_item_ids);
  v_existing jsonb;
  v_order public.lab_orders;
  v_year text;
  v_code text;
  v_type text;
  v_ids uuid[];
  v_specimen public.lab_specimens;
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('collect_lab_samples', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.specimen.manage');
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if p_item_ids is null or cardinality(p_item_ids) not between 1 and 20
     or cardinality(p_item_ids) <> (select count(distinct x) from unnest(p_item_ids) x) then
    raise exception 'INVALID_TESTS';
  end if;
  if (select count(*) from public.lab_order_items it where it.order_id = v_order.id and it.id = any (p_item_ids))
     <> cardinality(p_item_ids) then
    raise exception 'INVALID_TESTS';
  end if;
  perform 1 from public.lab_order_items it where it.id = any (p_item_ids) for update;
  if exists (select 1 from public.lab_order_items it where it.id = any (p_item_ids) and it.status <> 'requested') then
    raise exception 'INVALID_TRANSITION';
  end if;

  select f.code, to_char(now() at time zone f.timezone, 'YYYY') into v_code, v_year
    from public.facilities f where f.id = v_order.facility_id;
  for v_type, v_ids in
    select t.sample_type, array_agg(it.id order by it.created_at, it.id)
    from public.lab_order_items it join public.lab_tests t on t.id = it.test_id
    where it.id = any (p_item_ids)
    group by t.sample_type order by min(it.created_at), t.sample_type
  loop
    insert into public.lab_specimens (organization_id, facility_id, order_id, patient_id, specimen_number, sample_type,
        item_ids, collected_at, collected_by)
      values (p_organization_id, v_order.facility_id, v_order.id, v_order.patient_id,
        v_code || '-S-' || v_year || '-' || lpad(private.next_number(p_organization_id, v_order.facility_id, 'specimen', v_year)::text, 6, '0'),
        v_type, v_ids, clock_timestamp(), v_user)
      returning * into v_specimen;
    update public.lab_order_items it set status = 'collected', specimen_id = v_specimen.id, row_version = it.row_version + 1
      where it.id = any (v_ids);
    v_count := v_count + 1;
  end loop;
  update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_collect',
    jsonb_build_object('samples', v_count, 'tests', cardinality(p_item_ids)));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('collect_lab_samples', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.07: a sample that cannot be used. Its tests go back to "requested". Not once a result is entered.
create function public.reject_lab_sample(
  p_organization_id uuid, p_specimen_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'specimen', p_specimen_id, 'version', p_row_version,
                       'reason', p_reason);
  v_existing jsonb;
  v_specimen public.lab_specimens;
  v_order public.lab_orders;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('reject_lab_sample', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.specimen.manage');
  select * into v_specimen from public.lab_specimens s
    where s.organization_id = p_organization_id and s.id = p_specimen_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_specimen.facility_id);
  select * into v_order from public.lab_orders o where o.id = v_specimen.order_id for update;
  if v_specimen.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_specimen.rejected_at is not null
     or exists (select 1 from public.lab_order_items it where it.specimen_id = v_specimen.id and it.status <> 'collected') then
    raise exception 'INVALID_TRANSITION';
  end if;
  if v_reason is null or char_length(v_reason) > 200 then raise exception 'REASON_REQUIRED'; end if;
  update public.lab_order_items it set status = 'requested', specimen_id = null, row_version = it.row_version + 1
    where it.specimen_id = v_specimen.id;
  update public.lab_specimens s set rejected_at = now(), rejected_by = v_user, reject_reason = v_reason,
      row_version = s.row_version + 1
    where s.id = v_specimen.id;
  update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_reject', jsonb_build_object('samples', 1));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('reject_lab_sample', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.08/06.10: enter (or correct, until validated) the result of one test. Each save is a new version, flagged.
create function public.enter_lab_result(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_values jsonb, p_comment text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version,
                       'values', p_values, 'comment', p_comment);
  v_existing jsonb;
  v_item public.lab_order_items;
  v_order public.lab_orders;
  v_patient public.patients;
  v_collected timestamptz;
  v_timezone text;
  v_age integer;
  v_checked jsonb;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('enter_lab_result', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.result.enter');
  select * into v_item from public.lab_order_items it where it.organization_id = p_organization_id and it.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_order from public.lab_orders o where o.id = v_item.order_id;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_item.status not in ('collected', 'resulted') then raise exception 'INVALID_TRANSITION'; end if;
  if char_length(v_comment) > 500 then raise exception 'INVALID_RESULT'; end if;

  select * into v_patient from public.patients p where p.id = v_order.patient_id;
  select s.collected_at, f.timezone into v_collected, v_timezone
    from public.lab_specimens s join public.facilities f on f.id = s.facility_id where s.id = v_item.specimen_id;
  if v_patient.date_of_birth is not null then
    v_age := greatest((v_collected at time zone v_timezone)::date - v_patient.date_of_birth, 0);
  end if;
  v_checked := private.lab_result_values((select t.parameters from public.lab_tests t where t.id = v_item.test_id),
    p_values, v_patient.sex, v_age);

  insert into public.lab_results (organization_id, item_id, version, "values", flag, comment, entered_by)
    values (p_organization_id, v_item.id, v_item.result_version + 1, v_checked -> 'values', v_checked ->> 'flag', v_comment, v_user);
  update public.lab_order_items it set status = 'resulted', result_version = it.result_version + 1,
      result_flag = v_checked ->> 'flag', row_version = it.row_version + 1
    where it.id = v_item.id;
  perform private.lab_order_audit(v_order, 'patient.lab_result', jsonb_build_object('tests', 1, 'version', v_item.result_version + 1));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('enter_lab_result', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.05 (replaces group 12's version): orders stay on the worklist until every test is validated or cancelled.
create or replace function public.list_lab_worklist(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_orders jsonb;
  v_waiting jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select o.urgent, o.created_at, private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) as j
    from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id
                  and it.status in ('requested', 'collected', 'resulted'))
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('visit_id', v.id, 'ticket_number', v.ticket_number, 'checked_in_at', v.checked_in_at,
           'priority', v.priority) || private.lab_patient_json(v.patient_id) order by v.checked_in_at), '[]'::jsonb) into v_waiting
  from public.visits v
  where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.visit_type = 'lab_only'
    and v.status in ('checked_in', 'in_care')
    and not exists (select 1 from public.lab_orders o where o.visit_id = v.id);
  perform private.write_audit(p_organization_id, p_facility_id, 'lab.worklist_open', 'facility', p_facility_id,
    jsonb_build_object('orders', jsonb_array_length(v_orders), 'waiting', jsonb_array_length(v_waiting)));
  return jsonb_build_object('orders', v_orders, 'waiting', v_waiting);
end $$;

revoke execute on function public.get_lab_order, public.collect_lab_samples, public.reject_lab_sample, public.enter_lab_result
  from public, anon;
grant execute on function public.get_lab_order, public.collect_lab_samples, public.reject_lab_sample, public.enter_lab_result
  to authenticated;
revoke execute on function private.lab_pick_range, private.lab_number_flag, private.lab_result_values, private.lab_order_detail
  from public;
