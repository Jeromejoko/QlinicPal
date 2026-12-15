-- Today v2 (docs/feature-specs/today-v2.md): one read command for the Today page of one site.
-- Returns only the sections the person may see: number tiles, today's patients (every visit of the site's day plus the
-- appointments still expected) and today's activity read from the events already written (queue events, receipts,
-- validated lab results, dispensing). Counts, names, numbers and times only: no amounts per patient, no tests, no
-- medicines. Read-only, no audit (like dashboard_summary and list_queue).

-- Items below their minimum at one site (same rule as dashboard_summary).
create function private.site_stock_low(p_organization_id uuid, p_facility_id uuid, p_today date) returns integer
language sql stable set search_path = '' as $$
  select count(*)::integer from public.inventory_items i
  where i.organization_id = p_organization_id and not i.archived and i.min_level > 0
    and coalesce((select sum(m.quantity) from public.stock_movements m join public.stock_lots t on t.id = m.lot_id
                  where m.item_id = i.id and m.facility_id = p_facility_id
                    and (t.expiry_date is null or t.expiry_date >= p_today)), 0) < i.min_level;
$$;

create function public.today_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_membership uuid;
  v_site public.facilities;
  v_today date;
  v_now timestamptz := now();
  v_front boolean;
  v_clinician boolean;
  v_bills boolean;
  v_revenue boolean;
  v_lab boolean;
  v_lab_results boolean;
  v_pharmacy boolean;
  v_stock boolean;
  v_result jsonb;
