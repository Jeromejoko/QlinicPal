-- Group 22: reports and date-range filters (09.06-09.13). Spec: docs/feature-specs/09.06-09.13-reports.md.
-- Read-only. Needs human review (who may read which report; revenue figures; diagnosis counts).
-- Counts and amounts only: no patient names or numbers. Each site's own day.

-- Sites counted: those of the clinic the caller can access (one, when a site is chosen).
create function private.report_sites(p_organization_id uuid, p_facility_id uuid)
returns table (id uuid, timezone text)
language sql stable set search_path = '' as $$
  select f.id, f.timezone from public.facilities f
  where f.organization_id = p_organization_id and (p_facility_id is null or f.id = p_facility_id)
    and app.can_access_facility(p_organization_id, f.id);
$$;

-- Who may read which report: 'all', 'own' (a doctor's own consultations), or PERMISSION_DENIED.
create function private.report_access(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date, p_report text)
returns text
language plpgsql stable set search_path = '' as $$
declare
  v_ops boolean;
  v_full boolean;
begin
  perform private.require_user();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null and not (exists (select 1 from public.facilities f
       where f.organization_id = p_organization_id and f.id = p_facility_id)
       and app.can_access_facility(p_organization_id, p_facility_id)) then
    raise exception 'NOT_FOUND';
  end if;
  v_ops := app.has_permission(p_organization_id, 'reports.operational.read');
  v_full := v_ops and app.has_permission(p_organization_id, 'clinic.settings.manage');
  if p_report in ('revenue', 'expenses') then
    if app.has_permission(p_organization_id, 'finance.reports.read') then return 'all'; end if;
  elsif v_full then
    return 'all';
  elsif v_ops then
    -- Reception's own work; doctors (who may also check in) read their own consultations instead.
    if p_report = 'volume' and app.has_permission(p_organization_id, 'visit.checkin')
       and not app.has_permission(p_organization_id, 'clinical.write') then return 'all'; end if;
    if p_report = 'consultations' and app.has_permission(p_organization_id, 'clinical.write') then return 'own'; end if;
    if p_report = 'laboratory' and app.has_permission(p_organization_id, 'lab.worklist.read') then return 'all'; end if;
    if p_report = 'inventory' and app.has_permission(p_organization_id, 'procurement.manage') then return 'all'; end if;
  end if;
  raise exception 'PERMISSION_DENIED';
end $$;

-- A day, or its month when the period is longer than 62 days.
create function private.report_period(p_day date, p_from date, p_to date) returns date
language sql immutable set search_path = '' as $$
  select case when p_to - p_from > 62 then date_trunc('month', p_day)::date else p_day end;
$$;

-- 09.06: patient volume.
create function public.report_patient_volume(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'volume');
  with v as (
    select v.*, p.sex, p.date_of_birth,
           private.report_period(v.ticket_date, p_from, p_to) as period
    from public.visits v join private.report_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
    join public.patients p on p.id = v.patient_id
    where v.organization_id = p_organization_id and v.ticket_date between p_from and p_to),
  seen as (select * from v where status <> 'cancelled'),
  np as (
    select private.report_period((p.created_at at time zone s.timezone)::date, p_from, p_to) as period
    from public.patients p join private.report_sites(p_organization_id, p_facility_id) s on s.id = p.registered_facility_id
    where p.organization_id = p_organization_id and (p.created_at at time zone s.timezone)::date between p_from and p_to),
  periods as (
    select distinct private.report_period(d::date, p_from, p_to) as period
    from generate_series(p_from, p_to, interval '1 day') d)
  select jsonb_build_object(
    'grain', case when p_to - p_from > 62 then 'month' else 'day' end,
    'totals', jsonb_build_object(
      'visits', (select count(*) from seen),
      'patients', (select count(distinct patient_id) from seen),
      'new_patients', (select count(*) from np),
      'urgent', (select count(*) from seen where priority = 'urgent'),
      'cancelled', (select count(*) from v where status = 'cancelled')),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('period', x.period,
        'visits', (select count(*) from seen where seen.period = x.period),
        'new_patients', (select count(*) from np where np.period = x.period),
        'urgent', (select count(*) from seen where seen.period = x.period and seen.priority = 'urgent'),
        'cancelled', (select count(*) from v where v.period = x.period and v.status = 'cancelled')) order by x.period), '[]'::jsonb)
      from periods x),
    'by_type', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'visits', n) order by n desc, k), '[]'::jsonb)
      from (select visit_type as k, count(*) as n from seen group by visit_type) t),
    'by_sex', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'visits', n) order by n desc, k), '[]'::jsonb)
      from (select sex as k, count(*) as n from seen group by sex) t),
    'by_age', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'visits', n) order by o), '[]'::jsonb)
      from (select k, min(o) as o, count(*) as n from (
              select case when a is null then 'unknown' when a < 5 then '0_4' when a < 15 then '5_14' when a < 25 then '15_24'
                          when a < 45 then '25_44' when a < 65 then '45_64' else '65_plus' end as k,
                     case when a is null then 9 when a < 5 then 1 when a < 15 then 2 when a < 25 then 3
                          when a < 45 then 4 when a < 65 then 5 else 6 end as o
              from (select extract(year from age(ticket_date, date_of_birth))::int as a from seen) y) z group by k) t),
    'by_department', (select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'visits', t.n) order by t.n desc, d.name), '[]'::jsonb)
      from (select department_id, count(*) as n from seen group by department_id) t
      left join public.departments d on d.id = t.department_id))
  into v_result;
  return v_result;
