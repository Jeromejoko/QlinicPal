-- QlinicPal: tenant foundation (features 01.04 isolation, 01.08 roles/permissions core, 01.11 audit core)
-- Design: docs/03-Database-Design.md §2–4, docs/04-Roles-and-Permissions.md
-- Rules: RLS on every exposed table with default deny; no direct writes from clients;
-- all changes go through the command functions at the end of this file.

-- ---------------------------------------------------------------------------
-- Schemas
-- ---------------------------------------------------------------------------
create schema if not exists app;      -- helper functions used by RLS policies
create schema if not exists private;  -- internal tables and functions, never exposed to the API

revoke all on schema private from public;
grant usage on schema app to authenticated;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 200),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  country_code char(2) not null default 'CM' check (country_code ~ '^[A-Z]{2}$'),
  default_currency char(3) not null default 'XAF' check (default_currency ~ '^[A-Z]{3}$'),
  default_locale text not null default 'fr-CM' check (default_locale in ('fr-CM', 'en-CM')),
  status text not null default 'trial' check (status in ('trial', 'active', 'suspended', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1
);

create table public.facilities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 200),
  code text not null check (code ~ '^[A-Z0-9]{2,6}$'),
  timezone text not null default 'Africa/Douala',
  address text,
  phone text,
  email text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, code)
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 200),
  phone text,
  preferred_locale text check (preferred_locale in ('fr-CM', 'en-CM')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  user_id uuid not null references public.profiles (id),
  status text not null default 'active' check (status in ('invited', 'active', 'suspended', 'removed')),
  all_facilities boolean not null default true,
  job_title text check (char_length(job_title) <= 100),
  professional_reg_no text check (char_length(professional_reg_no) <= 50),
  invited_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  removed_at timestamptz,
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, user_id)
);

create table public.membership_facilities (
  organization_id uuid not null,
  membership_id uuid not null,
  facility_id uuid not null,
  primary key (membership_id, facility_id),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id)
);

create table public.permissions (
  key text primary key check (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  category text not null
);

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations (id), -- null = standard role shipped by QlinicPal
  key text not null check (key ~ '^[a-z_]{2,40}$'),
  name_en text not null,
  name_fr text not null,
  is_system boolean not null default false,
  unique nulls not distinct (organization_id, key)
);

create table public.role_permissions (
  role_id uuid not null references public.roles (id),
  permission_key text not null references public.permissions (key),
  primary key (role_id, permission_key)
);

create table public.membership_roles (
  organization_id uuid not null,
  membership_id uuid not null,
  role_id uuid not null references public.roles (id),
  granted_by uuid references public.profiles (id),
  granted_at timestamptz not null default now(),
  primary key (membership_id, role_id),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id)
);

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  organization_id uuid not null references public.organizations (id),
  facility_id uuid,
  occurred_at timestamptz not null default now(),
  actor_user_id uuid,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  request_id text,
  summary jsonb not null default '{}'::jsonb, -- never clinical text
  prev_hash text,
  hash text not null
);
create index audit_events_org_seq on public.audit_events (organization_id, seq);

create table private.idempotency_keys (
  actor_user_id uuid not null,
  key text not null check (char_length(key) between 8 and 200),
  command text not null,
  request_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (actor_user_id, key)
);

create table private.outbox_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  topic text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0
);

create table private.number_sequences (
  organization_id uuid not null,
  facility_id uuid not null,
  kind text not null check (kind in ('patient', 'invoice', 'receipt')),
  period text not null,
  next_value bigint not null,
  primary key (organization_id, facility_id, kind, period),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id)
);

-- Membership roles must be a standard role or a role of the same organization.
create function private.check_membership_role_org() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.roles r
    where r.id = new.role_id and (r.organization_id is null or r.organization_id = new.organization_id)
  ) then
    raise exception 'ROLE_NOT_IN_ORGANIZATION';
  end if;
  return new;
end $$;
create trigger membership_roles_org_check before insert or update on public.membership_roles
  for each row execute function private.check_membership_role_org();

