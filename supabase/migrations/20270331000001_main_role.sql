-- 09.15 Home, part 3 (docs/feature-specs/09.15-home.md): the main role of someone with several roles.
-- It only decides what comes first on Home. No permission check reads it: what a person may do still comes from all their roles.

-- The key of one of the person's roles; null: the usual order (doctor first). Not a foreign key to membership_roles, whose rows are
-- all replaced each time the roles are edited; a main role the person no longer holds is ignored by the app.
-- "if not exists": after the rollback, which keeps the column, this runs again.
alter table public.memberships add column if not exists main_role_key text
  constraint memberships_main_role_key_format check (main_role_key ~ '^[a-z][a-z0-9_]{0,59}$');
comment on column public.memberships.main_role_key is
  'Main role: the order on Home only, never a permission. Null: the usual order. Ignored when the person no longer holds it.';

-- 01.08: set (or clear, with null) the main role of a staff member.
create or replace function public.set_member_main_role(
  p_organization_id uuid, p_membership_id uuid, p_role_key text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'membership', p_membership_id, 'main_role', p_role_key);
  v_existing jsonb;
  v_old text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_member_main_role', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  select m.main_role_key into v_old from public.memberships m
    where m.id = p_membership_id and m.organization_id = p_organization_id and m.status <> 'removed' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  -- One of the roles the person holds, never another.
  if p_role_key is not null and not exists (
    select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
    where mr.membership_id = p_membership_id and mr.organization_id = p_organization_id and r.key = p_role_key
  ) then
    raise exception 'UNKNOWN_ROLE';
  end if;

  if v_old is distinct from p_role_key then
    update public.memberships set main_role_key = p_role_key, updated_at = now(), row_version = row_version + 1
      where id = p_membership_id;
    perform private.write_audit(p_organization_id, null, 'membership.main_role_change', 'membership', p_membership_id,
      jsonb_build_object('from', v_old, 'to', p_role_key));
  end if;

  v_response := jsonb_build_object('membership_id', p_membership_id, 'main_role', p_role_key);
  perform private.idempotency_store('set_member_main_role', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.set_member_main_role from public, anon;
grant execute on function public.set_member_main_role to authenticated;