end $$;

-- 09.07: consultations. A doctor or nurse without the full view sees only their own notes.
create function public.report_consultations(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_scope text := private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'consultations');
  v_user uuid := private.require_user();
  v_result jsonb;
begin
  with notes as (
    select n.id, n.visit_id, n.author_membership_id, n.current_version, first.signed_at
    from public.clinical_notes n join private.report_sites(p_organization_id, p_facility_id) s on s.id = n.facility_id
    join public.clinical_note_versions first on first.note_id = n.id and first.version = 1
    where n.organization_id = p_organization_id and n.kind = 'consultation' and n.current_version > 0
      and (first.signed_at at time zone s.timezone)::date between p_from and p_to
      and (v_scope = 'all' or n.author_user_id = v_user)),
  visits as (
    select v.* from public.visits v join private.report_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
    where v.organization_id = p_organization_id and v.status = 'clinically_closed'
      and (v.closed_at at time zone s.timezone)::date between p_from and p_to
      and (v_scope = 'all' or exists (select 1 from public.clinical_notes n
             where n.visit_id = v.id and n.author_user_id = v_user and n.kind = 'consultation'))),
  diagnoses as (
    select upper(nullif(d.value ->> 'code', '')) as code, d.value ->> 'label' as label
    from notes n join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    cross join lateral jsonb_array_elements(coalesce(cv.content -> 'diagnoses', '[]'::jsonb)) d)
  select jsonb_build_object(
    'scope', v_scope,
    'totals', jsonb_build_object('consultations', (select count(*) from notes),
      'visits_ended', (select count(*) from visits)),
    'clinicians', (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(nullif(pr.full_name, ''), '—'),
        'consultations', t.n, 'patients', t.patients, 'wait_minutes', t.wait) order by t.n desc, pr.full_name), '[]'::jsonb)
      from (select n.author_membership_id, count(*) as n, count(distinct v.patient_id) as patients,
                   round(extract(epoch from avg(v.called_at - v.checked_in_at)) / 60) as wait
            from notes n join public.visits v on v.id = n.visit_id group by n.author_membership_id) t
      join public.memberships m on m.id = t.author_membership_id
      left join public.profiles pr on pr.id = m.user_id),
    'outcomes', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'visits', n) order by n desc, k), '[]'::jsonb)
      from (select coalesce(outcome, 'other') as k, count(*) as n from visits group by coalesce(outcome, 'other')) t),
    'diagnoses', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label, 'count', n) order by n desc, label collate "C"), '[]'::jsonb)
      from (select code, min(label) as label, count(*) as n from diagnoses
            group by code, case when code is null then lower(label) end
            order by count(*) desc, min(label) collate "C" limit 20) t))
  into v_result;
  return v_result;
end $$;

