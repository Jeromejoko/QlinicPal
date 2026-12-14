-- Backlog 14 Dec 2026, task 23: the roles grid (who can do what), applied to the built-in roles.
-- Spec: docs/feature-specs/backlog-2026-12-14-task23-roles.md
--
-- The grid is shown read-only in Settings → Staff → Roles. This brings the built-in roles in line with it:
--   * Clinic admin: register, book and check in patients (✓), bills read-only (👁), stock read-only (👁).
--   * Inventory officer: no medicine prices and no giving out medicines (✗).
--   * Nurse: no giving out medicines (✗); nurses still record stock use.
--   * Reception and lab: no reports (✗). Their Today page is unchanged.
-- Not changed: the owner still has no access to medical notes, prescriptions, lab results or vital signs unless also
-- given Doctor, Nurse or Lab technician (ADR 0006); the grid's owner 👁 is waiting for the product owner's decision.

insert into public.role_permissions (role_id, permission_key)
  select r.id, k from public.roles r
  cross join unnest(array['patient.read', 'patient.create', 'patient.update', 'patient.documents.upload', 'appointment.manage',
                          'visit.checkin', 'visit.assign', 'queue.manage', 'invoice.read', 'stock.read']) as k
  where r.organization_id is null and r.key = 'clinic_admin'
  on conflict do nothing;

delete from public.role_permissions rp using public.roles r
  where rp.role_id = r.id and r.organization_id is null
    and ((r.key = 'inventory_officer' and rp.permission_key in ('medicine.price.manage', 'pharmacy.dispense'))
         or (r.key = 'nurse' and rp.permission_key = 'pharmacy.dispense'));

-- Reports: reception's attendance report and the lab's laboratory report are no longer offered (grid: Reports ✗).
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
    -- Doctors: their own consultations. Stock keepers: the stock report.
    if p_report = 'consultations' and app.has_permission(p_organization_id, 'clinical.write') then return 'own'; end if;
    if p_report = 'inventory' and app.has_permission(p_organization_id, 'procurement.manage') then return 'all'; end if;
  end if;
  raise exception 'PERMISSION_DENIED';
end $$;
