-- The second sign-in factor becomes optional (ADR 0004; docs/feature-specs/01.05-optional-second-factor.md).
-- Before: every sensitive permission and privileged role counted only in a session confirmed with an authenticator
-- code ("aal2"), so every owner and administrator had to set an app up before using QlinicPal.
-- Now the code is asked for:
--   1. people who turned the authenticator app on for their own account (a verified factor): from then on their
--      sensitive permissions need the code, so a stolen password alone is not enough;
--   2. everyone holding a sensitive permission in a clinic whose owner switched on "Require the authenticator app".
-- Everything else is unchanged: the same 11 sensitive permissions and 4 privileged roles, checked in the database.

alter table public.organizations add column require_second_factor boolean not null default false;

-- Whether this person, in this clinic, must confirm sensitive actions with an authenticator code.
create function app.second_factor_needed(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select o.require_second_factor from public.organizations o where o.id = p_org), false)
      or exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified');
$$;
revoke execute on function app.second_factor_needed(uuid) from public;
grant execute on function app.second_factor_needed(uuid) to authenticated;

create or replace function app.has_permission(p_org uuid, p_permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.key = rp.permission_key
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
      and rp.permission_key = p_permission
      and (not p.requires_second_factor or app.session_has_second_factor() or not app.second_factor_needed(p_org))
  );
$$;

create or replace function app.has_role(p_org uuid, p_role_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.roles r on r.id = mr.role_id
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
      and r.key = p_role_key and r.organization_id is null
      and (r.key not in ('owner', 'clinic_admin', 'discount_approver', 'refund_approver')
           or app.session_has_second_factor() or not app.second_factor_needed(p_org))
  );
$$;

-- Settings: switch "Require the authenticator app" on or off for the clinic.
create function public.update_security_settings(
  p_organization_id uuid, p_row_version integer, p_require_second_factor boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'require', p_require_second_factor);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_security_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_require_second_factor is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.require_second_factor <> p_require_second_factor then
    update public.organizations o set require_second_factor = p_require_second_factor, updated_at = now(),
        row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.security_settings', 'organization', p_organization_id,
      jsonb_build_object('require_second_factor', p_require_second_factor));
  end if;
  v_response := jsonb_build_object('require_second_factor', v_org.require_second_factor, 'row_version', v_org.row_version);
  perform private.idempotency_store('update_security_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.update_security_settings(uuid, integer, boolean, text) from public, anon;
grant execute on function public.update_security_settings(uuid, integer, boolean, text) to authenticated;