-- 09.08: laboratory, per test and per section.
create function public.report_laboratory(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'laboratory');
  with items as (
    select it.*, t.section, o.urgent, r.flag
    from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
    join private.report_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id
    join public.lab_tests t on t.id = it.test_id
    left join public.lab_results r on r.item_id = it.id and r.version = it.validated_version and it.validated_version > 0
    where o.organization_id = p_organization_id and (it.created_at at time zone s.timezone)::date between p_from and p_to),
  agg as (
    select test_id, min(test_name) as test_name, min(section) as section, count(*) as requested,
           count(*) filter (where status = 'validated') as validated,
           count(*) filter (where status = 'cancelled') as cancelled,
           count(*) filter (where status = 'validated' and flag in ('abnormal', 'critical')) as abnormal,
           round(extract(epoch from avg(validated_at - created_at) filter (where status = 'validated')) / 60) as turnaround
    from items group by test_id)
  select jsonb_build_object(
    'totals', jsonb_build_object('requested', (select count(*) from items),
      'validated', (select count(*) from items where status = 'validated'),
      'cancelled', (select count(*) from items where status = 'cancelled'),
      'open', (select count(*) from items where status in ('requested', 'collected', 'resulted')),
      'urgent', (select count(*) from items where urgent),
      'abnormal', (select count(*) from items where status = 'validated' and flag in ('abnormal', 'critical')),
      'turnaround_minutes', (select round(extract(epoch from avg(validated_at - created_at)) / 60) from items where status = 'validated')),
    'tests', (select coalesce(jsonb_agg(jsonb_build_object('name', test_name, 'section', section, 'requested', requested,
        'validated', validated, 'cancelled', cancelled, 'abnormal', abnormal, 'turnaround_minutes', turnaround)
        order by requested desc, test_name), '[]'::jsonb) from agg),
    'sections', (select coalesce(jsonb_agg(jsonb_build_object('section', section, 'requested', r, 'validated', v) order by r desc, section), '[]'::jsonb)
      from (select section, sum(requested) as r, sum(validated) as v from agg group by section) t))
  into v_result;
  return v_result;
end $$;

-- 09.09: what was billed (issued invoices) per service, category and department. Same rule as finance_statement.
create function public.report_revenue(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'revenue');
  with inv as (
    select i.* from public.invoices i join private.report_sites(p_organization_id, p_facility_id) s on s.id = i.facility_id
    where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid', 'paid')
      and (i.issued_at at time zone s.timezone)::date between p_from and p_to),
  lines as (
    select it.*, sv.name as service_name, sv.category, v.department_id
    from inv i join public.invoice_items it on it.invoice_id = i.id join public.services sv on sv.id = it.service_id
    join public.visits v on v.id = i.visit_id)
  select jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'totals', jsonb_build_object('invoices', (select count(*) from inv),
      'billed_minor', (select coalesce(sum(line_total_minor), 0) from lines),
      'discounts_minor', (select coalesce(sum(discount_minor), 0) from inv),
      'paid_minor', (select coalesce(sum(paid_minor), 0) from inv)),
    'by_service', (select coalesce(jsonb_agg(jsonb_build_object('name', n, 'category', c, 'quantity', q, 'amount_minor', a)
        order by a desc, n), '[]'::jsonb)
      from (select service_id, min(service_name) as n, min(category) as c, sum(quantity) as q, sum(line_total_minor) as a
            from lines group by service_id) t),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount_minor', a) order by a desc), '[]'::jsonb)
      from (select category, sum(line_total_minor) as a from lines group by category) t),
    'by_department', (select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'amount_minor', t.a, 'invoices', t.n)
        order by t.a desc, d.name), '[]'::jsonb)
      from (select department_id, sum(line_total_minor) as a, count(distinct invoice_id) as n from lines group by department_id) t
      left join public.departments d on d.id = t.department_id))
  into v_result;
  return v_result;
end $$;

