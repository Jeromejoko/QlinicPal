-- QlinicPal: staff invitations (feature 01.07)
-- Spec: docs/feature-specs/01.07-staff-invitations.md
-- An invited person has a membership with status 'invited': no permissions until they accept.

-- ---------------------------------------------------------------------------
-- Read rules: a person may see their own memberships (any status), the clinics that invited them,
-- and the roles offered. Permissions still require an ACTIVE membership (app.has_permission).
-- ---------------------------------------------------------------------------
create function app.has_invitation(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'invited'
  );
$$;
revoke execute on function app.has_invitation from public;
grant execute on function app.has_invitation to authenticated;

create policy memberships_select_own on public.memberships for select to authenticated
  using (user_id = auth.uid());
create policy organizations_select_invited on public.organizations for select to authenticated
  using (app.has_invitation(id));
create policy membership_roles_select_own on public.membership_roles for select to authenticated
  using (exists (select 1 from public.memberships m where m.id = membership_id and m.user_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Shared checks for inviting (same rules as add_staff_member, docs/04-Roles-and-Permissions.md §4)
-- ---------------------------------------------------------------------------
create function private.check_invite(p_org uuid, p_role_keys text[]) returns uuid[]
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_permission(p_org, 'staff.manage');
  if not app.has_role(p_org, 'owner') and p_role_keys && array['owner', 'clinic_admin'] then
    raise exception 'OWNER_ONLY';
  end if;
  return private.resolve_roles(p_org, p_role_keys);
end $$;
revoke execute on function private.check_invite from public;

-- Called by the invite server function BEFORE it creates a sign-in account, so that a person
-- without permission can never cause accounts to be created. Raises on refusal.
create function public.can_invite_staff(p_organization_id uuid, p_role_keys text[]) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.check_invite(p_organization_id, p_role_keys);
  return true;
end $$;

-- Only the server function (service role) may look up an account by email.
create function public.lookup_user_id_by_email(p_email text) returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u where lower(u.email) = lower(btrim(p_email)) limit 1;
$$;

-- 01.07: invite a person (whose sign-in account exists) to join the clinic with roles.
create function public.invite_staff_member(
  p_organization_id uuid,
  p_user_id uuid,
  p_role_keys text[],
  p_idempotency_key text,
  p_job_title text default null,
  p_professional_reg_no text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'user', p_user_id, 'roles', p_role_keys,
                       'job_title', p_job_title, 'reg_no', p_professional_reg_no);
  v_existing jsonb := private.idempotency_lookup('invite_staff_member', p_idempotency_key, v_request);
  v_role_ids uuid[];
  v_membership uuid;
  v_status text;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  v_role_ids := private.check_invite(p_organization_id, p_role_keys);
  if p_user_id = v_user then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'USER_NOT_FOUND'; end if;

  select id, status into v_membership, v_status from public.memberships
    where organization_id = p_organization_id and user_id = p_user_id for update;
  if v_status = 'invited' then raise exception 'ALREADY_INVITED'; end if;
  if v_status in ('active', 'suspended') then raise exception 'ALREADY_A_MEMBER'; end if;

  if v_status = 'removed' then
    -- A former member is invited back: same membership, fresh roles.
    update public.memberships
      set status = 'invited', job_title = p_job_title, professional_reg_no = p_professional_reg_no,
          invited_by = v_user, removed_at = null, activated_at = null,
          updated_at = now(), row_version = row_version + 1
      where id = v_membership;
    delete from public.membership_roles where membership_id = v_membership;
  else
    insert into public.memberships (organization_id, user_id, status, job_title, professional_reg_no, invited_by)
      values (p_organization_id, p_user_id, 'invited', p_job_title, p_professional_reg_no, v_user)
      returning id into v_membership;
  end if;
  insert into public.membership_roles (organization_id, membership_id, role_id, granted_by)
    select p_organization_id, v_membership, unnest(v_role_ids), v_user;

  perform private.write_audit(p_organization_id, null, 'membership.invite', 'membership', v_membership,
    jsonb_build_object('user_id', p_user_id, 'roles', to_jsonb(p_role_keys)));

  v_response := jsonb_build_object('membership_id', v_membership);
  perform private.idempotency_store('invite_staff_member', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.07: the invited person accepts (becomes active) or declines (removed).
create function public.respond_to_invitation(
  p_membership_id uuid,
  p_accept boolean,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('membership', p_membership_id, 'accept', p_accept);
  v_existing jsonb := private.idempotency_lookup('respond_to_invitation', p_idempotency_key, v_request);
  v_org uuid;
  v_status text;
  v_new text := case when p_accept then 'active' else 'removed' end;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  select organization_id, status into v_org, v_status from public.memberships
    where id = p_membership_id and user_id = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_status <> 'invited' then raise exception 'NO_PENDING_INVITATION'; end if;

  update public.memberships
    set status = v_new,
        activated_at = case when p_accept then now() else activated_at end,
        removed_at = case when p_accept then removed_at else now() end,
        updated_at = now(), row_version = row_version + 1
    where id = p_membership_id;

  perform private.write_audit(v_org, null,
    case when p_accept then 'membership.invitation_accept' else 'membership.invitation_decline' end,
    'membership', p_membership_id, '{}'::jsonb);

  v_response := jsonb_build_object('membership_id', p_membership_id, 'status', v_new);
  perform private.idempotency_store('respond_to_invitation', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- set_member_status: an invitation can be cancelled (removed) but never turned into an active
-- membership by someone else: only the invited person can accept it.
-- ---------------------------------------------------------------------------
create or replace function public.set_member_status(
  p_organization_id uuid,
  p_membership_id uuid,
  p_status text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'membership', p_membership_id,
                                        'status', p_status);
  v_existing jsonb := private.idempotency_lookup('set_member_status', p_idempotency_key, v_request);
  v_old text;
  v_target_user uuid;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  if p_status not in ('active', 'suspended', 'removed') then raise exception 'INVALID_STATUS'; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  select status, user_id into v_old, v_target_user from public.memberships
    where id = p_membership_id and organization_id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_target_user = v_user then raise exception 'CANNOT_CHANGE_OWN_STATUS'; end if;
  if v_old = 'invited' and p_status <> 'removed' then raise exception 'INVITATION_PENDING'; end if;
  perform private.check_role_change(p_organization_id, p_membership_id, '{}');
  if p_status <> 'active' and exists (
       select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
       where mr.membership_id = p_membership_id and r.key = 'owner' and r.organization_id is null)
     and private.count_active_owners(p_organization_id, p_membership_id) = 0
     and v_old = 'active' then
    raise exception 'LAST_OWNER';
  end if;

  update public.memberships
    set status = p_status,
        activated_at = case when p_status = 'active' then now() else activated_at end,
        removed_at = case when p_status = 'removed' then now() else removed_at end,
        updated_at = now(), row_version = row_version + 1
    where id = p_membership_id;

  perform private.write_audit(p_organization_id, null, 'membership.status_change', 'membership', p_membership_id,
    jsonb_build_object('from', v_old, 'to', p_status));

  v_response := jsonb_build_object('membership_id', p_membership_id, 'status', p_status);
  perform private.idempotency_store('set_member_status', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.can_invite_staff, public.invite_staff_member, public.respond_to_invitation,
  public.lookup_user_id_by_email from public, anon, authenticated;
grant execute on function public.can_invite_staff, public.invite_staff_member, public.respond_to_invitation
  to authenticated;
grant execute on function public.lookup_user_id_by_email to service_role;
