-- Backlog task 21: Reports rebuilt as three groups (Patients, Money, Clinic). Most figures come from the existing
-- reports (read for the period and the period before, for the change); this adds what did not exist:
--   * report_patients: new, returning and lapsed patients, and who they are (age band, sex, town);
--   * the clinic's "lapsed after" period (6 months unless the owner changes it);
--   * the "patients" and "money" reports in the access rules and the export audit.

alter table public.organizations
  add column lapsed_after_months smallint not null default 6 check (lapsed_after_months between 1 and 36);

-- Who may read which report. New: "patients" (owner and clinic admin: the full view) and "money" (finance reports).
create or replace function private.report_access(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date, p_report text)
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
  if p_report in ('revenue', 'expenses', 'money') then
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

-- ---------------------------------------------------------------------------
-- report_patients: the patients seen in the period, split into new (first visit ever in the period) and returning;
-- the lapsed (an earlier visit, none for the clinic's "lapsed after" months, as of the end of the period); and who
-- the patients seen are. Counts only. Visits at the sites the person may see; cancelled visits do not count.
-- ---------------------------------------------------------------------------
create function public.report_patients(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_months integer;
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'patients');
  select o.lapsed_after_months into v_months from public.organizations o where o.id = p_organization_id;
  with v as (
    select v.patient_id, v.ticket_date
    from public.visits v join private.report_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
    where v.organization_id = p_organization_id and v.status <> 'cancelled' and v.ticket_date <= p_to),
  first_last as (
    select patient_id, min(ticket_date) as first_day,
           max(ticket_date) as last_day
    from v group by patient_id),
  seen as (
    select distinct on (v.patient_id) v.patient_id, f.first_day >= p_from as is_new
    from v join first_last f on f.patient_id = v.patient_id
    where v.ticket_date between p_from and p_to),
  per_period as (
    select private.report_period(v.ticket_date, p_from, p_to) as period, v.patient_id, bool_or(f.first_day >= p_from
           and private.report_period(f.first_day, p_from, p_to) = private.report_period(v.ticket_date, p_from, p_to)) as is_new
    from v join first_last f on f.patient_id = v.patient_id
    where v.ticket_date between p_from and p_to
    group by 1, 2),
  periods as (
    select distinct private.report_period(d::date, p_from, p_to) as period
    from generate_series(p_from, p_to, interval '1 day') d),
  who as (
    select p.sex, nullif(btrim(p.city), '') as city,
           extract(year from age(p_to, p.date_of_birth))::int as a
    from seen join public.patients p on p.id = seen.patient_id)
  select jsonb_build_object(
    'grain', case when p_to - p_from > 62 then 'month' else 'day' end,
    'lapsed_after_months', v_months,
    'totals', jsonb_build_object(
      'seen', (select count(*) from seen),
      'new', (select count(*) from seen where is_new),
      'returning', (select count(*) from seen where not is_new),
      'lapsed', (select count(*) from first_last f join public.patients p on p.id = f.patient_id
                 where p.status = 'active' and f.last_day < p_to - make_interval(months => v_months))),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('period', x.period,
        'new', (select count(*) from per_period pp where pp.period = x.period and pp.is_new),
        'returning', (select count(*) from per_period pp where pp.period = x.period and not pp.is_new)) order by x.period), '[]'::jsonb)
      from periods x),
    'by_sex', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'patients', n) order by n desc, k), '[]'::jsonb)
      from (select sex as k, count(*) as n from who group by sex) t),
    'by_age', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'patients', n) order by o), '[]'::jsonb)
      from (select k, min(o) as o, count(*) as n from (
              select case when a is null then 'unknown' when a < 5 then '0_4' when a < 15 then '5_14' when a < 25 then '15_24'
                          when a < 45 then '25_44' when a < 65 then '45_64' else '65_plus' end as k,
                     case when a is null then 9 when a < 5 then 1 when a < 15 then 2 when a < 25 then 3
                          when a < 45 then 4 when a < 65 then 5 else 6 end as o
              from who) z group by k) t),
    -- Towns as typed on the record, grouped without regard to case; no town written counts as "not given".
    'by_town', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'patients', n) order by n desc, k nulls last), '[]'::jsonb)
      from (select (array_agg(city order by city))[1] as k, count(*) as n from who group by lower(city)) t))
  into v_result;
  return v_result;
end $$;
revoke execute on function public.report_patients(uuid, uuid, date, date) from public, anon;
grant execute on function public.report_patients(uuid, uuid, date, date) to authenticated;

-- The owner chooses after how many months without a visit a patient counts as lapsed.
create function public.set_lapsed_after_months(p_organization_id uuid, p_months integer, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('organization_id', p_organization_id, 'months', p_months);
  v_existing jsonb;
  v_old integer;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_lapsed_after_months', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_months is null or p_months not between 1 and 36 then raise exception 'INVALID_REQUEST'; end if;
  select o.lapsed_after_months into v_old from public.organizations o where o.id = p_organization_id for update;
  if v_old is distinct from p_months then
    update public.organizations o set lapsed_after_months = p_months where o.id = p_organization_id;
    perform private.write_audit(p_organization_id, null, 'clinic.lapsed_after_months', 'organization', p_organization_id,
      jsonb_build_object('from', v_old, 'to', p_months));
  end if;
  v_response := jsonb_build_object('lapsed_after_months', p_months);
  perform private.idempotency_store('set_lapsed_after_months', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.set_lapsed_after_months(uuid, integer, text) from public, anon;
grant execute on function public.set_lapsed_after_months(uuid, integer, text) to authenticated;

-- The export audit knows the two new reports.
create or replace function public.record_report_export(p_organization_id uuid, p_facility_id uuid, p_report text, p_from date, p_to date,
  p_format text, p_rows integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if p_report is null or p_report not in ('patients', 'volume', 'consultations', 'laboratory', 'money', 'revenue', 'expenses',
                                          'outstanding', 'inventory')
     or p_format is null or p_format not in ('xlsx', 'pdf') or p_rows is null or p_rows < 0 or p_rows > 100000 then
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.require_permission(p_organization_id, 'data.export');
  if p_report = 'outstanding' then
    -- Balances owed are as of today: the period is not used.
    perform private.require_permission(p_organization_id, 'finance.reports.read');
    if p_facility_id is not null and not (exists (select 1 from public.facilities f
         where f.organization_id = p_organization_id and f.id = p_facility_id)
         and app.can_access_facility(p_organization_id, p_facility_id)) then
      raise exception 'NOT_FOUND';
    end if;
    p_from := null;
    p_to := null;
  else
    perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, p_report);
  end if;
  perform private.write_audit(p_organization_id, p_facility_id, 'report.export', 'organization', p_organization_id,
    jsonb_build_object('report', p_report, 'format', p_format, 'from', p_from, 'to', p_to, 'rows', p_rows));
  return jsonb_build_object('recorded', true);
end $$;
