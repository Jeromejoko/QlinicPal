-- UAT batch 2, lab flow (docs/feature-specs/uat-batch2-lab-flow.md): UAT-40, 42, 43, 44, 45, 46, 49, 56.
--
--   * UAT-46 (decided 24 Dec 2026): the lab technician confirms normal results; only a doctor confirms the others
--     (abnormal, critical, or a result that could not be compared with a normal range). New right
--     lab.result.confirm_abnormal for doctors, who until now could only read results; with it they open the request
--     and confirm. validate_lab_result refuses DOCTOR_CONFIRMS otherwise.
--   * UAT-43: a result is handed over when someone marks it "Given to patient" (new method 'given', with who and when).
--     Printing is logged but no longer counts as handed over. Handed-over requests leave the worklist for History.
--   * UAT-49: SMS and WhatsApp are refused (NOT_AVAILABLE) until sending really works (TD-217): nothing is marked as
--     sent unless it was.
--   * UAT-56: the doctor who asked gets a notice in the bell when a result is confirmed, abnormal ones marked; doctors
--     see how many results wait for them. Every print and handover is logged (lab_deliveries), only once confirmed.
--   No change to bills, payments or result values. Confirmed results stay as they are; corrections are new versions.

-- ---------------------------------------------------------------------------
-- 1. Right: doctors confirm results that are not normal.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('lab.result.confirm_abnormal', 'lab');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'lab.result.confirm_abnormal' from public.roles r where r.organization_id is null and r.key = 'doctor'
  on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Handover and its log.
-- ---------------------------------------------------------------------------
alter table public.lab_deliveries drop constraint lab_deliveries_method_check;
alter table public.lab_deliveries add constraint lab_deliveries_method_check
  check (method in ('print', 'given', 'sms', 'whatsapp'));
alter table public.staff_notice_settings add column lab_seen_at timestamptz;

-- Who may confirm this result: normal → lab.result.validate or a doctor; anything else → a doctor only.
create function private.lab_needs_doctor(p_flag text) returns boolean
language sql immutable set search_path = '' as $$
  select p_flag is distinct from 'normal';
$$;

