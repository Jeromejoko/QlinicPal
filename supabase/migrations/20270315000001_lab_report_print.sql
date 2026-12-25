-- UAT batch 3, part B (docs/feature-specs/uat-batch3-printed-documents.md): the printed lab report.
--
-- UAT-53: get_lab_report also says
--   * `language`: the patient's own language (fr or en), else the clinic's; the whole report is printed in it;
--   * `choice_normals`: for each confirmed test, the normal answers of its choice results (e.g. Goutte épaisse:
--     "Négatif"), so every line that has normal values shows them. Choice answers are not copied with the result,
--     so these come from the test as it is today (TD-283); number ranges and units still come from the result.
-- Nothing else changes: who may read it, the audit event and the other fields are as in 20261230000001.

create or replace function public.get_lab_report(p_organization_id uuid, p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_report jsonb;
begin
  perform private.require_user();
  if not private.can_read_lab_results(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_order.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select private.lab_order_reader_json(o.id) || private.lab_patient_json(o.patient_id) || jsonb_build_object(
      'clinic', jsonb_build_object('name', g.name),
      'site', jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone),
      'pending', coalesce((select jsonb_agg(it.test_name order by it.created_at, it.id) from public.lab_order_items it
                           where it.order_id = o.id and it.validated_version = 0 and it.status <> 'cancelled'), '[]'::jsonb),
      'language', coalesce(p.preferred_language, left(g.default_locale, 2)),
      'choice_normals', coalesce((
        select jsonb_object_agg(it.id, n.normals)
        from public.lab_order_items it
        join public.lab_tests t on t.id = it.test_id
        cross join lateral (
          select jsonb_object_agg(pp ->> 'key', coalesce((
                   select jsonb_agg(c order by ord) from jsonb_array_elements_text(pp -> 'choices') with ordinality x(c, ord)
                   where not coalesce(pp -> 'abnormal', '[]'::jsonb) ? c), '[]'::jsonb)) as normals
          from jsonb_array_elements(t.parameters) pp
          where pp ->> 'kind' = 'choice') n
        where it.order_id = o.id and it.validated_version > 0 and it.status <> 'cancelled' and n.normals is not null),
        '{}'::jsonb))
    into v_report
    from public.lab_orders o
    join public.facilities f on f.id = o.facility_id
    join public.organizations g on g.id = o.organization_id
    join public.patients p on p.id = o.patient_id
    where o.id = v_order.id;
  perform private.lab_order_audit(v_order, 'patient.lab_report',
    jsonb_build_object('tests', jsonb_array_length(v_report -> 'results')));
  return v_report;
end $$;