-- 09.10: expenses by the day they were spent; cancelled ones are left out.
create function public.report_expenses(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'expenses');
  with e as (
    select e.*, c.name as category_name from public.expenses e
    join private.report_sites(p_organization_id, p_facility_id) s on s.id = e.facility_id
    join public.expense_categories c on c.id = e.category_id
    where e.organization_id = p_organization_id and e.status <> 'cancelled' and e.spent_on between p_from and p_to),
  committed as (select * from e where status in ('approved', 'paid'))
  select jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'totals', jsonb_build_object('committed_minor', (select coalesce(sum(amount_minor), 0) from committed),
      'paid_minor', (select coalesce(sum(amount_minor), 0) from e where status = 'paid'),
      'pending_minor', (select coalesce(sum(amount_minor), 0) from e where status = 'pending'),
      'count', (select count(*) from committed)),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('name', n, 'count', k, 'amount_minor', a) order by a desc, n), '[]'::jsonb)
      from (select category_id, min(category_name) as n, count(*) as k, sum(amount_minor) as a from committed group by category_id) t),
    'by_month', (select coalesce(jsonb_agg(jsonb_build_object('period', p, 'amount_minor', a) order by p), '[]'::jsonb)
      from (select date_trunc('month', spent_on)::date as p, sum(amount_minor) as a from committed group by 1) t),
    'by_status', (select coalesce(jsonb_agg(jsonb_build_object('status', status, 'count', k, 'amount_minor', a) order by o), '[]'::jsonb)
      from (select status, count(*) as k, sum(amount_minor) as a,
                   array_position(array['pending', 'approved', 'paid', 'rejected'], status) as o from e group by status) t))
  into v_result;
  return v_result;
end $$;

-- 09.12: stock per item over the period: start, in, out by reason, transfers, corrections, end, value received.
create function public.report_inventory(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'inventory');
  with m as (
    select m.*, (m.occurred_at at time zone s.timezone)::date as d
    from public.stock_movements m join private.report_sites(p_organization_id, p_facility_id) s on s.id = m.facility_id
    where m.organization_id = p_organization_id and (m.occurred_at at time zone s.timezone)::date <= p_to),
  agg as (
    select item_id,
      coalesce(sum(quantity) filter (where d < p_from), 0) as opening,
      coalesce(sum(quantity) filter (where d >= p_from and kind = 'in'), 0) as received,
      coalesce(-sum(quantity) filter (where d >= p_from and kind = 'out' and reason in ('department', 'care', 'lab_test')), 0) as used,
      coalesce(-sum(quantity) filter (where d >= p_from and kind = 'out' and reason = 'supplier_return'), 0) as returned,
      coalesce(-sum(quantity) filter (where d >= p_from and kind = 'out' and reason = 'other'), 0) as other_out,
      coalesce(sum(quantity) filter (where d >= p_from and kind = 'transfer'), 0) as transfers,
      coalesce(sum(quantity) filter (where d >= p_from and kind in ('adjustment', 'count')), 0) as corrections,
      coalesce(sum(quantity), 0) as closing,
      coalesce(sum(round(quantity * unit_cost_minor)) filter (where d >= p_from and kind = 'in' and unit_cost_minor is not null), 0)
        as received_value
    from m group by item_id)
  select jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name, 'unit', i.unit, 'category', c.name,
        'opening', a.opening, 'received', a.received, 'used', a.used, 'returned', a.returned, 'other_out', a.other_out,
        'transfers', a.transfers, 'corrections', a.corrections, 'closing', a.closing, 'received_value_minor', a.received_value)
        order by c.name, i.name), '[]'::jsonb)
      from agg a join public.inventory_items i on i.id = a.item_id join public.stock_categories c on c.id = i.category_id
      where a.opening <> 0 or a.closing <> 0 or a.received <> 0 or a.used <> 0 or a.returned <> 0 or a.other_out <> 0
         or a.transfers <> 0 or a.corrections <> 0),
    'totals', jsonb_build_object('received_value_minor', (select coalesce(sum(received_value), 0) from agg)))
  into v_result;
  return v_result;
end $$;

revoke execute on function private.report_sites, private.report_access, private.report_period from public;
revoke execute on function public.report_patient_volume, public.report_consultations, public.report_laboratory,
  public.report_revenue, public.report_expenses, public.report_inventory from public, anon;
grant execute on function public.report_patient_volume, public.report_consultations, public.report_laboratory,
  public.report_revenue, public.report_expenses, public.report_inventory to authenticated;