-- ---------------------------------------------------------------------------
-- 3. Confirm a result (replaces 20261230000001).
-- ---------------------------------------------------------------------------
create or replace function public.validate_lab_result(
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
  if not (app.has_permission(p_organization_id, 'lab.result.validate')
          or app.has_permission(p_organization_id, 'lab.result.confirm_abnormal')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_item from public.lab_order_items it where it.organization_id = p_organization_id and it.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_order from public.lab_orders o where o.id = v_item.order_id;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_item.status <> 'resulted' then raise exception 'INVALID_TRANSITION'; end if;
  -- UAT-46: a result that is not normal is confirmed by a doctor.
  if private.lab_needs_doctor(v_item.result_flag)
     and not app.has_permission(p_organization_id, 'lab.result.confirm_abnormal') then
    raise exception 'DOCTOR_CONFIRMS';
  end if;
  if (select g.lab_second_validation from public.organizations g where g.id = p_organization_id)
     and (select r.entered_by from public.lab_results r where r.item_id = v_item.id and r.version = v_item.result_version) = v_user then
    raise exception 'SAME_VALIDATOR';
  end if;
  update public.lab_order_items it set status = 'validated', validated_version = it.result_version, validated_at = now(),
      validated_by = v_user, row_version = it.row_version + 1
    where it.id = v_item.id;
  perform private.lab_order_audit(v_order, 'patient.lab_validate', jsonb_build_object('tests', 1, 'version', v_item.result_version,
    'by', case when app.has_permission(p_organization_id, 'lab.result.confirm_abnormal') then 'doctor' else 'lab' end));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('validate_lab_result', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. A doctor who confirms results opens the request (replaces 20261229000001).
-- ---------------------------------------------------------------------------
create or replace function public.get_lab_order(p_organization_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.lab_orders;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'lab.worklist.read')
          or app.has_permission(p_organization_id, 'lab.result.confirm_abnormal')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  perform private.lab_order_audit(v_order, 'patient.lab_open', '{}'::jsonb);
  return private.lab_order_detail(v_order.id);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Print (logged) and Given to patient (handed over); no SMS or WhatsApp yet (replaces 20270210000001).
-- ---------------------------------------------------------------------------
create or replace function public.record_lab_delivery(
  p_organization_id uuid, p_order_id uuid, p_method text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'method', p_method);
  v_existing jsonb;
  v_order public.lab_orders;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_lab_delivery', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  -- Printing: anyone who may read the report. Handing over (and anything else): the lab. Rights are checked first.
  if p_method is not distinct from 'print' then
    if not private.can_read_lab_results(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  else
    perform private.require_permission(p_organization_id, 'lab.specimen.manage');
  end if;
  if p_method is null or p_method not in ('print', 'given', 'sms', 'whatsapp') then raise exception 'INVALID_REQUEST'; end if;
  -- UAT-49: nothing is sent yet (TD-217), so nothing may be marked as sent.
  if p_method in ('sms', 'whatsapp') then raise exception 'NOT_AVAILABLE'; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_method = 'print' then
    if not app.can_access_facility(p_organization_id, v_order.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  else
    perform private.require_site_member(p_organization_id, v_order.facility_id);
  end if;
  -- UAT-56: nothing is shared before every test is confirmed.
  if private.lab_order_stage(v_order.id) <> 'done' then raise exception 'NOT_VALIDATED'; end if;
  insert into public.lab_deliveries (organization_id, facility_id, order_id, method, status, delivered_by)
    values (p_organization_id, v_order.facility_id, v_order.id, p_method, 'done', v_user);
  -- UAT-43: handed over only when given to the patient; the first handover counts.
  if p_method = 'given' then
    update public.lab_orders o set delivered_at = coalesce(o.delivered_at, now()), row_version = o.row_version + 1
      where o.id = v_order.id returning * into v_order;
  end if;
  perform private.lab_order_audit(v_order, 'patient.lab_deliver', jsonb_build_object('method', p_method));
  if p_method = 'given' then
    perform private.close_lab_visit_if_done(v_order.visit_id, 'home', v_user);
  end if;
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('record_lab_delivery', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Worklist: a confirmed request stays in "Give result" until handed over, then leaves for History
--    (replaces 20270223000001).
-- ---------------------------------------------------------------------------
create or replace function public.list_lab_worklist(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_orders jsonb;
  v_waiting jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select f.timezone into v_tz from public.facilities f where f.id = p_facility_id;
  -- UAT-44: an urgent request, or one for an urgent visit, is first and tagged Urgent; it is never held for payment.
  select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select (o.urgent or vv.priority = 'urgent') as urgent, o.created_at,
           private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id)
             || jsonb_build_object('urgent', o.urgent or vv.priority = 'urgent',
                                   'service_label', coalesce(vv.after_lab_label,
                                                       case when vv.service = 'lab' then private.service_label(vv) end)) as j
    from public.lab_orders o
    join public.visits vv on vv.id = o.visit_id
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and (exists (select 1 from public.lab_order_items it where it.order_id = o.id
                   and it.status in ('requested', 'collected', 'resulted'))
           or (private.lab_order_stage(o.id) = 'done' and o.delivered_at is null))
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('visit_id', v.id, 'ticket_number', v.ticket_number, 'checked_in_at', v.checked_in_at,
           'priority', v.priority, 'service_label', private.service_label(v)) || private.lab_patient_json(v.patient_id) order by v.checked_in_at), '[]'::jsonb) into v_waiting
  from public.visits v
  where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.visit_type = 'lab_only'
    and v.status in ('checked_in', 'in_care')
    and not exists (select 1 from public.lab_orders o where o.visit_id = v.id);
  perform private.write_audit(p_organization_id, p_facility_id, 'lab.worklist_open', 'facility', p_facility_id,
    jsonb_build_object('orders', jsonb_array_length(v_orders), 'waiting', jsonb_array_length(v_waiting)));
  return jsonb_build_object('orders', v_orders, 'waiting', v_waiting,
    'counts', jsonb_build_object(
      'to_sample', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'to_sample'),
      'in_progress', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'in_progress'),
      'to_validate', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'to_validate'),
      'done', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'done')));
end $$;

