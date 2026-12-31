-- Home, part 2: Record expense and the doctor's day (docs/feature-specs/09.15-home.md, ADR 0020).
-- Needs human review: financial records, file access and patient names. No expense, payment, note or audit record is changed.
--   1. expenses.paid_from: how the person says it is paid (cash, mobile money, bank). Only a wish: it prefills the payment.
--      The money still leaves when the expense is paid, after someone else approved it.
--   2. record_expense: the short form of Home. The same checks and the same row as create_expense, spent today.
--   3. expense_receipts: one photo of the receipt for each expense, never changed. A private file: only the person who asked may
--      add it, only who may see the expense may open it, and every opening is logged.
--   4. my_clinical_day: a doctor's or nurse's own unsigned notes and the visits they finished today. Never what a note says.
-- The app works before and after this migration. To go back: supabase/rollbacks/20270330000001_home_record_expense_rollback.sql.
-- It can be run again after that, so what it adds is only added once.

-- ── 1. Paid from ────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.expenses add column if not exists paid_from text
  constraint expenses_paid_from_check check (paid_from in ('cash', 'mobile_money', 'bank_transfer'));

-- The body of 20270101000001 with paid_from: what was asked never changes; the status only moves forward.
create or replace function private.protect_expense() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'IMMUTABLE_RECORD'; end if;
  if new.organization_id <> old.organization_id or new.facility_id <> old.facility_id
     or new.expense_number <> old.expense_number or new.category_id <> old.category_id
     or new.description <> old.description or new.amount_minor <> old.amount_minor or new.currency <> old.currency
     or new.spent_on <> old.spent_on or new.payee is distinct from old.payee or new.requested_by <> old.requested_by
     or new.requested_at <> old.requested_at or new.paid_from is distinct from old.paid_from then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if not ((old.status = 'pending' and new.status in ('approved', 'rejected', 'cancelled'))
          or (old.status = 'approved' and new.status = 'paid')) then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  return new;
end $$;

-- ── 2. The receipts ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.expense_receipts (
  id uuid primary key,
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  expense_id uuid not null,
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  uploaded_by uuid not null references public.profiles (id),
  uploaded_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, expense_id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, expense_id) references public.expenses (organization_id, id)
);
alter table public.expense_receipts enable row level security;
revoke all on public.expense_receipts from anon, authenticated;
drop trigger if exists expense_receipts_append_only on public.expense_receipts;
create trigger expense_receipts_append_only before update or delete on public.expense_receipts
  for each row execute function private.forbid_change();

-- Who sees an expense: the rule of list_expenses.
create or replace function private.can_see_expense(p_expense public.expenses) returns boolean
language sql stable set search_path = '' as $$
  select app.can_access_facility(p_expense.organization_id, p_expense.facility_id)
     and (app.has_permission(p_expense.organization_id, 'expense.approve')
          or app.has_permission(p_expense.organization_id, 'finance.reports.read')
          or (app.has_permission(p_expense.organization_id, 'expense.create')
              and (p_expense.requested_by = auth.uid() or p_expense.status = 'approved')));
$$;

-- Who may add its receipt: the person who asked, until it is rejected, withdrawn or paid.
create or replace function private.can_add_expense_receipt(p_expense public.expenses) returns boolean
language sql stable set search_path = '' as $$
  select p_expense.requested_by = auth.uid() and p_expense.status in ('pending', 'approved')
     and app.has_permission(p_expense.organization_id, 'expense.create')
     and app.can_access_facility(p_expense.organization_id, p_expense.facility_id);
$$;

-- Path parts of a receipt: org/<org>/expenses/<expense>/<receipt id>.<ext>; no row when it is not one.
create or replace function app.expense_file(p_name text) returns table (organization_id uuid, expense_id uuid, receipt_id uuid)
language sql immutable set search_path = '' as $$
  select m[1]::uuid, m[2]::uuid, m[3]::uuid
  from regexp_match(p_name,
    '^org/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/expenses/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp)$') m;
$$;

