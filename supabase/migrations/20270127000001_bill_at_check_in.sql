-- Backlog 14 Dec 2026, task 8: the bill starts at check-in.
-- Spec: docs/feature-specs/backlog-2026-12-14-task08-bill-at-check-in.md
-- Needs human review: billing logic, a new table (RLS default deny), a trigger on visits.
--
-- Each clinic chooses, per type of visit (consultation, follow-up, emergency, procedure), which service of its price list
-- is billed when a patient is checked in. Checking in then opens the visit's draft bill with that line, as lab tests
-- (20261228000001) and given medicines (20270119000001) already add theirs. "Lab only" visits have no line of their own:
-- the tests are the bill. With no service chosen for the type, an archived service, or no price in the clinic's
-- currency, nothing is added and the cashier adds lines as before. Nothing waits for payment here: urgent patients are
-- never held (D12 is unchanged).

create table public.visit_type_services (
  organization_id uuid not null references public.organizations (id),
  visit_type text not null check (visit_type in ('consultation', 'follow_up', 'emergency', 'procedure')),
  service_id uuid not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  primary key (organization_id, visit_type),
  foreign key (organization_id, service_id) references public.services (organization_id, id)
);
alter table public.visit_type_services enable row level security;
-- No browser access: read and change through the commands below.
revoke all on public.visit_type_services from anon, authenticated;

-- What each type of visit bills at check-in. Every member reads it, like the price list.
create function public.list_visit_type_services(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('visit_type', m.visit_type, 'service_id', m.service_id)
                                    order by m.visit_type)
                   from public.visit_type_services m where m.organization_id = p_organization_id), '[]'::jsonb);
end $$;

-- Choose (or clear, with a null service) the service billed at check-in for a type of visit.
create function public.set_visit_type_service(
  p_organization_id uuid, p_visit_type text, p_service_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'type', p_visit_type, 'service', p_service_id);
  v_existing jsonb;
  v_service public.services;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_visit_type_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'service.catalog.manage');
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if p_service_id is null then
    delete from public.visit_type_services m where m.organization_id = p_organization_id and m.visit_type = p_visit_type;
  else
    select * into v_service from public.services s where s.organization_id = p_organization_id and s.id = p_service_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_service.archived_at is not null then raise exception 'SERVICE_ARCHIVED'; end if;
    insert into public.visit_type_services (organization_id, visit_type, service_id, updated_by)
      values (p_organization_id, p_visit_type, p_service_id, v_user)
      on conflict (organization_id, visit_type)
        do update set service_id = excluded.service_id, updated_at = now(), updated_by = excluded.updated_by;
  end if;
  perform private.write_audit(p_organization_id, null, 'billing.check_in_service_set', 'organization', p_organization_id,
    jsonb_build_object('visit_type', p_visit_type, 'service_id', p_service_id));
  v_response := public.list_visit_type_services(p_organization_id);
  perform private.idempotency_store('set_visit_type_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- After a visit is created (check_in_patient, also used by check_in_appointment): its first bill line.
create function private.bill_visit_at_check_in() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_service public.services;
  v_price public.service_prices;
  v_currency text;
  v_invoice uuid;
begin
  select s.* into v_service from public.visit_type_services m
    join public.services s on s.organization_id = m.organization_id and s.id = m.service_id
    where m.organization_id = new.organization_id and m.visit_type = new.visit_type and s.archived_at is null;
  if not found then return null; end if;
  select o.default_currency into v_currency from public.organizations o where o.id = new.organization_id;
  v_price := private.current_price(v_service.id);
  if v_price.id is null or v_price.currency <> v_currency then return null; end if;

  -- A new visit has no bill yet: open its draft.
  insert into public.invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by)
    values (new.organization_id, new.facility_id, new.id, new.patient_id, v_currency, new.created_by)
    returning id into v_invoice;
  perform private.write_audit(new.organization_id, new.facility_id, 'invoice.create', 'invoice', v_invoice,
    jsonb_build_object('visit_ticket', new.ticket_number, 'source', 'check_in'));
  insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
      line_total_minor, added_by)
    values (new.organization_id, v_invoice, v_service.id, v_service.name, v_price.amount_minor, 1, v_price.amount_minor,
            new.created_by);
  update public.invoices i set total_minor = v_price.amount_minor, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice;
  perform private.write_audit(new.organization_id, new.facility_id, 'invoice.item_add', 'invoice', v_invoice,
    jsonb_build_object('category', v_service.category, 'quantity', 1, 'line_total_minor', v_price.amount_minor,
                       'source', 'check_in'));
  return null;
end $$;

create trigger visits_bill_at_check_in after insert on public.visits
  for each row execute function private.bill_visit_at_check_in();

revoke execute on function public.list_visit_type_services(uuid), public.set_visit_type_service(uuid, text, uuid, text)
  from public, anon;
grant execute on function public.list_visit_type_services(uuid), public.set_visit_type_service(uuid, text, uuid, text)
  to authenticated;
revoke execute on function private.bill_visit_at_check_in() from public, anon, authenticated;