-- Audit events are append-only, for everyone.
create function private.reject_audit_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'AUDIT_EVENTS_ARE_APPEND_ONLY';
end $$;
create trigger audit_events_append_only before update or delete on public.audit_events
  for each row execute function private.reject_audit_change();
create trigger audit_events_no_truncate before truncate on public.audit_events
  for each statement execute function private.reject_audit_change();

-- A profile is created for every new sign-in account.
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------
-- Permissions and standard roles (reference data, docs/04-Roles-and-Permissions.md §3)
-- Role codes: O owner, A clinic_admin, R receptionist, C cashier, N nurse, D doctor,
--             L lab_technician, I inventory_officer
-- ---------------------------------------------------------------------------
insert into public.roles (organization_id, key, name_en, name_fr, is_system) values
  (null, 'owner',             'Owner',             'Propriétaire',            true),
  (null, 'clinic_admin',      'Clinic admin',      'Administrateur',          true),
  (null, 'receptionist',      'Receptionist',      'Réceptionniste',          true),
  (null, 'cashier',           'Cashier',           'Caissier',                true),
  (null, 'nurse',             'Nurse',             'Infirmier',               true),
  (null, 'doctor',            'Doctor',            'Médecin',                 true),
  (null, 'lab_technician',    'Lab technician',    'Technicien de laboratoire', true),
  (null, 'inventory_officer', 'Inventory officer', 'Magasinier',              true);

create temporary table seed_permissions (key text, category text, role_codes text) on commit drop;
insert into seed_permissions values
  ('clinic.settings.manage',      'clinic',    'O A'),
  ('staff.manage',                'clinic',    'O A'),
  ('audit.read',                  'clinic',    'O A'),
  ('data.export',                 'clinic',    'O'),
  ('patient.read',                'patients',  'O R C N D L'),
  ('patient.create',              'patients',  'R N D'),
  ('patient.update',              'patients',  'R N D'),
  ('patient.merge',               'patients',  'O D'),
  ('patient.documents.read',      'patients',  'N D'),
  ('patient.documents.upload',    'patients',  'R N D'),
  ('appointment.manage',          'visits',    'R N D'),
  ('visit.checkin',               'visits',    'R N D'),
  ('queue.manage',                'visits',    'R N D'),
  ('visit.assign',                'visits',    'O R N D'),
  ('visit.close_clinical',        'visits',    'D'),
  ('triage.record',               'clinical',  'N D'),
  ('clinical.read',               'clinical',  'N D L'),
  ('clinical.write',              'clinical',  'N D'),
  ('clinical.sign',               'clinical',  'N D'),
  ('clinical.amend',              'clinical',  'N D'),
  ('prescription.create',         'clinical',  'D'),
  ('lab.request',                 'clinical',  'D'),
  ('referral.create',             'clinical',  'D'),
  ('certificate.issue',           'clinical',  'D'),
  ('lab.worklist.read',           'lab',       'L'),
  ('lab.specimen.manage',         'lab',       'L'),
  ('lab.result.enter',            'lab',       'L'),
  ('lab.result.validate',         'lab',       'L'),
  ('lab.result.read',             'lab',       'N D L'),
  ('lab.catalog.manage',          'lab',       'O A L'),
  ('invoice.read',                'billing',   'O R C'),
  ('invoice.create',              'billing',   'C'),
  ('payment.record',              'billing',   'C'),
  ('receipt.print',               'billing',   'C'),
  ('discount.apply',              'billing',   'O C'),
  ('discount.approve',            'billing',   'O'),
  ('billing.adjustment.request',  'billing',   'C'),
  ('invoice.void',                'billing',   'O'),
  ('refund.issue',                'billing',   'O'),
  ('service.catalog.manage',      'billing',   'O A'),
  ('price.manage',                'billing',   'O A'),
  ('cash_session.open',           'finance',   'C'),
  ('cash_session.close',          'finance',   'C'),
  ('cash_session.reconcile',      'finance',   'O'),
  ('expense.create',              'finance',   'O A C I'),
  ('expense.approve',             'finance',   'O'),
  ('finance.reports.read',        'finance',   'O'),
  ('stock.read',                  'inventory', 'O N D L I'),
  ('stock.movement.post',         'inventory', 'N L I'),
  ('stock.adjust.request',        'inventory', 'I'),
  ('stock.adjust.approve',        'inventory', 'O'),
  ('procurement.manage',          'inventory', 'I'),
  ('reports.operational.read',    'reports',   'O A R D L I');

