-- Goes back from 20270330000001_home_record_expense.sql (Home, part 2) to 20270329000001.
-- NOT a migration: run by hand, in one transaction, only to undo that release. Tested by tests/db/gate-upgrade.test.ts.
-- What was recorded meanwhile stays: the expenses with how they are paid, the receipts and their files, and the audit. Receipts can
-- no longer be opened or added until the migration is run again. private.protect_expense stays: it also protects paid_from.
-- Put back a version of the app from before the clean-up of TD-340 first: later ones need these functions.
begin;

drop policy if exists expense_files_insert on storage.objects;
drop policy if exists expense_files_select on storage.objects;
drop function if exists public.record_expense(uuid, uuid, uuid, text, bigint, text, text);
drop function if exists public.add_expense_receipt(uuid, uuid, uuid, text);
drop function if exists public.open_expense_receipt(uuid, uuid);
drop function if exists public.my_clinical_day(uuid, uuid);

-- The bodies of 20270101000001.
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
    'can_cancel', v_e.status = 'pending' and v_e.requested_by = v_user);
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
  v_description text := private.clean_label(p_description);
  v_payee text := nullif(private.clean_label(p_payee), '');
  v_today date;
  v_code text;
  v_year text;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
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
      spent_on, payee, requested_by)
    values (p_organization_id, p_facility_id,
            v_code || '-EXP-' || v_year || '-'
              || lpad(private.next_number(p_organization_id, p_facility_id, 'expense', v_year)::text, 6, '0'),
            p_category_id, v_description, p_amount_minor,
            (select g.default_currency from public.organizations g where g.id = p_organization_id),
            p_spent_on, v_payee, v_user)
    returning id into v_id;
  perform private.expense_audit(v_id, 'expense.create');
  v_response := private.expense_json(v_id);
  perform private.idempotency_store('create_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

drop function if exists app.can_upload_expense_file(text);
drop function if exists app.can_read_expense_file(text);
drop function if exists app.expense_file(text);
drop function if exists private.add_expense(uuid, uuid, uuid, text, bigint, date, text, text, uuid);
drop function if exists private.can_add_expense_receipt(public.expenses);
drop function if exists private.can_see_expense(public.expenses);

commit;