-- ---------------------------------------------------------------------------
-- 7. History: requests handed over (replaces 20270210000001).
-- ---------------------------------------------------------------------------
create or replace function public.list_lab_history(
  p_organization_id uuid, p_facility_id uuid, p_query text default null, p_from date default null, p_to date default null,
  p_limit integer default 50, p_offset integer default 0
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_patterns text[];
  v_rows jsonb;
  v_total bigint;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if char_length(coalesce(v_query, '')) > 100 or p_limit not between 1 and 100 or p_offset not between 0 and 100000
     or p_from > p_to then
    raise exception 'INVALID_REQUEST';
  end if;
  select f.timezone into v_tz from public.facilities f where f.id = p_facility_id;
  if v_query is not null then
    select coalesce(array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'), '{}')
      into v_patterns from unnest(array_remove(string_to_array(private.normalize_name(v_query), ' '), '')) w;
  end if;
  with found as (
    select o.id, o.created_at
    from public.lab_orders o join public.patients p on p.id = o.patient_id
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and not exists (select 1 from public.lab_order_items it where it.order_id = o.id
                      and it.status in ('requested', 'collected', 'resulted'))
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status = 'validated')
      and o.delivered_at is not null
      and (p_from is null or (o.created_at at time zone v_tz)::date >= p_from)
      and (p_to is null or (o.created_at at time zone v_tz)::date <= p_to)
      and (v_query is null
           or upper(p.patient_number) = upper(v_query) or upper(o.order_number) = upper(v_query)
           or (cardinality(v_patterns) > 0 and p.search_name like all (v_patterns))
           or exists (select 1 from public.lab_order_items it where it.order_id = o.id
                      and it.status <> 'cancelled' and it.test_name ilike '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
  )
  select (select count(*) from found),
         coalesce((select jsonb_agg(private.lab_order_json(x.id) || private.lab_patient_json(o.patient_id) order by x.created_at desc, x.id)
                   from (select * from found order by created_at desc, id limit p_limit offset p_offset) x
                   join public.lab_orders o on o.id = x.id), '[]'::jsonb)
    into v_total, v_rows;
  return jsonb_build_object('orders', v_rows, 'total', v_total, 'timezone', v_tz);
end $$;

-- ---------------------------------------------------------------------------
-- 8. Results waiting for a doctor at a site (UAT-46): a result entered that is not normal.
-- ---------------------------------------------------------------------------
create function public.list_lab_to_confirm(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_orders jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.result.confirm_abnormal');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select coalesce(jsonb_agg(x.j order by x.critical desc, x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select o.urgent, o.created_at,
           exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status = 'resulted'
                   and it.result_flag = 'critical') as critical,
           private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) as j
    from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status = 'resulted'
                  and private.lab_needs_doctor(it.result_flag))
  ) x;
  perform private.write_audit(p_organization_id, p_facility_id, 'lab.to_confirm_open', 'facility', p_facility_id,
    jsonb_build_object('orders', jsonb_array_length(v_orders)));
  return jsonb_build_object('orders', v_orders);
