-- 02.12 follow-up (TD-242, docs/feature-specs/02.12-import-reviewer-role.md): the Register import add-on role.
-- 1. New key patient.import_review: check photo rows of a register import and open their page images. Nothing else.
-- 2. New add-on role register_import (owner-only): patient.import_bulk, patient.import_review, patient.create, patient.read.
-- 3. Nurse and doctor get patient.import_review, so clinic admin + nurse/doctor keeps today's access.
-- 4. The import checks ask for patient.import_review instead of patient.documents.read. Opening a patient document
--    still needs patient.documents.read.

-- ===========================================================================
-- 1. Key and role
-- ===========================================================================
insert into public.permissions (key, category) values ('patient.import_review', 'patients');

insert into public.roles (organization_id, key, name_en, name_fr, is_system) values
  (null, 'register_import', 'Register import', 'Import des registres', true);
insert into public.role_permissions (role_id, permission_key)
  select r.id, k from public.roles r,
    unnest(array['patient.import_bulk', 'patient.import_review', 'patient.create', 'patient.read']) k
  where r.key = 'register_import' and r.organization_id is null;

insert into public.role_permissions (role_id, permission_key)
  select r.id, 'patient.import_review' from public.roles r
  where r.organization_id is null and r.key in ('nurse', 'doctor')
  on conflict do nothing;

-- Replaced from 20270210000001: the register import add-on is owner-only too.
create or replace function private.owner_only_roles() returns text[]
language sql immutable set search_path = '' as $$
  select array['owner', 'clinic_admin', 'discount_approver', 'refund_approver', 'lab_payments', 'lab_prices',
               'register_import'];
$$;

-- ===========================================================================
-- 2. Import checks (replaced from 20270227000001; only the key changes)
-- ===========================================================================
-- People who may review photo rows and open page images: importers who may also review imports.
create or replace function private.require_import_reviewer(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_bulk_importer(p_organization_id);
  perform private.require_permission(p_organization_id, 'patient.import_review');
end $$;

-- May the signed-in person read this page image now? Only right after opening it: as a reviewer
-- (open_import_page), or as a patient document it became (open_patient_document). For 10 minutes.
create or replace function app.can_read_import_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (app.has_permission(f.organization_id, 'patient.import_bulk')
            and app.has_permission(f.organization_id, 'patient.import_review')
            and exists (select 1 from public.audit_events a
                        where a.organization_id = f.organization_id and a.entity_type = 'import_page'
                          and a.entity_id = f.page_id and a.action = 'import.page_open'
                          and a.actor_user_id = auth.uid() and a.occurred_at > now() - interval '10 minutes'))
        or (app.has_permission(f.organization_id, 'patient.documents.read')
            and exists (select 1 from public.patient_documents d
                        join public.audit_events a on a.organization_id = d.organization_id
                          and a.entity_type = 'patient_document' and a.entity_id = d.id
                          and a.action = 'patient.document_open' and a.actor_user_id = auth.uid()
                          and a.occurred_at > now() - interval '10 minutes'
                        where d.organization_id = f.organization_id and d.storage_path = p_name and d.removed_at is null))
    from app.import_file(p_name) f), false);
$$;

-- The import screen: the clinic's AI setting, what this person may do, and the batches (newest first, at most 100).
create or replace function public.list_import_batches(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org public.organizations;
begin
  perform private.require_user();
  perform private.require_bulk_importer(p_organization_id);
  select * into v_org from public.organizations o where o.id = p_organization_id;
  return jsonb_build_object('ai_enabled', v_org.import_ai_enabled, 'threshold', v_org.import_ai_threshold,
    'ai_enabled_at', v_org.import_ai_enabled_at,
    'ai_enabled_by', (select pr.full_name from public.profiles pr where pr.id = v_org.import_ai_enabled_by),
    'can_review', app.has_permission(p_organization_id, 'patient.import_review'),
    'can_set_ai', app.has_permission(p_organization_id, 'clinic.settings.manage') and app.has_role(p_organization_id, 'owner'),
    'batches', coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
        select private.import_batch_json(b) as j, b.created_at from public.import_batches b
        where b.organization_id = p_organization_id and app.can_access_facility(p_organization_id, b.facility_id)
        order by b.created_at desc limit 100) x), '[]'::jsonb));
end $$;

-- One batch with its pages and rows. The rows' content: importers for a spreadsheet; reviewers for photos.
create or replace function public.get_import_batch(p_organization_id uuid, p_batch_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_batch public.import_batches;
  v_with boolean;
begin
  perform private.require_user();
  perform private.require_bulk_importer(p_organization_id);
  select * into v_batch from public.import_batches b where b.organization_id = p_organization_id and b.id = p_batch_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_batch.facility_id);
  v_with := v_batch.kind = 'spreadsheet' or app.has_permission(p_organization_id, 'patient.import_review');
  return private.import_batch_json(v_batch) || jsonb_build_object(
    'with_rows', v_with,
    'ai_enabled', (select o.import_ai_enabled from public.organizations o where o.id = p_organization_id),
    'threshold', (select o.import_ai_threshold from public.organizations o where o.id = p_organization_id),
    'pages', coalesce((select jsonb_agg(private.import_page_json(pg) order by pg.position)
                       from public.import_pages pg where pg.batch_id = p_batch_id), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(private.import_row_json(r, v_with) order by r.line_no)
                      from public.import_batch_rows r where r.batch_id = p_batch_id), '[]'::jsonb));
end $$;