insert into public.permissions (key, category) select key, category from seed_permissions;

insert into public.role_permissions (role_id, permission_key)
select r.id, s.key
from seed_permissions s
cross join lateral unnest(string_to_array(s.role_codes, ' ')) as c (code)
join (values ('O', 'owner'), ('A', 'clinic_admin'), ('R', 'receptionist'), ('C', 'cashier'),
             ('N', 'nurse'), ('D', 'doctor'), ('L', 'lab_technician'), ('I', 'inventory_officer'))
  as m (code, role_key) on m.code = c.code
join public.roles r on r.organization_id is null and r.key = m.role_key;

-- ---------------------------------------------------------------------------
-- Helper functions for RLS (security definer so they can read memberships without recursion)
-- ---------------------------------------------------------------------------
create function app.is_member(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
  );
$$;

create function app.has_permission(p_org uuid, p_permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
      and rp.permission_key = p_permission
  );
$$;

create function app.has_role(p_org uuid, p_role_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.roles r on r.id = mr.role_id
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
      and r.key = p_role_key and r.organization_id is null
  );
$$;

create function app.can_access_facility(p_org uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
      and (m.all_facilities or exists (
        select 1 from public.membership_facilities mf
        where mf.membership_id = m.id and mf.facility_id = p_facility))
  );
$$;

create function app.shares_organization(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.memberships mine
    join public.memberships theirs on theirs.organization_id = mine.organization_id
    where mine.user_id = auth.uid() and mine.status = 'active' and theirs.user_id = p_user
  );
$$;

revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security: read policies only. No client can insert, update or delete directly.
-- ---------------------------------------------------------------------------
alter table public.organizations enable row level security;
alter table public.facilities enable row level security;
alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.membership_facilities enable row level security;
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.membership_roles enable row level security;
alter table public.audit_events enable row level security;

create policy organizations_select on public.organizations for select to authenticated
  using (app.is_member(id));
create policy facilities_select on public.facilities for select to authenticated
  using (app.is_member(organization_id));
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or app.shares_organization(id));
create policy memberships_select on public.memberships for select to authenticated
  using (app.is_member(organization_id));
create policy membership_facilities_select on public.membership_facilities for select to authenticated
  using (app.is_member(organization_id));
create policy permissions_select on public.permissions for select to authenticated
  using (true);
create policy roles_select on public.roles for select to authenticated
  using (organization_id is null or app.is_member(organization_id));
create policy role_permissions_select on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id
                 and (r.organization_id is null or app.is_member(r.organization_id))));
create policy membership_roles_select on public.membership_roles for select to authenticated
  using (app.is_member(organization_id));
create policy audit_events_select on public.audit_events for select to authenticated
  using (app.has_permission(organization_id, 'audit.read'));

revoke all on all tables in schema public from anon, authenticated;
grant select on all tables in schema public to authenticated;
revoke all on all tables in schema private from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Internal helpers used by commands
-- ---------------------------------------------------------------------------
create function private.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED'; end if;
  return v_user;
end $$;

create function private.require_permission(p_org uuid, p_permission text) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not app.has_permission(p_org, p_permission) then
    raise exception 'PERMISSION_DENIED' using detail = p_permission;
  end if;
end $$;