end $$;
revoke execute on function public.list_lab_to_confirm(uuid, uuid) from public, anon;
grant execute on function public.list_lab_to_confirm(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. The bell: lab results for the doctor who asked (replaces 20270205000001).
-- ---------------------------------------------------------------------------
create or replace function public.list_my_notices(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid;
  v_me uuid;
  v_tz text;
  v_today date;
  v_start timestamptz;
  v_end timestamptz;
  v_names boolean;
  v_seen bigint;
  v_day jsonb;
  v_notices jsonb;
  v_s public.staff_notice_settings;
  v_lab jsonb;
  v_to_confirm integer;
begin
  v_user := private.require_user();
  v_me := private.my_site_clinician(p_organization_id, p_facility_id);
  if v_me is null then return jsonb_build_object('clinician', false); end if;
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  v_today := (now() at time zone v_tz)::date;
  v_start := v_today::timestamp at time zone v_tz;
  v_end := (v_today + 1)::timestamp at time zone v_tz;
  v_names := app.has_permission(p_organization_id, 'patient.read');
  select * into v_s from public.staff_notice_settings s where s.membership_id = v_me;
  v_seen := coalesce(v_s.seen_up_to, 0);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'starts_at', a.starts_at, 'status', a.status, 'appointment_type', a.appointment_type,
      'patient_name', case when v_names then btrim(p.given_names || ' ' || p.family_name) end)
      order by a.starts_at), '[]'::jsonb)
    into v_day
    from public.appointments a
    join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
    where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.membership_id = v_me
      and a.starts_at >= v_start and a.starts_at < v_end and a.status in ('booked', 'checked_in');

  -- Same-day changes by someone else: booked for today, moved to or from today (or to or from me), cancelled today.
  select coalesce(jsonb_agg(x.notice order by x.id desc), '[]'::jsonb) into v_notices
  from (
    select e.id, jsonb_build_object(
        'id', e.id, 'event', e.event, 'occurred_at', e.occurred_at, 'appointment_id', a.id,
        'starts_at', case when e.event = 'rescheduled' then (e.details->>'to')::timestamptz else a.starts_at end,
        'from', case when e.event = 'rescheduled' then (e.details->>'from')::timestamptz end,
        -- Moved away from me (to another doctor or another day): for me it is as good as cancelled.
        'removed', e.event = 'rescheduled' and ((e.details->>'to_membership_id')::uuid is distinct from v_me
                     or (e.details->>'to')::timestamptz < v_start or (e.details->>'to')::timestamptz >= v_end),
        'patient_name', case when v_names then btrim(p.given_names || ' ' || p.family_name) end,
        'by', nullif(btrim(pr.full_name), ''),
        'new', e.id > v_seen) as notice
    from public.appointment_events e
    join public.appointments a on a.organization_id = e.organization_id and a.id = e.appointment_id
    join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
    left join public.profiles pr on pr.id = e.actor_user_id
    where e.organization_id = p_organization_id and e.facility_id = p_facility_id
      and e.occurred_at >= v_start and e.occurred_at < v_end
      and e.actor_user_id is distinct from v_user
      and (
        (e.event in ('booked', 'cancelled') and a.membership_id = v_me and a.starts_at >= v_start and a.starts_at < v_end)
        or (e.event = 'rescheduled'
            and ((e.details->>'from_membership_id')::uuid = v_me and (e.details->>'from')::timestamptz >= v_start
                   and (e.details->>'from')::timestamptz < v_end
                 or (e.details->>'to_membership_id')::uuid = v_me and (e.details->>'to')::timestamptz >= v_start
                   and (e.details->>'to')::timestamptz < v_end)))
    order by e.id desc
    limit 50
  ) x;

  -- UAT-56: requests I asked for with a result confirmed today; abnormal ones marked. Values never go here.
  select coalesce(jsonb_agg(x.notice order by x.at desc), '[]'::jsonb) into v_lab
  from (
    select max(it.validated_at) as at, jsonb_build_object(
        'order_id', o.id, 'order_number', o.order_number, 'at', max(it.validated_at),
        'flag', case when bool_or(it.result_flag = 'critical') then 'critical'
                     when bool_or(it.result_flag = 'abnormal') then 'abnormal' end,
        'all_done', private.lab_order_stage(o.id) = 'done',
        'patient_name', case when v_names then btrim(p.given_names || ' ' || p.family_name) end,
        'new', max(it.validated_at) > coalesce(v_s.lab_seen_at, '-infinity'::timestamptz)) as notice
    from public.lab_orders o
    join public.lab_order_items it on it.order_id = o.id
    join public.patients p on p.organization_id = o.organization_id and p.id = o.patient_id
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id and o.requested_by = v_user
      and it.validated_version > 0 and it.validated_at >= v_start and it.validated_at < v_end
    group by o.id, p.given_names, p.family_name
    order by max(it.validated_at) desc
    limit 30
  ) x;
  v_to_confirm := case when app.has_permission(p_organization_id, 'lab.result.confirm_abnormal') then
    (select count(distinct o.id)::integer from public.lab_orders o join public.lab_order_items it on it.order_id = o.id
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id and it.status = 'resulted'
        and private.lab_needs_doctor(it.result_flag)) end;

  return jsonb_build_object(
    'lab', v_lab, 'lab_to_confirm', v_to_confirm,
    'clinician', true, 'today', v_today, 'timezone', v_tz, 'appointments', v_day, 'notices', v_notices,
    'unseen', (select count(*) from jsonb_array_elements(v_notices) n where (n->>'new')::boolean)
              + (select count(*) from jsonb_array_elements(v_lab) n where (n->>'new')::boolean),
    'latest_id', (select max((n->>'id')::bigint) from jsonb_array_elements(v_notices) n),
    'morning_summary', coalesce(v_s.morning_summary, false), 'whatsapp_phone', v_s.whatsapp_phone);
end $$;

-- Opening the bell also marks the lab notices seen (replaces 20270205000001).
create or replace function public.mark_notices_seen(p_organization_id uuid, p_facility_id uuid, p_up_to bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid;
begin
  perform private.require_user();
  if p_up_to is null or p_up_to < 0 then raise exception 'INVALID_REQUEST'; end if;
  v_me := private.my_site_clinician(p_organization_id, p_facility_id);
  if v_me is null then raise exception 'PERMISSION_DENIED'; end if;
  -- Never past the last event there is.
  p_up_to := least(p_up_to, coalesce((select max(e.id) from public.appointment_events e), 0));
  insert into public.staff_notice_settings as s (membership_id, organization_id, seen_up_to)
    values (v_me, p_organization_id, p_up_to)
    on conflict (membership_id) do update set seen_up_to = greatest(s.seen_up_to, excluded.seen_up_to), updated_at = now();
  -- Lab notices are seen up to now (UAT-56).
  update public.staff_notice_settings s set lab_seen_at = now() where s.membership_id = v_me;
  return jsonb_build_object('seen_up_to', (select s.seen_up_to from public.staff_notice_settings s where s.membership_id = v_me));
end $$;