create or replace function app.can_upload_expense_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select private.can_add_expense_receipt(e)
           and not exists (select 1 from public.expense_receipts r where r.organization_id = e.organization_id and r.expense_id = e.id)
    from app.expense_file(p_name) f
    join public.expenses e on e.organization_id = f.organization_id and e.id = f.expense_id), false);
$$;

-- Only right after opening it through open_expense_receipt, for 10 minutes.
create or replace function app.can_read_expense_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select private.can_see_expense(e)
           and exists (select 1 from public.audit_events a
                       where a.organization_id = e.organization_id and a.entity_type = 'expense' and a.entity_id = e.id
                         and a.action = 'expense.receipt_open' and a.actor_user_id = auth.uid()
                         and a.occurred_at > now() - interval '10 minutes')
    from public.expense_receipts r
    join public.expenses e on e.organization_id = r.organization_id and e.id = r.expense_id
    where r.storage_path = p_name), false);
$$;

drop policy if exists expense_files_insert on storage.objects;
create policy expense_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'clinic-files' and app.can_upload_expense_file(name));
drop policy if exists expense_files_select on storage.objects;
create policy expense_files_select on storage.objects for select to authenticated
  using (bucket_id = 'clinic-files' and app.can_read_expense_file(name));
-- No update or delete policy: a receipt is never replaced or deleted from the browser.

