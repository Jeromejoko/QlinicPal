-- Finance group 16: expense categories (07.02), expenses (07.03), approvals (07.04), journal and transaction register (07.01).
-- Spec: docs/feature-specs/07.01-07.04-expenses-transaction-register.md. Needs human review (financial logic).

alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket', 'lab_order', 'specimen', 'expense'));

-- ---------------------------------------------------------------------------
-- 07.02: expense categories.
-- ---------------------------------------------------------------------------
create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 60),
  archived boolean not null default false,
  row_version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index expense_categories_name on public.expense_categories (organization_id, lower(name));
alter table public.expense_categories enable row level security;
revoke all on public.expense_categories from anon, authenticated;

-- The default list, in the clinic's language.
create function private.seed_expense_categories(p_organization_id uuid) returns void
language sql set search_path = '' as $$
  insert into public.expense_categories (organization_id, name)
  select p_organization_id, n from unnest(case when (select g.default_locale from public.organizations g where g.id = p_organization_id) = 'en-CM'
    then array['Medical supplies', 'Rent', 'Electricity and water', 'Salaries', 'Transport', 'Maintenance', 'Other']
    else array['Fournitures médicales', 'Loyer', 'Électricité et eau', 'Salaires', 'Transport', 'Entretien', 'Autres'] end) n
  on conflict do nothing;
$$;
create function private.seed_expense_categories_trigger() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform private.seed_expense_categories(new.id);
  return new;
end $$;
create trigger organizations_seed_expense_categories after insert on public.organizations
  for each row execute function private.seed_expense_categories_trigger();
select private.seed_expense_categories(g.id) from public.organizations g;

-- ---------------------------------------------------------------------------
-- 07.03 / 07.04: expenses.
-- ---------------------------------------------------------------------------
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  expense_number text not null,
  category_id uuid not null,
  description text not null check (char_length(description) between 3 and 300),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  spent_on date not null,
  payee text check (char_length(payee) <= 120),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled', 'paid')),
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  paid_by uuid references public.profiles (id),
  paid_at timestamptz,
  method text check (method in ('cash', 'mobile_money', 'card', 'bank_transfer')),
  provider text check (provider in ('mtn', 'orange', 'other')),
  reference text check (char_length(reference) between 3 and 60),
  cash_session_id uuid,
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, expense_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, category_id) references public.expense_categories (organization_id, id),
  foreign key (organization_id, cash_session_id) references public.cash_sessions (organization_id, id),
  check ((status = 'paid') = (paid_at is not null and paid_by is not null and method is not null)),
  check ((method = 'mobile_money') = (provider is not null)),
  check (method is null or method not in ('mobile_money', 'bank_transfer') or reference is not null),
  check (cash_session_id is null or method = 'cash'),
  check (status = 'pending' or status = 'cancelled' or decided_by is not null)
);
create index expenses_org_requested on public.expenses (organization_id, requested_at desc);
create index expenses_cash_session on public.expenses (cash_session_id) where cash_session_id is not null;
alter table public.expenses enable row level security;
revoke all on public.expenses from anon, authenticated;

-- What was asked never changes; the status only moves forward.
create function private.protect_expense() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'IMMUTABLE_RECORD'; end if;
  if new.organization_id <> old.organization_id or new.facility_id <> old.facility_id
     or new.expense_number <> old.expense_number or new.category_id <> old.category_id
     or new.description <> old.description or new.amount_minor <> old.amount_minor or new.currency <> old.currency
     or new.spent_on <> old.spent_on or new.payee is distinct from old.payee or new.requested_by <> old.requested_by
     or new.requested_at <> old.requested_at then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if not ((old.status = 'pending' and new.status in ('approved', 'rejected', 'cancelled'))
          or (old.status = 'approved' and new.status = 'paid')) then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  return new;
end $$;
create trigger expenses_protect before update or delete on public.expenses
  for each row execute function private.protect_expense();

