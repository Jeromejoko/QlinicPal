-- QlinicPal: result validation, lab report, results in the patient record, lab revenue (06.11, 06.12, 06.13, 06.14)
-- Spec: docs/feature-specs/06.11-06.14-lab-validation-report-revenue.md
--   * Validation marks the current result version; D9 (clinic setting) can require a second person.
--   * A validated result is corrected by a new version, with a reason; it must be validated again. Readers keep seeing
--     the last validated version meanwhile.
--   * Doctors and nurses read validated versions only. Audits carry counts, never test names or values.

alter table public.organizations
  add column lab_second_validation boolean not null default false;

alter table public.lab_order_items
  add column validated_version integer not null default 0 check (validated_version >= 0),
  add column validated_at timestamptz,
  add column validated_by uuid references public.profiles (id),
  add check ((validated_version > 0) = (validated_at is not null)),
  add check (validated_version <= result_version),
  add check (status <> 'validated' or validated_version = result_version);

-- Why a validated result was entered again (null for versions before any validation).
alter table public.lab_results add column correction_reason text check (char_length(correction_reason) between 3 and 300);

-- ---------------------------------------------------------------------------
-- JSON
-- ---------------------------------------------------------------------------
-- The validated version of one test, as doctors, nurses and the report see it.
create function private.lab_validated_json(p_item_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('item_id', it.id, 'test_name', it.test_name, 'specimen_number', s.specimen_number,
    'collected_at', s.collected_at, 'version', r.version, 'values', r."values", 'flag', r.flag, 'comment', r.comment,
    'validated_at', it.validated_at, 'validated_by_name', (select pr.full_name from public.profiles pr where pr.id = it.validated_by),
    'correcting', it.status = 'resulted')
  from public.lab_order_items it
  join public.lab_results r on r.item_id = it.id and r.version = it.validated_version
  left join public.lab_specimens s on s.id = it.specimen_id
  where it.id = p_item_id and it.validated_version > 0 and it.status <> 'cancelled';
$$;

-- Replaces group 13's version: a cancelled (void) bill counts as removed; adds validation per test.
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
                   when it.invoice_item_id is null or i.status = 'void' then 'removed'
                   when i.status = 'draft' then 'draft'
                   when i.status = 'paid' then 'paid'
                   else 'to_pay' end,
                 'specimen_id', it.specimen_id, 'specimen_number', s.specimen_number, 'result_flag', it.result_flag,
                 'result_version', it.result_version, 'validated_version', it.validated_version,
                 'row_version', it.row_version) order by it.created_at, it.id)
               from public.lab_order_items it
               left join public.invoices i on i.id = it.invoice_id
               left join public.lab_specimens s on s.id = it.specimen_id
               where it.order_id = o.id), '[]'::jsonb))
  from public.lab_orders o where o.id = p_order_id;
$$;

-- Replaces group 13's version: adds, per result, who entered it (D9), its correction reason, and the validation.
create or replace function private.lab_order_detail(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) || jsonb_build_object(
    'timezone', f.timezone, 'facility_name', f.name,
    'second_validation', (select g.lab_second_validation from public.organizations g where g.id = o.organization_id),
    'specimens', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'specimen_number', s.specimen_number,
        'sample_type', s.sample_type, 'item_ids', to_jsonb(s.item_ids), 'collected_at', s.collected_at,
        'collected_by_name', (select pr.full_name from public.profiles pr where pr.id = s.collected_by),
        'rejected_at', s.rejected_at, 'reject_reason', s.reject_reason, 'row_version', s.row_version)
        order by s.collected_at, s.specimen_number)
      from public.lab_specimens s where s.order_id = o.id), '[]'::jsonb),
    'results', coalesce((select jsonb_agg(jsonb_build_object('item_id', it.id, 'sample_type', t.sample_type,
        'parameters', t.parameters, 'version', r.version, 'values', r."values", 'flag', r.flag, 'comment', r.comment,
        'entered_at', r.entered_at, 'entered_by_name', (select pr.full_name from public.profiles pr where pr.id = r.entered_by),
        'entered_by_me', r.entered_by = auth.uid(), 'correction_reason', r.correction_reason,
        'validated_version', it.validated_version, 'validated_at', it.validated_at,
        'validated_by_name', (select pr.full_name from public.profiles pr where pr.id = it.validated_by))
        order by it.created_at, it.id)
      from public.lab_order_items it
      join public.lab_tests t on t.id = it.test_id
      left join public.lab_results r on r.item_id = it.id and r.version = it.result_version
      where it.order_id = o.id and it.status <> 'cancelled'), '[]'::jsonb))
  from public.lab_orders o join public.facilities f on f.id = o.facility_id
  where o.id = p_order_id;
$$;

-- The doctor's and nurse's view of an order: the order (statuses, flags) and the validated results.
create function private.lab_order_reader_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select private.lab_order_json(o.id) || jsonb_build_object('results', coalesce((
    select jsonb_agg(private.lab_validated_json(it.id) order by it.created_at, it.id)
    from public.lab_order_items it where it.order_id = o.id and it.validated_version > 0 and it.status <> 'cancelled'), '[]'::jsonb))
  from public.lab_orders o where o.id = p_order_id;
