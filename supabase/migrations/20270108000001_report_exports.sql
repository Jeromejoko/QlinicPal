-- Group 23: PDF and Excel exports of the reports (09.14). Spec: docs/feature-specs/09.14-report-exports.md.
-- ADR 0001: files are made in the browser; the server checks the rights and audits each export first.
-- Needs human review (who may export). The audit holds the report, format, period, site and line count, never figures.

create function public.record_report_export(p_organization_id uuid, p_facility_id uuid, p_report text, p_from date, p_to date,
  p_format text, p_rows integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if p_report is null or p_report not in ('volume', 'consultations', 'laboratory', 'revenue', 'expenses', 'outstanding', 'inventory')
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

revoke execute on function public.record_report_export from public, anon;
grant execute on function public.record_report_export to authenticated;