begin
  select m.id into v_membership from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = v_user and m.status = 'active';
  if v_membership is null then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_site from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null;
  if not found or not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'NOT_FOUND'; end if;
  v_today := (v_now at time zone v_site.timezone)::date;

  v_front := app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'queue.manage')
             or app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.assign');
  v_clinician := app.has_permission(p_organization_id, 'clinical.write');
  v_bills := app.has_permission(p_organization_id, 'invoice.read');
  v_revenue := app.has_permission(p_organization_id, 'finance.reports.read');
  v_lab := app.has_permission(p_organization_id, 'lab.worklist.read');
  v_lab_results := v_lab or app.has_permission(p_organization_id, 'lab.result.read');
  v_pharmacy := app.has_permission(p_organization_id, 'pharmacy.dispense');
  v_stock := app.has_permission(p_organization_id, 'stock.read') or app.has_permission(p_organization_id, 'stock.movement.post');

  v_result := jsonb_build_object(
    'site', jsonb_build_object('id', v_site.id, 'name', v_site.name, 'timezone', v_site.timezone),
    'today', v_today, 'now', v_now);

  if v_front or v_clinician then
    v_result := v_result || jsonb_build_object(
      'patients', jsonb_build_object(
        'seen', (select count(*) from public.visits v where v.organization_id = p_organization_id and v.facility_id = p_facility_id
                   and v.ticket_date = v_today and v.status in ('in_care', 'clinically_closed')),
        'booked', (select count(*) from public.appointments a where a.organization_id = p_organization_id
                     and a.facility_id = p_facility_id and a.status <> 'cancelled'
                     and (a.starts_at at time zone v_site.timezone)::date = v_today)),
      'waiting', (select jsonb_build_object('count', count(*),
                    'longest_minutes', coalesce(floor(extract(epoch from v_now - min(v.checked_in_at)) / 60), 0)::integer)
                  from public.visits v where v.organization_id = p_organization_id and v.facility_id = p_facility_id
                    and v.ticket_date = v_today and v.status = 'checked_in'),
      -- Every visit of the day (finished ones included) and the appointments still expected. The page sorts by time.
      'list', coalesce((select jsonb_agg(r.j order by r.t, r.n) from (
          select coalesce(a.starts_at, v.checked_in_at) as t, v.ticket_number as n, jsonb_build_object(
            'kind', 'visit', 'id', v.id, 'visit_id', v.id, 'patient_id', p.id, 'family_name', p.family_name,
            'given_names', p.given_names, 'ticket', v.ticket_number, 'appointment_at', a.starts_at,
            'checked_in_at', v.checked_in_at, 'called_at', v.called_at, 'closed_at', v.closed_at, 'status', v.status,
            'waiting_for', v.waiting_for, 'urgent', v.priority = 'urgent', 'visit_type', v.visit_type,
            'mine', v.with_membership_id = v_membership or v.assigned_membership_id = v_membership,
            'lab_order_id', (select o.id from public.lab_orders o where o.visit_id = v.id
                               and exists (select 1 from public.lab_order_items it where it.order_id = o.id
                                             and it.status in ('requested', 'collected', 'resulted'))
                             order by o.created_at limit 1),
            'to_pay', private.visit_billing_state(v.id) in ('to_pay', 'partly_paid')) as j
          from public.visits v
          join public.patients p on p.id = v.patient_id
          left join public.appointments a on a.visit_id = v.id and a.organization_id = v.organization_id
          where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
            and v.status <> 'cancelled'
          union all
          select a.starts_at, null, jsonb_build_object(
            'kind', 'appointment', 'id', a.id, 'visit_id', null, 'patient_id', p.id, 'family_name', p.family_name,
            'given_names', p.given_names, 'ticket', null, 'appointment_at', a.starts_at, 'checked_in_at', null,
            'called_at', null, 'closed_at', null, 'status', 'expected', 'waiting_for', null, 'urgent', false,
            'visit_type', a.appointment_type, 'mine', a.membership_id = v_membership, 'lab_order_id', null, 'to_pay', false)
          from public.appointments a
          join public.patients p on p.id = a.patient_id
          where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
            and (a.starts_at at time zone v_site.timezone)::date = v_today) r), '[]'::jsonb));
  end if;

  if v_bills then
    v_result := v_result || jsonb_build_object('to_pay', (
      select jsonb_build_object('count', count(distinct i.visit_id), 'due_minor', coalesce(sum(i.total_minor - i.paid_minor), 0),
               'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id))
      from public.invoices i join public.visits v on v.id = i.visit_id
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
        and v.status <> 'cancelled' and i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor));
  end if;

  if v_revenue then
    v_result := v_result || jsonb_build_object('revenue', (
      select jsonb_build_object('total_minor', coalesce(sum(pm.amount_minor), 0),
               'cash_minor', coalesce(sum(pm.amount_minor) filter (where pm.method = 'cash'), 0),
               'mobile_minor', coalesce(sum(pm.amount_minor) filter (where pm.method = 'mobile_money'), 0),
               'other_minor', coalesce(sum(pm.amount_minor) filter (where pm.method not in ('cash', 'mobile_money')), 0),
               'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id))
      from public.receipts r join public.payments pm on pm.receipt_id = r.id
      where r.organization_id = p_organization_id and r.facility_id = p_facility_id
        and (r.received_at at time zone v_site.timezone)::date = v_today
        and not exists (select 1 from public.receipt_reversals rr where rr.receipt_id = r.id)));
  end if;

  -- A count only: managers see it too (like lab_tests_today in dashboard_summary).
  if v_lab or app.has_permission(p_organization_id, 'clinic.settings.manage') then
    v_result := v_result || jsonb_build_object('lab_pending', (
      select count(*) from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id
        and it.status in ('requested', 'collected', 'resulted')));
  end if;

  if v_pharmacy then
    v_result := v_result || jsonb_build_object('pharmacy', jsonb_build_object(
      'has_pharmacy', exists (select 1 from public.stock_locations l where l.organization_id = p_organization_id
                                and l.facility_id = p_facility_id and l.kind = 'pharmacy'),
      'to_dispense', jsonb_array_length(public.list_pharmacy_queue(p_organization_id, p_facility_id))));
  end if;

  if v_stock then
    v_result := v_result || jsonb_build_object('stock_low', private.site_stock_low(p_organization_id, p_facility_id, v_today));
  end if;

  -- Today's events at the site, newest first; each kind only for those who may see it.
  v_result := v_result || jsonb_build_object('activity', coalesce((select jsonb_agg(e.j order by e.at desc, e.k desc) from (
      select x.at, x.k, x.j from (
        select q.occurred_at as at, q.id::text as k, jsonb_build_object('at', q.occurred_at, 'kind', q.event,
                 'family_name', p.family_name, 'given_names', p.given_names, 'ticket', v.ticket_number) as j
        from public.queue_events q join public.visits v on v.id = q.visit_id join public.patients p on p.id = v.patient_id
        where (v_front or v_clinician) and q.organization_id = p_organization_id and q.facility_id = p_facility_id
          and q.event in ('checked_in', 'called', 'sent_to_doctor', 'closed', 'cancelled')
          and (q.occurred_at at time zone v_site.timezone)::date = v_today
        union all
        select r.received_at, r.id::text, jsonb_build_object('at', r.received_at, 'kind', 'paid',
                 'family_name', p.family_name, 'given_names', p.given_names, 'number', r.receipt_number)
        from public.receipts r join public.patients p on p.id = r.patient_id
        where v_bills and r.organization_id = p_organization_id and r.facility_id = p_facility_id
          and (r.received_at at time zone v_site.timezone)::date = v_today
        union all
        select max(it.validated_at), o.id::text, jsonb_build_object('at', max(it.validated_at), 'kind', 'lab_validated',
                 'family_name', p.family_name, 'given_names', p.given_names, 'number', o.order_number)
        from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
        join public.patients p on p.id = o.patient_id
        where v_lab_results and o.organization_id = p_organization_id and o.facility_id = p_facility_id
          and it.validated_at is not null and (it.validated_at at time zone v_site.timezone)::date = v_today
        group by o.id, o.order_number, p.family_name, p.given_names
        union all
        select d.dispensed_at, d.id::text, jsonb_build_object('at', d.dispensed_at, 'kind', 'dispensed',
                 'family_name', p.family_name, 'given_names', p.given_names)
        from public.dispensations d join public.patients p on p.id = d.patient_id
        where v_pharmacy and d.organization_id = p_organization_id and d.facility_id = p_facility_id
          and (d.dispensed_at at time zone v_site.timezone)::date = v_today) x
      order by x.at desc, x.k desc limit 30) e), '[]'::jsonb));

  return v_result;
end $$;

revoke execute on function private.site_stock_low from public;
revoke execute on function public.today_board from public, anon;
grant execute on function public.today_board to authenticated;
