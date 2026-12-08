-- Second sign-in factor for sensitive permissions (TD-166; docs/feature-specs/01.05-second-factor-idle-sign-out.md).
-- A sensitive permission, or a privileged role, counts only in a session confirmed with a second factor (Supabase
-- sets "aal": "aal2" in the sign-in token once a TOTP code has been verified). Every command checks permissions through
-- app.has_permission / app.has_role, so replacing these two functions applies the rule everywhere.

alter table public.permissions add column requires_second_factor boolean not null default false;

update public.permissions set requires_second_factor = true
where key in ('staff.manage', 'clinic.settings.manage', 'price.manage', 'audit.read', 'data.export',
              'cash_session.reconcile', 'discount.approve', 'refund.issue', 'invoice.void', 'expense.approve',
              'stock.adjust.approve');

do $$ begin
  if (select count(*) from public.permissions where requires_second_factor) <> 11 then
    raise exception 'second factor: expected 11 sensitive permissions';
  end if;
end $$;

-- Whether this request's sign-in token was confirmed with a second factor.
create function app.session_has_second_factor() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', '') = 'aal2';
$$;
revoke execute on function app.session_has_second_factor() from public;
grant execute on function app.session_has_second_factor() to authenticated;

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
      and (not p.requires_second_factor or app.session_has_second_factor())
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
           or app.session_has_second_factor())
  );
$$;