-- ---------------------------------------------------------------------------
-- 07.01: the journal. Every money movement, balanced, never changed (docs/03).
-- ---------------------------------------------------------------------------
create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  kind text not null check (kind in ('payment', 'refund', 'reversal', 'expense')),
  -- The payment, refund, reversal or expense it records.
  source_id uuid not null,
  reference text,
  currency char(3) not null,
  occurred_at timestamptz not null,
  cash_session_id uuid,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (kind, source_id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, cash_session_id) references public.cash_sessions (organization_id, id)
);
create index journal_entries_org_occurred on public.journal_entries (organization_id, occurred_at desc);
create index journal_entries_cash_session on public.journal_entries (cash_session_id) where cash_session_id is not null;

create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  entry_id uuid not null,
  account text not null check (account in ('cash', 'mobile_money', 'card', 'bank_transfer', 'patient_revenue',
                                            'patient_refunds', 'expenses')),
  debit_minor bigint not null default 0 check (debit_minor >= 0),
  credit_minor bigint not null default 0 check (credit_minor >= 0),
  category_id uuid,
  foreign key (organization_id, entry_id) references public.journal_entries (organization_id, id),
  foreign key (organization_id, category_id) references public.expense_categories (organization_id, id),
  check ((debit_minor > 0) <> (credit_minor > 0))
);
create index journal_lines_entry on public.journal_lines (entry_id);

create trigger journal_entries_append_only before update or delete on public.journal_entries
  for each row execute function private.forbid_change();
create trigger journal_lines_append_only before update or delete on public.journal_lines
  for each row execute function private.forbid_change();
alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;
revoke all on public.journal_entries, public.journal_lines from anon, authenticated;

-- Checked at commit: an entry has two lines or more and its debits equal its credits.
-- Security definer: a deferred trigger fires at commit, after the server command has returned.
create function private.check_entry_balanced() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_entry uuid := (to_jsonb(new) ->> case when tg_table_name = 'journal_entries' then 'id' else 'entry_id' end)::uuid;
  v_lines integer;
  v_debit bigint;
  v_credit bigint;
begin
  select count(*), coalesce(sum(l.debit_minor), 0), coalesce(sum(l.credit_minor), 0) into v_lines, v_debit, v_credit
    from public.journal_lines l where l.entry_id = v_entry;
  if v_lines < 2 or v_debit <> v_credit then raise exception 'UNBALANCED_ENTRY'; end if;
  return null;
end $$;
create constraint trigger journal_entries_balanced after insert on public.journal_entries
  deferrable initially deferred for each row execute function private.check_entry_balanced();
create constraint trigger journal_lines_balanced after insert on public.journal_lines
  deferrable initially deferred for each row execute function private.check_entry_balanced();

