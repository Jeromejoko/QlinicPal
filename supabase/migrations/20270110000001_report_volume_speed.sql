-- Epic 10 (10.07): found by the volume test (tests/db/volume.test.ts). With a year of visits (18 000), the patient volume
-- report took 1.3 s, because each day or month of the period counted all the period's visits again. It now counts
-- every period in one pass. Same answer, same rights; only the "rows" part changes.

CREATE OR REPLACE FUNCTION public.report_patient_volume(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- Counted in one pass per period, not once per period (10.07: a year took over a second).
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('period', x.period,
        'visits', coalesce(a.visits, 0), 'new_patients', coalesce(b.n, 0), 'urgent', coalesce(a.urgent, 0),
        'cancelled', coalesce(a.cancelled, 0)) order by x.period), '[]'::jsonb)
      from periods x
      left join (select period, count(*) filter (where status <> 'cancelled') as visits,
                        count(*) filter (where status <> 'cancelled' and priority = 'urgent') as urgent,
                        count(*) filter (where status = 'cancelled') as cancelled
                 from v group by period) a on a.period = x.period
      left join (select period, count(*) as n from np group by period) b on b.period = x.period),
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
end $function$;
