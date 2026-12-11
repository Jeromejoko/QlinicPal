-- Today screen (UX restructure, Today layout): each number with yesterday's figure up to the same local time.
-- Spec: docs/feature-specs/ux-restructure.md ("Today layout"). Read-only. Needs human review (what each role may see).
-- Counts and sums only: no patient names, no medical content. Each figure is given only to the roles that already see it
-- on dashboard_summary, or that record it themselves; money is the whole site's only with finance.reports.read, and
-- otherwise only what the person received themselves.
--
-- "today" counts the site's local day so far; "yesterday" counts the day before up to the same local time, so the
-- comparison is fair at 10:00 as at 17:00. "appointments" compares whole days (they are booked ahead).

create function public.today_trends(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_result jsonb := '{}'::jsonb;
  v_front boolean;
  v_manager boolean;
  v_lab boolean;
begin
  if not exists (select 1 from public.memberships m
                 where m.organization_id = p_organization_id and m.user_id = v_user and m.status = 'active') then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_facility_id is not null and not (exists (select 1 from public.facilities f
       where f.organization_id = p_organization_id and f.id = p_facility_id)
       and app.can_access_facility(p_organization_id, p_facility_id)) then
    raise exception 'NOT_FOUND';
  end if;

  v_front := app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'queue.manage')
             or app.has_permission(p_organization_id, 'appointment.manage');
  v_manager := app.has_permission(p_organization_id, 'reports.operational.read')
               and app.has_permission(p_organization_id, 'clinic.settings.manage');
  v_lab := app.has_permission(p_organization_id, 'lab.worklist.read');

  if v_front or v_manager then
    v_result := v_result || jsonb_build_object(
      'visits', (select jsonb_build_object(
          'today', count(*) filter (where (v.checked_in_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (v.checked_in_at at time zone f.timezone)::date = s.today - 1
                                          and (v.checked_in_at at time zone f.timezone) <= s.now_local - interval '1 day'))
        from public.visits v join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
        join public.facilities f on f.id = v.facility_id
        where v.organization_id = p_organization_id and v.status <> 'cancelled' and v.checked_in_at > now() - interval '3 days'),
      'new_patients', (select jsonb_build_object(
          'today', count(*) filter (where (p.created_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (p.created_at at time zone f.timezone)::date = s.today - 1
                                          and (p.created_at at time zone f.timezone) <= s.now_local - interval '1 day'))
        from public.patients p join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = p.registered_facility_id
        join public.facilities f on f.id = p.registered_facility_id
        where p.organization_id = p_organization_id and p.created_at > now() - interval '3 days'),
      'appointments', (select jsonb_build_object(
          'today', count(*) filter (where (a.starts_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (a.starts_at at time zone f.timezone)::date = s.today - 1))
        from public.appointments a join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = a.facility_id
        join public.facilities f on f.id = a.facility_id
        where a.organization_id = p_organization_id and a.status <> 'cancelled'
          and a.starts_at between now() - interval '3 days' and now() + interval '2 days'),
      'no_shows', (select jsonb_build_object(
          'today', count(*) filter (where (a.starts_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (a.starts_at at time zone f.timezone)::date = s.today - 1
                                          and (a.starts_at at time zone f.timezone) <= s.now_local - interval '1 day'))
        from public.appointments a join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = a.facility_id
        join public.facilities f on f.id = a.facility_id
        where a.organization_id = p_organization_id and a.status = 'no_show'
          and a.starts_at between now() - interval '3 days' and now() + interval '2 days'));
  end if;

  if app.has_permission(p_organization_id, 'triage.record') then
    v_result := v_result || jsonb_build_object('vitals', (select jsonb_build_object(
        'today', count(*) filter (where (g.recorded_at at time zone f.timezone)::date = s.today),
        'yesterday', count(*) filter (where (g.recorded_at at time zone f.timezone)::date = s.today - 1
                                        and (g.recorded_at at time zone f.timezone) <= s.now_local - interval '1 day'))
      from public.vital_signs g join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = g.facility_id
      join public.facilities f on f.id = g.facility_id
      where g.organization_id = p_organization_id and g.struck_at is null and g.recorded_at > now() - interval '3 days'));
  end if;

  if v_lab or v_manager then
    v_result := v_result || jsonb_build_object(
      'lab_tests', (select jsonb_build_object(
          'today', count(*) filter (where (it.created_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (it.created_at at time zone f.timezone)::date = s.today - 1
                                          and (it.created_at at time zone f.timezone) <= s.now_local - interval '1 day'))
        from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id
        join public.facilities f on f.id = o.facility_id
        where o.organization_id = p_organization_id and it.status <> 'cancelled' and it.created_at > now() - interval '3 days'),
      'lab_validated', (select jsonb_build_object(
          'today', count(*) filter (where (it.validated_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (it.validated_at at time zone f.timezone)::date = s.today - 1
                                          and (it.validated_at at time zone f.timezone) <= s.now_local - interval '1 day'))
        from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id
        join public.facilities f on f.id = o.facility_id
        where o.organization_id = p_organization_id and it.validated_at > now() - interval '3 days'));
  end if;

  -- Money received (receipts, before any later reversal): the whole site's with finance.reports.read, else only the
  -- receipts the person took themselves.
  if app.has_permission(p_organization_id, 'finance.reports.read') or app.has_permission(p_organization_id, 'payment.record') then
    v_result := v_result || (select jsonb_build_object(
        'money_scope', case when app.has_permission(p_organization_id, 'finance.reports.read') then 'site' else 'mine' end,
        'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
        'received', jsonb_build_object(
          'today', coalesce(sum(r.total_minor) filter (where (r.received_at at time zone f.timezone)::date = s.today), 0),
          'yesterday', coalesce(sum(r.total_minor) filter (where (r.received_at at time zone f.timezone)::date = s.today - 1
                                  and (r.received_at at time zone f.timezone) <= s.now_local - interval '1 day'), 0)),
        'payments', jsonb_build_object(
          'today', count(*) filter (where (r.received_at at time zone f.timezone)::date = s.today),
          'yesterday', count(*) filter (where (r.received_at at time zone f.timezone)::date = s.today - 1
                                          and (r.received_at at time zone f.timezone) <= s.now_local - interval '1 day')))
      from public.receipts r join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = r.facility_id
      join public.facilities f on f.id = r.facility_id
      where r.organization_id = p_organization_id and r.received_at > now() - interval '3 days'
        and (app.has_permission(p_organization_id, 'finance.reports.read') or r.received_by = v_user));
  end if;

  return v_result;
end $$;

revoke execute on function public.today_trends from public, anon;
grant execute on function public.today_trends to authenticated;
