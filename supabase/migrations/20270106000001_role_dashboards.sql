-- Group 21: role dashboards (09.01-09.05). Spec: docs/feature-specs/09.01-09.05-role-dashboards.md.
-- Read-only. Needs human review (what each role may see). Counts only: no patient names, no medical content.
-- The financial section reuses finance_statement, accounts_receivable and accounts_payable from the page.

-- The sites counted for the caller, each with its own today, first day of the month and local time.
create function private.dashboard_sites(p_organization_id uuid, p_facility_id uuid)
returns table (id uuid, today date, month_start date, now_local timestamp)
language sql stable set search_path = '' as $$
  select f.id, (now() at time zone f.timezone)::date, date_trunc('month', now() at time zone f.timezone)::date,
         now() at time zone f.timezone
  from public.facilities f
  where f.organization_id = p_organization_id and (p_facility_id is null or f.id = p_facility_id)
    and app.can_access_facility(p_organization_id, f.id);
$$;

create function public.dashboard_summary(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_membership uuid;
  v_result jsonb := '{}'::jsonb;
begin
  select m.id into v_membership from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = v_user and m.status = 'active';
  if v_membership is null then raise exception 'PERMISSION_DENIED'; end if;
  if p_facility_id is not null and not (exists (select 1 from public.facilities f
       where f.organization_id = p_organization_id and f.id = p_facility_id)
       and app.can_access_facility(p_organization_id, p_facility_id)) then
    raise exception 'NOT_FOUND';
  end if;

  if app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'queue.manage')
     or app.has_permission(p_organization_id, 'appointment.manage') then
    v_result := v_result || jsonb_build_object('reception', (
      select jsonb_build_object(
        'waiting_triage', count(*) filter (where v.status = 'checked_in' and v.waiting_for = 'triage'),
        'waiting_doctor', count(*) filter (where v.status = 'checked_in' and v.waiting_for = 'doctor'),
        'in_care', count(*) filter (where v.status = 'in_care'),
        'done', count(*) filter (where v.status = 'clinically_closed'),
        'cancelled', count(*) filter (where v.status = 'cancelled'),
        'urgent_waiting', count(*) filter (where v.status = 'checked_in' and v.priority = 'urgent'),
        'appointments', (select jsonb_build_object(
            'to_come', count(*) filter (where a.status = 'booked' and (a.starts_at at time zone f.timezone) >= s.now_local),
            'late', count(*) filter (where a.status = 'booked' and (a.starts_at at time zone f.timezone) < s.now_local),
            'arrived', count(*) filter (where a.status = 'checked_in'),
            'no_show', count(*) filter (where a.status = 'no_show'),
            'cancelled', count(*) filter (where a.status = 'cancelled'))
          from public.appointments a join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = a.facility_id
          join public.facilities f on f.id = a.facility_id
          where a.organization_id = p_organization_id and (a.starts_at at time zone f.timezone)::date = s.today),
        'new_patients', (select count(*) from public.patients p join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = p.registered_facility_id
          join public.facilities f on f.id = p.registered_facility_id
          where p.organization_id = p_organization_id and (p.created_at at time zone f.timezone)::date = s.today))
      from public.visits v join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
      where v.organization_id = p_organization_id and v.ticket_date = s.today));
  end if;

  if app.has_permission(p_organization_id, 'clinical.write') then
    v_result := v_result || jsonb_build_object('clinical', jsonb_build_object(
      'my_in_care', (select count(*) from public.visits v join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
        where v.organization_id = p_organization_id and v.status = 'in_care' and v.with_membership_id = v_membership),
      'waiting_doctor', (select count(*) from public.visits v join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
        where v.organization_id = p_organization_id and v.ticket_date = s.today and v.status = 'checked_in'
          and v.waiting_for = 'doctor'),
      'my_unsigned_notes', (select count(*) from public.clinical_notes n join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = n.facility_id
        where n.organization_id = p_organization_id and n.author_user_id = v_user and n.status in ('draft', 'amending')),
      'my_lab_open', (select count(*) from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id
        where o.organization_id = p_organization_id and o.requested_by = v_user
          and it.status in ('requested', 'collected', 'resulted')),
      'my_lab_ready', (select count(*) from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id
        where o.organization_id = p_organization_id and o.requested_by = v_user
          and it.validated_at > now() - interval '24 hours')));
  end if;

  if app.has_permission(p_organization_id, 'lab.worklist.read') then
    v_result := v_result || jsonb_build_object('lab', (
      select jsonb_build_object(
        'waiting_sample', count(*) filter (where it.status = 'requested'),
        'waiting_result', count(*) filter (where it.status = 'collected'),
        'waiting_validation', count(*) filter (where it.status = 'resulted'),
        'urgent_open', count(*) filter (where o.urgent and it.status in ('requested', 'collected', 'resulted')),
        'validated_today', count(*) filter (where (it.validated_at at time zone f.timezone)::date = s.today),
        'turnaround_minutes', round(extract(epoch from avg(it.validated_at - it.created_at)
          filter (where (it.validated_at at time zone f.timezone)::date = s.today)) / 60))
      from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
      join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id join public.facilities f on f.id = o.facility_id
      where o.organization_id = p_organization_id
        and (it.status in ('requested', 'collected', 'resulted') or it.validated_at > now() - interval '2 days')));
  end if;

  if app.has_permission(p_organization_id, 'reports.operational.read')
     and app.has_permission(p_organization_id, 'clinic.settings.manage') then
    v_result := v_result || jsonb_build_object('management', jsonb_build_object(
      'visits_today', (select count(*) from public.visits v join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
        where v.organization_id = p_organization_id and v.ticket_date = s.today and v.status <> 'cancelled'),
      'visits_month', (select count(*) from public.visits v join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = v.facility_id
        where v.organization_id = p_organization_id and v.ticket_date >= s.month_start and v.status <> 'cancelled'),
      'patients_today', (select count(*) from public.patients p join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = p.registered_facility_id
        join public.facilities f on f.id = p.registered_facility_id
        where p.organization_id = p_organization_id and (p.created_at at time zone f.timezone)::date = s.today),
      'patients_month', (select count(*) from public.patients p join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = p.registered_facility_id
        join public.facilities f on f.id = p.registered_facility_id
        where p.organization_id = p_organization_id and (p.created_at at time zone f.timezone)::date >= s.month_start),
      'lab_tests_today', (select count(*) from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id join public.facilities f on f.id = o.facility_id
        where o.organization_id = p_organization_id and it.status <> 'cancelled'
          and (it.created_at at time zone f.timezone)::date = s.today),
      'lab_tests_month', (select count(*) from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = o.facility_id join public.facilities f on f.id = o.facility_id
        where o.organization_id = p_organization_id and it.status <> 'cancelled'
          and (it.created_at at time zone f.timezone)::date >= s.month_start),
      'no_shows_month', (select count(*) from public.appointments a join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = a.facility_id
        join public.facilities f on f.id = a.facility_id
        where a.organization_id = p_organization_id and a.status = 'no_show'
          and (a.starts_at at time zone f.timezone)::date >= s.month_start),
      'appointments_month', (select count(*) from public.appointments a join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = a.facility_id
        join public.facilities f on f.id = a.facility_id
        where a.organization_id = p_organization_id and a.status <> 'cancelled'
          and (a.starts_at at time zone f.timezone)::date between s.month_start and s.today),
      'stock', case when app.has_permission(p_organization_id, 'stock.read') then jsonb_build_object(
        'low', (select count(*) from public.inventory_items i join private.dashboard_sites(p_organization_id, p_facility_id) s on true
                where i.organization_id = p_organization_id and not i.archived and i.min_level > 0
                  and coalesce((select sum(m.quantity) from public.stock_movements m join public.stock_lots t on t.id = m.lot_id
                                where m.item_id = i.id and m.facility_id = s.id
                                  and (t.expiry_date is null or t.expiry_date >= s.today)), 0) < i.min_level),
        'expiring', (select count(*) from (select m.lot_id, m.location_id from public.stock_movements m
                       join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = m.facility_id join public.stock_lots t on t.id = m.lot_id
                       where m.organization_id = p_organization_id and t.expiry_date <= s.today + 30
                       group by m.lot_id, m.location_id having sum(m.quantity) > 0) x)) end));
  end if;

  -- What waits for this person's decision (never their own requests).
  v_result := v_result || jsonb_build_object('approvals', jsonb_strip_nulls(jsonb_build_object(
    'billing', case when app.has_permission(p_organization_id, 'discount.approve') or app.has_permission(p_organization_id, 'invoice.void')
                        or app.has_permission(p_organization_id, 'refund.issue') then
      (select count(*) from public.billing_adjustments b join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = b.facility_id
       where b.organization_id = p_organization_id and b.status = 'pending' and b.requested_by <> v_user
         and app.has_permission(p_organization_id, private.adjustment_permission(b.kind))) end,
    'expenses', case when app.has_permission(p_organization_id, 'expense.approve') then
      (select count(*) from public.expenses e join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = e.facility_id
       where e.organization_id = p_organization_id and e.status = 'pending' and e.requested_by <> v_user) end,
    'supplier_bills', case when app.has_permission(p_organization_id, 'expense.approve') then
      (select count(*) from public.supplier_bills b join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = b.facility_id
       where b.organization_id = p_organization_id and b.status = 'pending' and b.requested_by <> v_user) end,
    'stock_adjustments', case when app.has_permission(p_organization_id, 'stock.adjust.approve') then
      (select count(*) from public.stock_adjustments a join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = a.facility_id
       where a.organization_id = p_organization_id and a.status = 'pending' and a.requested_by <> v_user) end,
    'stock_counts', case when app.has_permission(p_organization_id, 'stock.adjust.approve') then
      (select count(*) from public.stock_counts c join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = c.facility_id
       where c.organization_id = p_organization_id and c.status = 'submitted' and c.submitted_by <> v_user) end,
    'cash_sessions', case when app.has_permission(p_organization_id, 'cash_session.reconcile') then
      (select count(*) from public.cash_sessions c join private.dashboard_sites(p_organization_id, p_facility_id) s on s.id = c.facility_id
       where c.organization_id = p_organization_id and c.status = 'closed' and c.cashier_id <> v_user) end)));

  return v_result || jsonb_build_object('sites', (select count(*) from private.dashboard_sites(p_organization_id, p_facility_id)));
end $$;

revoke execute on function public.dashboard_summary from public, anon;
revoke execute on function private.dashboard_sites from public;
grant execute on function public.dashboard_summary to authenticated;