-- Append an audit event, chained to the previous event of the same organization by hash.
create function private.write_audit(
  p_org uuid, p_facility uuid, p_action text, p_entity_type text, p_entity_id uuid, p_summary jsonb
) returns void
language plpgsql set search_path = '' as $$
declare
  v_prev text;
  v_now timestamptz := now();
  v_actor uuid := auth.uid();
  v_summary jsonb := coalesce(p_summary, '{}'::jsonb);
begin
  perform pg_advisory_xact_lock(hashtextextended(p_org::text, 0));
  select a.hash into v_prev from public.audit_events a
    where a.organization_id = p_org order by a.seq desc limit 1;
  insert into public.audit_events
    (organization_id, facility_id, occurred_at, actor_user_id, action, entity_type, entity_id,
     summary, prev_hash, hash)
  values
    (p_org, p_facility, v_now, v_actor, p_action, p_entity_type, p_entity_id, v_summary, v_prev,
     encode(sha256(convert_to(concat_ws('|', coalesce(v_prev, ''), p_org, v_now, v_actor, p_action,
       p_entity_type, p_entity_id, v_summary::text), 'UTF8')), 'hex'));
end $$;

-- Recompute the hash chain of an organization; false means an event was altered or removed.
create function private.verify_audit_chain(p_org uuid) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  r record;
  v_prev text := null;
begin
  for r in select * from public.audit_events where organization_id = p_org order by seq loop
    if r.prev_hash is distinct from v_prev
       or r.hash <> encode(sha256(convert_to(concat_ws('|', coalesce(r.prev_hash, ''), r.organization_id,
            r.occurred_at, r.actor_user_id, r.action, r.entity_type, r.entity_id, r.summary::text), 'UTF8')), 'hex')
    then
      return false;
    end if;
    v_prev := r.hash;
  end loop;
  return true;
end $$;