$$;

-- Who may read validated results: the lab, or a nurse or doctor (the lab's clinical.read is limited: no clinical.write).
create function private.can_read_lab_results(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'lab.worklist.read')
      or (app.has_permission(p_organization_id, 'lab.result.read') and app.has_permission(p_organization_id, 'clinical.read')
          and app.has_permission(p_organization_id, 'clinical.write'));
$$;

-- ---------------------------------------------------------------------------
-- D9 setting
-- ---------------------------------------------------------------------------
create function public.update_lab_settings(
  p_organization_id uuid, p_row_version integer, p_second_validation boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'second', p_second_validation);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_lab_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_second_validation is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.lab_second_validation <> p_second_validation then
    update public.organizations o set lab_second_validation = p_second_validation, row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.lab_settings', 'organization', p_organization_id,
      jsonb_build_object('second_validation', p_second_validation));
  end if;
  v_response := jsonb_build_object('lab_second_validation', v_org.lab_second_validation, 'row_version', v_org.row_version);
  perform private.idempotency_store('update_lab_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 06.11: validate; correct a validated result (replaces group 13's enter_lab_result, adding the reason)
-- ---------------------------------------------------------------------------
create function public.validate_lab_result(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version);
  v_existing jsonb;
  v_item public.lab_order_items;
  v_order public.lab_orders;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('validate_lab_result', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.result.validate');
  select * into v_item from public.lab_order_items it where it.organization_id = p_organization_id and it.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_order from public.lab_orders o where o.id = v_item.order_id;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_item.status <> 'resulted' then raise exception 'INVALID_TRANSITION'; end if;
  if (select g.lab_second_validation from public.organizations g where g.id = p_organization_id)
     and (select r.entered_by from public.lab_results r where r.item_id = v_item.id and r.version = v_item.result_version) = v_user then
    raise exception 'SAME_VALIDATOR';
  end if;
  update public.lab_order_items it set status = 'validated', validated_version = it.result_version, validated_at = now(),
      validated_by = v_user, row_version = it.row_version + 1
    where it.id = v_item.id;
  perform private.lab_order_audit(v_order, 'patient.lab_validate', jsonb_build_object('tests', 1, 'version', v_item.result_version));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('validate_lab_result', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

drop function public.enter_lab_result(uuid, uuid, integer, jsonb, text, text);
create function public.enter_lab_result(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_values jsonb, p_comment text, p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version,
                       'values', p_values, 'comment', p_comment, 'reason', p_reason);
  v_existing jsonb;
  v_item public.lab_order_items;
  v_order public.lab_orders;
  v_patient public.patients;
  v_collected timestamptz;
  v_timezone text;
  v_age integer;
  v_checked jsonb;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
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
  if v_item.status not in ('collected', 'resulted', 'validated') then raise exception 'INVALID_TRANSITION'; end if;
  if char_length(v_comment) > 500 then raise exception 'INVALID_RESULT'; end if;
  -- A result that was validated once is only changed with a reason.
  if v_item.validated_version > 0 and (v_reason is null or char_length(v_reason) not between 3 and 300) then
    raise exception 'REASON_REQUIRED';
  end if;
  if v_item.validated_version = 0 then v_reason := null; end if;

  select * into v_patient from public.patients p where p.id = v_order.patient_id;
  select s.collected_at, f.timezone into v_collected, v_timezone
    from public.lab_specimens s join public.facilities f on f.id = s.facility_id where s.id = v_item.specimen_id;
  if v_patient.date_of_birth is not null then
    v_age := greatest((v_collected at time zone v_timezone)::date - v_patient.date_of_birth, 0);
  end if;
  v_checked := private.lab_result_values((select t.parameters from public.lab_tests t where t.id = v_item.test_id),
    p_values, v_patient.sex, v_age);

  insert into public.lab_results (organization_id, item_id, version, "values", flag, comment, entered_by, correction_reason)
    values (p_organization_id, v_item.id, v_item.result_version + 1, v_checked -> 'values', v_checked ->> 'flag', v_comment, v_user,
      v_reason);
  update public.lab_order_items it set status = 'resulted', result_version = it.result_version + 1,
      result_flag = v_checked ->> 'flag', row_version = it.row_version + 1
    where it.id = v_item.id;
  perform private.lab_order_audit(v_order, 'patient.lab_result', jsonb_build_object('tests', 1, 'version', v_item.result_version + 1,
    'correction', v_reason is not null));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('enter_lab_result', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 06.12 / 06.13: report, results on the consultation page and in the record
-- ---------------------------------------------------------------------------
-- Replaces group 12's version: validated results come with the orders.
create or replace function public.list_visit_lab_orders(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
begin
  perform private.require_user();
  if not ((app.has_permission(p_organization_id, 'clinical.read') and app.has_permission(p_organization_id, 'clinical.write'))
          or app.has_permission(p_organization_id, 'lab.worklist.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(
             case when private.can_read_lab_results(p_organization_id) then private.lab_order_reader_json(o.id)
                  else private.lab_order_json(o.id) end order by o.created_at)
           from public.lab_orders o where o.visit_id = p_visit_id), '[]'::jsonb);
end $$;

-- The printable report of one order: validated tests with values; the others as pending.
create function public.get_lab_report(p_organization_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_report jsonb;
begin
  perform private.require_user();
  if not private.can_read_lab_results(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_order.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select private.lab_order_reader_json(o.id) || private.lab_patient_json(o.patient_id) || jsonb_build_object(
      'clinic', jsonb_build_object('name', g.name),
      'site', jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone),
      'pending', coalesce((select jsonb_agg(it.test_name order by it.created_at, it.id) from public.lab_order_items it
                           where it.order_id = o.id and it.validated_version = 0 and it.status <> 'cancelled'), '[]'::jsonb))
    into v_report
    from public.lab_orders o join public.facilities f on f.id = o.facility_id join public.organizations g on g.id = o.organization_id
    where o.id = v_order.id;
  perform private.lab_order_audit(v_order, 'patient.lab_report',
    jsonb_build_object('tests', jsonb_array_length(v_report -> 'results')));
  return v_report;
end $$;

-- Every validated result of a patient, newest order first (the sites the reader may access).
create function public.list_patient_lab_results(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_orders jsonb;
begin
  perform private.require_user();
  -- Nurses and doctors only: the lab does not browse a patient's history.
  if not (app.has_permission(p_organization_id, 'lab.result.read') and app.has_permission(p_organization_id, 'clinical.read')
          and app.has_permission(p_organization_id, 'clinical.write')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  select coalesce(jsonb_agg(private.lab_order_reader_json(o.id) || jsonb_build_object('timezone', f.timezone, 'facility_name', f.name)
           order by o.created_at desc), '[]'::jsonb) into v_orders
    from public.lab_orders o join public.facilities f on f.id = o.facility_id
    where o.organization_id = p_organization_id and o.patient_id = v_patient.id
      and app.can_access_facility(p_organization_id, o.facility_id)
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.validated_version > 0 and it.status <> 'cancelled');
  perform private.write_audit(p_organization_id, null, 'patient.lab_results_open', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'lab', 'orders', jsonb_array_length(v_orders)));
  return v_orders;
end $$;

-- ---------------------------------------------------------------------------
-- 06.14: revenue and turnaround per test, for a period and a site (or all sites). No patient data.
-- ---------------------------------------------------------------------------
create function public.lab_revenue(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rows jsonb;
  v_currency text;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'finance.reports.read');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null
     and not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  select g.default_currency into v_currency from public.organizations g where g.id = p_organization_id;
  with lines as (
    select it.test_id, it.test_name, it.price_minor, it.validated_at, o.created_at,
      case when it.price_minor is null then 'no_price'
           when it.invoice_item_id is null or i.status = 'void' then 'removed'
           when i.status = 'paid' then 'paid'
           when i.status in ('issued', 'partially_paid') then 'to_pay'
           else 'draft' end as billing
    from public.lab_order_items it
    join public.lab_orders o on o.id = it.order_id
    join public.facilities f on f.id = o.facility_id
    left join public.invoices i on i.id = it.invoice_id
    where o.organization_id = p_organization_id and (p_facility_id is null or o.facility_id = p_facility_id)
      and it.status <> 'cancelled'
      and (o.created_at at time zone f.timezone)::date between p_from and p_to
  )
  select coalesce(jsonb_agg(x order by x ->> 'test_name'), '[]'::jsonb) into v_rows from (
    select jsonb_build_object('test_id', l.test_id,
      'test_name', (select t.name from public.lab_tests t where t.id = l.test_id),
      'done', count(*),
      'billed_minor', coalesce(sum(l.price_minor) filter (where l.billing in ('paid', 'to_pay', 'draft')), 0),
      'paid_minor', coalesce(sum(l.price_minor) filter (where l.billing = 'paid'), 0),
      'to_pay_minor', coalesce(sum(l.price_minor) filter (where l.billing in ('to_pay', 'draft')), 0),
      'no_price', count(*) filter (where l.billing = 'no_price'),
      'not_billed', count(*) filter (where l.billing = 'removed'),
      'validated', count(l.validated_at),
      'avg_turnaround_hours', round((extract(epoch from avg(l.validated_at - l.created_at)) / 3600)::numeric, 1)) as x
    from lines l group by l.test_id
  ) r;
  return jsonb_build_object('currency', v_currency, 'from', p_from, 'to', p_to, 'tests', v_rows);
end $$;

revoke execute on function public.update_lab_settings, public.validate_lab_result, public.enter_lab_result, public.get_lab_report,
  public.list_patient_lab_results, public.lab_revenue from public, anon;
grant execute on function public.update_lab_settings, public.validate_lab_result, public.enter_lab_result, public.get_lab_report,
  public.list_patient_lab_results, public.lab_revenue to authenticated;
revoke execute on function private.lab_validated_json, private.lab_order_reader_json, private.can_read_lab_results from public;