-- p_lines: [{"account": "cash", "debit": 5000} | {"account": "patient_revenue", "credit": 5000, "category_id": "..."}]
create function private.post_journal(
  p_organization_id uuid, p_facility_id uuid, p_kind text, p_source_id uuid, p_reference text, p_currency text,
  p_occurred_at timestamptz, p_cash_session_id uuid, p_created_by uuid, p_lines jsonb
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_entry uuid;
  v_line jsonb;
begin
  insert into public.journal_entries (organization_id, facility_id, kind, source_id, reference, currency, occurred_at,
      cash_session_id, created_by)
    values (p_organization_id, p_facility_id, p_kind, p_source_id, p_reference, p_currency, p_occurred_at,
            p_cash_session_id, p_created_by)
    returning id into v_entry;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    insert into public.journal_lines (organization_id, entry_id, account, debit_minor, credit_minor, category_id)
      values (p_organization_id, v_entry, v_line ->> 'account', coalesce((v_line ->> 'debit')::bigint, 0),
              coalesce((v_line ->> 'credit')::bigint, 0), (v_line ->> 'category_id')::uuid);
  end loop;
  return v_entry;
end $$;

-- Payment part: debit its method, credit patient revenue.
create function private.post_payment(p_payment_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_p public.payments;
  v_r public.receipts;
begin
  select * into v_p from public.payments p where p.id = p_payment_id;
  select * into v_r from public.receipts r where r.id = v_p.receipt_id;
  perform private.post_journal(v_r.organization_id, v_r.facility_id, 'payment', v_p.id, v_r.receipt_number, v_p.currency,
    v_r.received_at, v_r.cash_session_id, v_r.received_by,
    jsonb_build_array(jsonb_build_object('account', v_p.method, 'debit', v_p.amount_minor),
                      jsonb_build_object('account', 'patient_revenue', 'credit', v_p.amount_minor)));
end $$;

-- Refund: debit patient refunds, credit its method.
create function private.post_refund(p_refund_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_x public.refunds;
begin
  select * into v_x from public.refunds x where x.id = p_refund_id;
  perform private.post_journal(v_x.organization_id, v_x.facility_id, 'refund', v_x.id,
    (select i.invoice_number from public.invoices i where i.id = v_x.invoice_id), v_x.currency, v_x.refunded_at,
    v_x.cash_session_id, (select a.requested_by from public.billing_adjustments a where a.id = v_x.adjustment_id),
    jsonb_build_array(jsonb_build_object('account', 'patient_refunds', 'debit', v_x.amount_minor),
                      jsonb_build_object('account', v_x.method, 'credit', v_x.amount_minor)));
end $$;

-- Reversal: debit patient revenue, credit the receipt's methods, cash first, then in order (TD-117).
create function private.post_reversal(p_reversal_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_rr public.receipt_reversals;
  v_r public.receipts;
  v_left bigint;
  v_take bigint;
  v_part record;
  v_lines jsonb;
begin
  select * into v_rr from public.receipt_reversals rr where rr.id = p_reversal_id;
  select * into v_r from public.receipts r where r.id = v_rr.receipt_id;
  v_left := v_rr.amount_minor;
  v_lines := jsonb_build_array(jsonb_build_object('account', 'patient_revenue', 'debit', v_rr.amount_minor));
  for v_part in select p.method, sum(p.amount_minor) as amount, min(case when p.method = 'cash' then 0 else p.position end) as o
      from public.payments p where p.receipt_id = v_r.id group by p.method order by 3 loop
    exit when v_left = 0;
    v_take := least(v_left, v_part.amount);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account', v_part.method, 'credit', v_take));
    v_left := v_left - v_take;
  end loop;
  perform private.post_journal(v_r.organization_id, v_r.facility_id, 'reversal', v_rr.id, v_r.receipt_number, v_r.currency,
    v_rr.reversed_at, v_r.cash_session_id, v_rr.approved_by, v_lines);
end $$;

-- Expense paid: debit expenses (its category), credit its method.
create function private.post_expense(p_expense_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_e public.expenses;
begin
  select * into v_e from public.expenses e where e.id = p_expense_id;
  perform private.post_journal(v_e.organization_id, v_e.facility_id, 'expense', v_e.id, v_e.expense_number, v_e.currency,
    v_e.paid_at, v_e.cash_session_id, v_e.paid_by,
    jsonb_build_array(jsonb_build_object('account', 'expenses', 'debit', v_e.amount_minor, 'category_id', v_e.category_id),
                      jsonb_build_object('account', v_e.method, 'credit', v_e.amount_minor)));
end $$;

-- What was recorded before the journal existed.
select private.post_payment(p.id) from public.payments p order by p.created_at, p.position;
select private.post_refund(x.id) from public.refunds x order by x.refunded_at;
select private.post_reversal(rr.id) from public.receipt_reversals rr order by rr.reversed_at;

create function private.journal_after_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'payments' then perform private.post_payment(new.id);
  elsif tg_table_name = 'refunds' then perform private.post_refund(new.id);
  else perform private.post_reversal(new.id);
  end if;
  return null;
end $$;
create trigger payments_post_journal after insert on public.payments
  for each row execute function private.journal_after_insert();
create trigger refunds_post_journal after insert on public.refunds
  for each row execute function private.journal_after_insert();
create trigger receipt_reversals_post_journal after insert on public.receipt_reversals
  for each row execute function private.journal_after_insert();

-- ---------------------------------------------------------------------------
-- Category commands.
-- ---------------------------------------------------------------------------
create function private.category_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'name', c.name, 'archived', c.archived, 'row_version', c.row_version)
  from public.expense_categories c where c.id = p_id;
$$;

create function public.list_expense_categories(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'expense.create') or app.has_permission(p_organization_id, 'expense.approve')
          or app.has_permission(p_organization_id, 'finance.reports.read')
          or app.has_permission(p_organization_id, 'clinic.settings.manage')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  return coalesce((select jsonb_agg(private.category_json(c.id) order by c.archived, lower(c.name))
                   from public.expense_categories c where c.organization_id = p_organization_id), '[]'::jsonb);
end $$;

-- p_category_id null: a new category.
create function public.save_expense_category(
  p_organization_id uuid, p_category_id uuid, p_row_version integer, p_name text, p_archived boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'category', p_category_id, 'version', p_row_version,
                       'name', p_name, 'archived', p_archived);
  v_existing jsonb;
  v_name text := private.clean_label(p_name);
  v_c public.expense_categories;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_expense_category', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if char_length(v_name) not between 2 and 60 then raise exception 'INVALID_NAME'; end if;
  if exists (select 1 from public.expense_categories c where c.organization_id = p_organization_id
             and lower(c.name) = lower(v_name) and c.id is distinct from p_category_id) then
    raise exception 'CATEGORY_TAKEN';
  end if;
  if p_category_id is null then
    insert into public.expense_categories (organization_id, name) values (p_organization_id, v_name) returning id into v_id;
  else
    select * into v_c from public.expense_categories c where c.organization_id = p_organization_id and c.id = p_category_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_c.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    update public.expense_categories c set name = v_name, archived = coalesce(p_archived, false), row_version = c.row_version + 1
      where c.id = p_category_id;
    v_id := p_category_id;
  end if;
  perform private.write_audit(p_organization_id, null, 'clinic.expense_category', 'expense_category', v_id,
    jsonb_build_object('name', v_name, 'archived', coalesce(p_archived, false)));
  v_response := private.category_json(v_id);
  perform private.idempotency_store('save_expense_category', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Expense commands.
-- ---------------------------------------------------------------------------
create function private.expense_json(p_id uuid) returns jsonb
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

create function public.create_expense(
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

-- Number, amount and category; never what it was for (rule 8).
create function private.expense_audit(p_id uuid, p_action text) returns void
language plpgsql set search_path = '' as $$
declare
  v_e public.expenses;
begin
  select * into v_e from public.expenses e where e.id = p_id;
  perform private.write_audit(v_e.organization_id, v_e.facility_id, p_action, 'expense', v_e.id,
    jsonb_build_object('expense_number', v_e.expense_number, 'amount_minor', v_e.amount_minor,
      'category', (select c.name from public.expense_categories c where c.id = v_e.category_id)));
end $$;

create function public.decide_expense(
  p_organization_id uuid, p_expense_id uuid, p_row_version integer, p_approve boolean, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'expense', p_expense_id, 'version', p_row_version,
                       'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(private.clean_label(p_note), '');
  v_e public.expenses;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.approve');
  if p_approve is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_e from public.expenses e where e.organization_id = p_organization_id and e.id = p_expense_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_e.facility_id);
  if v_e.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_e.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  -- docs/04 §4 rule 1: never the person who asked.
  if v_e.requested_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  if not p_approve and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  update public.expenses e set status = case when p_approve then 'approved' else 'rejected' end, decided_by = v_user,
      decided_at = now(), decision_note = v_note, row_version = e.row_version + 1
    where e.id = v_e.id;
  perform private.expense_audit(v_e.id, case when p_approve then 'expense.approve' else 'expense.reject' end);
  v_response := private.expense_json(v_e.id);
  perform private.idempotency_store('decide_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.cancel_expense(p_organization_id uuid, p_expense_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'expense', p_expense_id, 'version', p_row_version);
  v_existing jsonb;
  v_e public.expenses;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_e from public.expenses e
    where e.organization_id = p_organization_id and e.id = p_expense_id and e.requested_by = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_e.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_e.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  update public.expenses e set status = 'cancelled', row_version = e.row_version + 1 where e.id = v_e.id;
  perform private.expense_audit(v_e.id, 'expense.cancel');
  v_response := private.expense_json(v_e.id);
  perform private.idempotency_store('cancel_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.pay_expense(
  p_organization_id uuid, p_expense_id uuid, p_row_version integer, p_method text, p_provider text, p_reference text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'expense', p_expense_id, 'version', p_row_version,
                       'method', p_method, 'provider', p_provider, 'reference', p_reference);
  v_existing jsonb;
  v_provider text := nullif(btrim(coalesce(p_provider, '')), '');
  v_reference text := nullif(btrim(coalesce(p_reference, '')), '');
  v_e public.expenses;
  v_session uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('pay_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  select * into v_e from public.expenses e where e.organization_id = p_organization_id and e.id = p_expense_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_e.facility_id);
  if v_e.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_e.status <> 'approved' then raise exception 'INVALID_TRANSITION'; end if;
  if p_method is null or p_method not in ('cash', 'mobile_money', 'card', 'bank_transfer') then raise exception 'INVALID_PAYMENT'; end if;
  if p_method = 'mobile_money' and (v_provider is null or v_provider not in ('mtn', 'orange', 'other')) then
    raise exception 'PROVIDER_REQUIRED';
  end if;
  if p_method in ('mobile_money', 'bank_transfer') and v_reference is null then raise exception 'REFERENCE_REQUIRED'; end if;
  if v_reference is not null and char_length(v_reference) not between 3 and 60 then raise exception 'INVALID_REFERENCE'; end if;
  if p_method = 'cash' then
    -- Out of the payer's open register at this site, if any (same lock as receipts).
    select s.id into v_session from public.cash_sessions s
      where s.organization_id = p_organization_id and s.facility_id = v_e.facility_id and s.cashier_id = v_user
        and s.status = 'open'
      for share;
  end if;
  update public.expenses e set status = 'paid', paid_by = v_user, paid_at = now(), method = p_method,
      provider = case when p_method = 'mobile_money' then v_provider end, reference = v_reference,
      cash_session_id = v_session, row_version = e.row_version + 1
    where e.id = v_e.id;
  perform private.post_expense(v_e.id);
  perform private.expense_audit(v_e.id, 'expense.pay');
  v_response := private.expense_json(v_e.id);
  perform private.idempotency_store('pay_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Rule 7. Waiting and approved expenses are always listed; the others by the day they were asked.
create function public.list_expenses(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_all boolean := app.has_permission(p_organization_id, 'expense.approve')
                   or app.has_permission(p_organization_id, 'finance.reports.read');
begin
  if not v_all then perform private.require_permission(p_organization_id, 'expense.create'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'expenses', coalesce((
      select jsonb_agg(private.expense_json(x.id) order by x.requested_at desc) from (
        select e.id, e.requested_at from public.expenses e join public.facilities f on f.id = e.facility_id
        where e.organization_id = p_organization_id
          and (p_facility_id is null or e.facility_id = p_facility_id)
          and app.can_access_facility(p_organization_id, e.facility_id)
          and (v_all or e.requested_by = v_user or e.status = 'approved')
          and (e.status in ('pending', 'approved') or (e.requested_at at time zone f.timezone)::date between p_from and p_to)
        order by e.requested_at desc limit 500) x), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 07.01: the transaction register. Totals in and out per method, for the period.
-- ---------------------------------------------------------------------------
create function public.transaction_register(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_entries jsonb;
  v_totals jsonb;
  v_count integer;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'finance.reports.read');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null
     and not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  select count(*) into v_count from public.journal_entries j join public.facilities f on f.id = j.facility_id
    where j.organization_id = p_organization_id and (p_facility_id is null or j.facility_id = p_facility_id)
      and (j.occurred_at at time zone f.timezone)::date between p_from and p_to;
  select coalesce(jsonb_agg(e order by e ->> 'occurred_at' desc), '[]'::jsonb) into v_entries from (
    select jsonb_build_object('id', j.id, 'kind', j.kind, 'reference', j.reference, 'occurred_at', j.occurred_at,
      'site_name', f.name, 'timezone', f.timezone, 'currency', j.currency,
      'by_name', (select pr.full_name from public.profiles pr where pr.id = j.created_by),
      'in_register', j.cash_session_id is not null,
      'lines', (select jsonb_agg(jsonb_build_object('account', l.account, 'debit_minor', l.debit_minor,
                  'credit_minor', l.credit_minor,
                  'category_name', (select c.name from public.expense_categories c where c.id = l.category_id))
                  order by l.debit_minor desc, l.account)
                from public.journal_lines l where l.entry_id = j.id)) as e
    from public.journal_entries j join public.facilities f on f.id = j.facility_id
    where j.organization_id = p_organization_id and (p_facility_id is null or j.facility_id = p_facility_id)
      and (j.occurred_at at time zone f.timezone)::date between p_from and p_to
    order by j.occurred_at desc limit 1000
  ) r;
  select coalesce(jsonb_object_agg(t.account, jsonb_build_object('debit_minor', t.debit, 'credit_minor', t.credit)), '{}'::jsonb)
    into v_totals from (
    select l.account, sum(l.debit_minor) as debit, sum(l.credit_minor) as credit
    from public.journal_lines l join public.journal_entries j on j.id = l.entry_id join public.facilities f on f.id = j.facility_id
    where j.organization_id = p_organization_id and (p_facility_id is null or j.facility_id = p_facility_id)
      and (j.occurred_at at time zone f.timezone)::date between p_from and p_to
    group by l.account) t;
  return jsonb_build_object('currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'count', v_count, 'entries', v_entries, 'totals', v_totals);
end $$;

-- ---------------------------------------------------------------------------
-- Registers: cash expenses leave the drawer (replaces 20261231000001).
-- ---------------------------------------------------------------------------
create or replace function private.cash_figures(p_session_id uuid, p_until timestamptz) returns jsonb
language sql stable set search_path = '' as $$
  with s as (select * from public.cash_sessions where id = p_session_id),
  r as (
    select rc.id, rc.received_at,
      coalesce((select sum(p.amount_minor) from public.payments p where p.receipt_id = rc.id and p.method = 'cash'), 0) as cash,
      (select rr.amount_minor from public.receipt_reversals rr where rr.receipt_id = rc.id and rr.reversed_at <= p_until) as reversed
    from public.receipts rc where rc.cash_session_id = p_session_id and rc.received_at <= p_until
  ),
  f as (
    select coalesce((select sum(r.cash) from r), 0) as cash_in,
      coalesce((select sum(least(r.reversed, r.cash)) from r where r.reversed is not null), 0) as reversed,
      coalesce((select sum(x.amount_minor) from public.refunds x
                where x.cash_session_id = p_session_id and x.refunded_at <= p_until), 0) as refunded,
      coalesce((select sum(e.amount_minor) from public.expenses e
                where e.cash_session_id = p_session_id and e.paid_at <= p_until), 0) as spent
  )
  select jsonb_build_object(
    'receipts', (select count(*) from r),
    'cash_in_minor', f.cash_in,
    'reversed_minor', f.reversed,
    'refunded_minor', f.refunded,
    'expenses_minor', f.spent,
    'cash_out_minor', f.reversed + f.refunded + f.spent,
    'expected_minor', s.opening_float_minor + f.cash_in - f.reversed - f.refunded - f.spent,
    'other_methods', (
      select coalesce(jsonb_object_agg(m.method, m.total), '{}'::jsonb) from (
        select p.method, sum(p.amount_minor) as total from public.payments p
        join public.receipts rc on rc.id = p.receipt_id
        where rc.cash_session_id = p_session_id and rc.received_at <= p_until and p.method <> 'cash'
        group by p.method) m))
  from s, f;
$$;

create or replace function public.get_cash_session(p_organization_id uuid, p_session_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_s public.cash_sessions;
  v_full boolean;
  v_until timestamptz;
begin
  select * into v_s from public.cash_sessions s where s.organization_id = p_organization_id and s.id = p_session_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if private.can_oversee_cash(p_organization_id) and app.can_access_facility(p_organization_id, v_s.facility_id) then
    v_full := true;
  elsif v_s.cashier_id = v_user and app.has_permission(p_organization_id, 'cash_session.open') then
    v_full := v_s.status <> 'open';
  else
    raise exception 'NOT_FOUND';
  end if;
  v_until := coalesce(v_s.closed_at, now());
  return private.cash_session_json(v_s.id, v_full) || jsonb_build_object(
    'can_reconcile', v_s.status = 'closed' and v_s.cashier_id <> v_user
                     and app.has_permission(p_organization_id, 'cash_session.reconcile'),
    -- Receipt numbers and amounts only, no patient (rule 7).
    'receipt_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', rc.id, 'receipt_number', rc.receipt_number,
          'received_at', rc.received_at, 'total_minor', rc.total_minor,
          'cash_minor', coalesce((select sum(p.amount_minor) from public.payments p
                                  where p.receipt_id = rc.id and p.method = 'cash'), 0),
          'reversed', rr.id is not null, 'reversed_after_close', rr.reversed_at > v_until)
        order by rc.received_at), '[]'::jsonb)
      from public.receipts rc left join public.receipt_reversals rr on rr.receipt_id = rc.id
      where rc.cash_session_id = v_s.id) end,
    'refund_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'amount_minor', x.amount_minor, 'refunded_at', x.refunded_at,
          'invoice_number', (select i.invoice_number from public.invoices i where i.id = x.invoice_id))
        order by x.refunded_at), '[]'::jsonb)
      from public.refunds x where x.cash_session_id = v_s.id) end,
    'expense_list', case when v_full then (
      select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'expense_number', e.expense_number, 'amount_minor', e.amount_minor,
          'paid_at', e.paid_at, 'category_name', (select c.name from public.expense_categories c where c.id = e.category_id))
        order by e.paid_at), '[]'::jsonb)
      from public.expenses e where e.cash_session_id = v_s.id) end);
end $$;

revoke execute on function public.list_expense_categories, public.save_expense_category, public.create_expense,
  public.decide_expense, public.cancel_expense, public.pay_expense, public.list_expenses, public.transaction_register
  from public, anon;
grant execute on function public.list_expense_categories, public.save_expense_category, public.create_expense,
  public.decide_expense, public.cancel_expense, public.pay_expense, public.list_expenses, public.transaction_register
  to authenticated;
revoke execute on function private.seed_expense_categories, private.seed_expense_categories_trigger, private.protect_expense,
  private.check_entry_balanced, private.post_journal, private.post_payment, private.post_refund, private.post_reversal,
  private.post_expense, private.journal_after_insert, private.category_json, private.expense_json, private.expense_audit
  from public;