-- Returns the stored response for a repeated request, or null for a new one.
create function private.idempotency_lookup(p_command text, p_key text, p_request jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_row private.idempotency_keys;
begin
  if p_key is null then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  select * into v_row from private.idempotency_keys
    where actor_user_id = auth.uid() and key = p_key;
  if not found then return null; end if;
  if v_row.command <> p_command or v_row.request_hash <> md5(p_request::text) then
    raise exception 'IDEMPOTENCY_KEY_REUSED';
  end if;
  return v_row.response;
end $$;

create function private.idempotency_store(p_command text, p_key text, p_request jsonb, p_response jsonb)
returns void
language sql set search_path = '' as $$
  insert into private.idempotency_keys (actor_user_id, key, command, request_hash, response)
  values (auth.uid(), p_key, p_command, md5(p_request::text), p_response);
$$;

-- Next number of a gapless sequence (patient, invoice, receipt numbers). Must be called inside the
-- transaction that creates the numbered record: if it rolls back, the number is not consumed.
create function private.next_number(p_org uuid, p_facility uuid, p_kind text, p_period text)
returns bigint
language sql set search_path = '' as $$
  insert into private.number_sequences (organization_id, facility_id, kind, period, next_value)
  values (p_org, p_facility, p_kind, p_period, 2)
  on conflict (organization_id, facility_id, kind, period)
    do update set next_value = private.number_sequences.next_value + 1
  returning next_value - 1;
$$;

-- Active owners of an organization, optionally ignoring one membership.
create function private.count_active_owners(p_org uuid, p_except_membership uuid) returns integer
language sql stable set search_path = '' as $$
  select count(distinct m.id)::integer
  from public.memberships m
  join public.membership_roles mr on mr.membership_id = m.id
  join public.roles r on r.id = mr.role_id and r.key = 'owner' and r.organization_id is null
  where m.organization_id = p_org and m.status = 'active'
    and m.id is distinct from p_except_membership;
$$;

-- Role ids for role keys usable in an organization; raises on unknown keys.
create function private.resolve_roles(p_org uuid, p_role_keys text[]) returns uuid[]
language plpgsql stable set search_path = '' as $$
declare
  v_ids uuid[];
begin
  if p_role_keys is null or cardinality(p_role_keys) = 0 then
    raise exception 'ROLES_REQUIRED';
  end if;
  select array_agg(r.id) into v_ids from public.roles r
    where r.key = any (p_role_keys) and (r.organization_id is null or r.organization_id = p_org);
  if coalesce(cardinality(v_ids), 0) <> cardinality(array(select distinct unnest(p_role_keys))) then
    raise exception 'UNKNOWN_ROLE';
  end if;
  return v_ids;
end $$;

-- Who may give or take away which roles (docs/04-Roles-and-Permissions.md §4):
-- only owners may grant or remove the owner and clinic_admin roles, or change an owner's membership;
-- nobody but an owner may change their own roles.
create function private.check_role_change(
  p_org uuid, p_membership uuid, p_changed_role_keys text[]
) returns void
language plpgsql stable set search_path = '' as $$
declare
  v_actor_is_owner boolean := app.has_role(p_org, 'owner');
  v_target_user uuid;
  v_target_is_owner boolean;
begin
  perform private.require_permission(p_org, 'staff.manage');
  select m.user_id into v_target_user from public.memberships m
    where m.id = p_membership and m.organization_id = p_org;
  select exists (select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
                 where mr.membership_id = p_membership and r.key = 'owner' and r.organization_id is null)
    into v_target_is_owner;
  if not v_actor_is_owner then
    if v_target_user = auth.uid() then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
    if v_target_is_owner then raise exception 'OWNER_ONLY'; end if;
    if p_changed_role_keys && array['owner', 'clinic_admin'] then raise exception 'OWNER_ONLY'; end if;
  end if;
end $$;

revoke execute on all functions in schema private from public;

-- ---------------------------------------------------------------------------
-- Commands (called by the app through RPC). Each one: checks the caller, validates, writes,
-- audits and records the idempotency key, all in one transaction.
-- Errors are raised with a stable code as the message, e.g. PERMISSION_DENIED.
-- ---------------------------------------------------------------------------

-- 01.02: a signed-in person creates a new clinic and becomes its owner.
create function public.create_organization(
  p_name text,
  p_slug text,
  p_facility_name text,
  p_facility_code text,
  p_idempotency_key text,
  p_timezone text default 'Africa/Douala',
  p_locale text default 'fr-CM'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('name', p_name, 'slug', p_slug, 'facility_name', p_facility_name,
                       'facility_code', p_facility_code, 'timezone', p_timezone, 'locale', p_locale);
  v_existing jsonb := private.idempotency_lookup('create_organization', p_idempotency_key, v_request);
  v_org uuid;
  v_facility uuid;
  v_membership uuid;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  if exists (select 1 from public.organizations where slug = lower(p_slug)) then
    raise exception 'SLUG_TAKEN';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'INVALID_TIMEZONE';
  end if;

  insert into public.organizations (name, slug, default_locale)
    values (btrim(p_name), lower(p_slug), p_locale) returning id into v_org;
  insert into public.facilities (organization_id, name, code, timezone)
    values (v_org, btrim(p_facility_name), upper(p_facility_code), p_timezone) returning id into v_facility;
  insert into public.memberships (organization_id, user_id, status, activated_at)
    values (v_org, v_user, 'active', now()) returning id into v_membership;
  insert into public.membership_roles (organization_id, membership_id, role_id, granted_by)
    select v_org, v_membership, r.id, v_user from public.roles r
    where r.key = 'owner' and r.organization_id is null;

  perform private.write_audit(v_org, v_facility, 'organization.create', 'organization', v_org,
    jsonb_build_object('slug', lower(p_slug), 'facility_code', upper(p_facility_code)));

  v_response := jsonb_build_object('organization_id', v_org, 'facility_id', v_facility,
                                   'membership_id', v_membership);
  perform private.idempotency_store('create_organization', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.07: add an existing user account to the clinic with roles.
-- (Inviting by email, which creates the account, is a server function in a later slice.)
create function public.add_staff_member(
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
  v_existing jsonb := private.idempotency_lookup('add_staff_member', p_idempotency_key, v_request);
  v_role_ids uuid[];
  v_membership uuid;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  if not app.has_role(p_organization_id, 'owner') and p_role_keys && array['owner', 'clinic_admin'] then
    raise exception 'OWNER_ONLY';
  end if;
  if p_user_id = v_user then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'USER_NOT_FOUND'; end if;
  if exists (select 1 from public.memberships where organization_id = p_organization_id and user_id = p_user_id) then
    raise exception 'ALREADY_A_MEMBER';
  end if;
  v_role_ids := private.resolve_roles(p_organization_id, p_role_keys);

  insert into public.memberships (organization_id, user_id, status, job_title, professional_reg_no,
                                  invited_by, activated_at)
    values (p_organization_id, p_user_id, 'active', p_job_title, p_professional_reg_no, v_user, now())
    returning id into v_membership;
  insert into public.membership_roles (organization_id, membership_id, role_id, granted_by)
    select p_organization_id, v_membership, unnest(v_role_ids), v_user;

  perform private.write_audit(p_organization_id, null, 'membership.create', 'membership', v_membership,
    jsonb_build_object('user_id', p_user_id, 'roles', to_jsonb(p_role_keys)));

  v_response := jsonb_build_object('membership_id', v_membership);
  perform private.idempotency_store('add_staff_member', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.08: replace a staff member's roles.
create function public.set_member_roles(
  p_organization_id uuid,
  p_membership_id uuid,
  p_role_keys text[],
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'membership', p_membership_id,
                                        'roles', p_role_keys);
  v_existing jsonb := private.idempotency_lookup('set_member_roles', p_idempotency_key, v_request);
  v_old_keys text[];
  v_changed text[];
  v_role_ids uuid[];
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  perform 1 from public.memberships
    where id = p_membership_id and organization_id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_role_ids := private.resolve_roles(p_organization_id, p_role_keys);

  select coalesce(array_agg(r.key), '{}') into v_old_keys
    from public.membership_roles mr join public.roles r on r.id = mr.role_id
    where mr.membership_id = p_membership_id;
  v_changed := array(select k from unnest(v_old_keys) k where k <> all (p_role_keys)
                     union select k from unnest(p_role_keys) k where k <> all (v_old_keys));
  perform private.check_role_change(p_organization_id, p_membership_id, v_changed);

  if 'owner' = any (v_old_keys) and not ('owner' = any (p_role_keys))
     and private.count_active_owners(p_organization_id, p_membership_id) = 0 then
    raise exception 'LAST_OWNER';
  end if;

  delete from public.membership_roles where membership_id = p_membership_id;
  insert into public.membership_roles (organization_id, membership_id, role_id, granted_by)
    select p_organization_id, p_membership_id, unnest(v_role_ids), v_user;
  update public.memberships set updated_at = now(), row_version = row_version + 1
    where id = p_membership_id;

  perform private.write_audit(p_organization_id, null, 'membership.roles_change', 'membership', p_membership_id,
    jsonb_build_object('from', to_jsonb(v_old_keys), 'to', to_jsonb(p_role_keys)));

  v_response := jsonb_build_object('membership_id', p_membership_id, 'roles', to_jsonb(p_role_keys));
  perform private.idempotency_store('set_member_roles', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.07: activate, suspend or remove a staff member. Takes effect on their very next request.
create function public.set_member_status(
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
  perform private.check_role_change(p_organization_id, p_membership_id, '{}');
  if p_status <> 'active' and exists (
       select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
       where mr.membership_id = p_membership_id and r.key = 'owner' and r.organization_id is null)
     and private.count_active_owners(p_organization_id, p_membership_id) = 0 then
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

revoke execute on function public.create_organization, public.add_staff_member,
  public.set_member_roles, public.set_member_status from public, anon;
grant execute on function public.create_organization, public.add_staff_member,
  public.set_member_roles, public.set_member_status to authenticated;