-- The body of 20270101000001 with paid_from, has_receipt and can_add_receipt.
create or replace function private.expense_json(p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_e public.expenses;
  v_user uuid := auth.uid();
  v_site boolean;
begin
  select * into v_e from public.expenses e where e.id = p_id;
  v_site := app.can_access_facility(v_e.organization_id, v_e.facility_id);
  return jsonb_build_object('id', v_e.id, 'expense_number', v_e.expense_number, 'facility_id', v_e.facility_id,
    'site_name', (select f.name from public.facilities f where f.id = v_e.facility_id),
    'timezone', (select f.timezone from public.facilities f where f.id = v_e.facility_id),
    'category_id', v_e.category_id,
    'category_name', (select c.name from public.expense_categories c where c.id = v_e.category_id),
    'description', v_e.description, 'amount_minor', v_e.amount_minor, 'currency', v_e.currency, 'spent_on', v_e.spent_on,
    'payee', v_e.payee, 'status', v_e.status, 'mine', v_e.requested_by = v_user,
    'requested_by_name', (select pr.full_name from public.profiles pr where pr.id = v_e.requested_by),
    'requested_at', v_e.requested_at,
    'decided_by_name', (select pr.full_name from public.profiles pr where pr.id = v_e.decided_by),
    'decided_at', v_e.decided_at, 'decision_note', v_e.decision_note,
    'paid_by_name', (select pr.full_name from public.profiles pr where pr.id = v_e.paid_by),
    'paid_at', v_e.paid_at, 'method', v_e.method, 'provider', v_e.provider, 'reference', v_e.reference,
    'in_register', v_e.cash_session_id is not null, 'row_version', v_e.row_version,
    'can_decide', v_e.status = 'pending' and v_site and v_e.requested_by <> v_user
                  and app.has_permission(v_e.organization_id, 'expense.approve'),
    'can_pay', v_e.status = 'approved' and v_site and app.has_permission(v_e.organization_id, 'expense.create'),
    'can_cancel', v_e.status = 'pending' and v_e.requested_by = v_user,
    'paid_from', v_e.paid_from,
    'has_receipt', exists (select 1 from public.expense_receipts r
                           where r.organization_id = v_e.organization_id and r.expense_id = v_e.id));
end $$;

-- ── 3. Recording an expense ─────────────────────────────────────────────────────────────────────────────────────
-- The checks and the row, in one place for both commands (from the body of create_expense, 20270101000001).
create or replace function private.add_expense(
  p_organization_id uuid, p_facility_id uuid, p_category_id uuid, p_description text, p_amount_minor bigint,
  p_spent_on date, p_payee text, p_paid_from text, p_user uuid
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_description text := private.clean_label(p_description);
  v_payee text := nullif(private.clean_label(p_payee), '');
  v_today date;
  v_code text;
  v_year text;
  v_id uuid;
begin
  perform private.require_permission(p_organization_id, 'expense.create');
  select f.code, (now() at time zone f.timezone)::date, to_char(now() at time zone f.timezone, 'YYYY')
    into v_code, v_today, v_year
    from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not exists (select 1 from public.expense_categories c where c.organization_id = p_organization_id
                 and c.id = p_category_id and not c.archived) then
    raise exception 'CATEGORY_UNAVAILABLE';
  end if;
  if char_length(v_description) not between 3 and 300 then raise exception 'INVALID_REQUEST'; end if;
  if char_length(coalesce(v_payee, '')) > 120 then raise exception 'INVALID_REQUEST'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 or p_amount_minor > 1000000000000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_spent_on is null or p_spent_on > v_today or p_spent_on < v_today - 366 then raise exception 'INVALID_DATE'; end if;
  insert into public.expenses (organization_id, facility_id, expense_number, category_id, description, amount_minor, currency,
      spent_on, payee, requested_by, paid_from)
    values (p_organization_id, p_facility_id,
            v_code || '-EXP-' || v_year || '-'
              || lpad(private.next_number(p_organization_id, p_facility_id, 'expense', v_year)::text, 6, '0'),
            p_category_id, v_description, p_amount_minor,
            (select g.default_currency from public.organizations g where g.id = p_organization_id),
            p_spent_on, v_payee, p_user, p_paid_from)
    returning id into v_id;
  perform private.expense_audit(v_id, 'expense.create');
  return v_id;
end $$;

create or replace function public.create_expense(
  p_organization_id uuid, p_facility_id uuid, p_category_id uuid, p_description text, p_amount_minor bigint,
  p_spent_on date, p_payee text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'category', p_category_id,
                       'description', p_description, 'amount', p_amount_minor, 'spent_on', p_spent_on, 'payee', p_payee);
  v_existing jsonb;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_id := private.add_expense(p_organization_id, p_facility_id, p_category_id, p_description, p_amount_minor, p_spent_on,
                              p_payee, null, v_user);
  v_response := private.expense_json(v_id);
  perform private.idempotency_store('create_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The short form: spent today (the clinic's day), and how it is paid. It waits for approval like any other.
create or replace function public.record_expense(
  p_organization_id uuid, p_facility_id uuid, p_category_id uuid, p_description text, p_amount_minor bigint, p_paid_from text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'category', p_category_id,
                       'description', p_description, 'amount', p_amount_minor, 'paid_from', p_paid_from);
  v_existing jsonb;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  if p_paid_from is null or p_paid_from not in ('cash', 'mobile_money', 'bank_transfer') then raise exception 'INVALID_REQUEST'; end if;
  v_id := private.add_expense(p_organization_id, p_facility_id, p_category_id, p_description,
    p_amount_minor, (select (now() at time zone f.timezone)::date from public.facilities f
                     where f.organization_id = p_organization_id and f.id = p_facility_id), null, p_paid_from, v_user);
  v_response := private.expense_json(v_id);
  perform private.idempotency_store('record_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- After the upload: the file must sit exactly where this expense's receipt belongs.
create or replace function public.add_expense_receipt(
  p_organization_id uuid, p_expense_id uuid, p_receipt_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'expense', p_expense_id, 'receipt', p_receipt_id);
  v_existing jsonb;
  v_e public.expenses;
  v_object record;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_expense_receipt', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  select * into v_e from public.expenses e where e.organization_id = p_organization_id and e.id = p_expense_id
    and e.requested_by = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not private.can_add_expense_receipt(v_e) then raise exception 'INVALID_TRANSITION'; end if;
  if exists (select 1 from public.expense_receipts r where r.organization_id = p_organization_id and r.expense_id = p_expense_id) then
    raise exception 'ALREADY_EXISTS';
  end if;
  select o.name, o.metadata ->> 'mimetype' as mime, (o.metadata ->> 'size')::bigint as size into v_object
    from storage.objects o
    where o.bucket_id = 'clinic-files'
      and o.name like 'org/' || p_organization_id || '/expenses/' || p_expense_id || '/' || p_receipt_id || '.%'
    limit 1;
  if not found then raise exception 'FILE_NOT_FOUND'; end if;
  if v_object.mime is null or v_object.mime not in ('image/jpeg', 'image/png', 'image/webp')
     or coalesce(v_object.size, 0) not between 1 and 10485760 then
    raise exception 'INVALID_FILE';
  end if;
  insert into public.expense_receipts (id, organization_id, facility_id, expense_id, storage_path, mime_type, size_bytes, uploaded_by)
    values (p_receipt_id, p_organization_id, v_e.facility_id, p_expense_id, v_object.name, v_object.mime, v_object.size, v_user);
  perform private.expense_audit(p_expense_id, 'expense.receipt_add');
  v_response := private.expense_json(p_expense_id);
  perform private.idempotency_store('add_expense_receipt', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Logged, then the browser may fetch the file for 10 minutes.
create or replace function public.open_expense_receipt(p_organization_id uuid, p_expense_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_e public.expenses;
  v_path text;
begin
  perform private.require_user();
  select * into v_e from public.expenses e where e.organization_id = p_organization_id and e.id = p_expense_id;
  if not found or not private.can_see_expense(v_e) then raise exception 'NOT_FOUND'; end if;
  select r.storage_path into v_path from public.expense_receipts r
    where r.organization_id = p_organization_id and r.expense_id = p_expense_id;
  if v_path is null then raise exception 'FILE_NOT_FOUND'; end if;
  perform private.expense_audit(p_expense_id, 'expense.receipt_open');
  return jsonb_build_object('storage_path', v_path);
end $$;

-- ── 4. A clinician's own day ────────────────────────────────────────────────────────────────────────────────────
-- notes: mine, not signed, unless that patient is still here today. seen: the visits of today I finished or wrote the consultation of.
-- No medical content; the patient's name only for who may read patients.
create or replace function public.my_clinical_day(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_names boolean;
  v_tz text;
  v_today date;
begin
  perform private.require_permission(p_organization_id, 'clinical.write');
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_names := app.has_permission(p_organization_id, 'patient.read');
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;
  return jsonb_build_object(
    'notes', coalesce((select jsonb_agg(x.j order by x.started_at) from (
        select n.started_at, jsonb_build_object('note_id', n.id, 'visit_id', n.visit_id, 'kind', n.kind,
            'day', (n.started_at at time zone v_tz)::date,
            'family_name', case when v_names then p.family_name end, 'given_names', case when v_names then p.given_names end) as j
        from public.clinical_notes n
        join public.visits v on v.organization_id = n.organization_id and v.id = n.visit_id
        join public.patients p on p.organization_id = n.organization_id and p.id = n.patient_id
        where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.author_user_id = v_user
          and n.status in ('draft', 'amending')
          and not (v.ticket_date = v_today and private.visit_stage(v) <> 'done')
        order by n.started_at limit 200) x), '[]'::jsonb),
    'seen', coalesce((select jsonb_agg(v.id) from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
          and v.status = 'clinically_closed'
          and (v.closed_by = v_user
               or exists (select 1 from public.clinical_notes n where n.visit_id = v.id and n.author_user_id = v_user
                          and n.kind = 'consultation'))), '[]'::jsonb));
end $$;

-- ── 5. Rights ───────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function private.can_see_expense, private.can_add_expense_receipt, private.add_expense
  from public, anon, authenticated;
revoke execute on function app.expense_file, app.can_upload_expense_file, app.can_read_expense_file from public, anon;
grant execute on function app.expense_file, app.can_upload_expense_file, app.can_read_expense_file to authenticated;
revoke execute on function public.record_expense, public.add_expense_receipt, public.open_expense_receipt, public.my_clinical_day
  from public, anon;
grant execute on function public.record_expense, public.add_expense_receipt, public.open_expense_receipt, public.my_clinical_day
  to authenticated;
