-- Backlog 14 Dec 2026, task 17: the messaging provider layer (SMS and WhatsApp through Twilio) and the message log.
-- Spec: docs/feature-specs/backlog-2026-12-14-task17-messaging-provider.md
--
-- The server functions (supabase/functions/send-test-message, message-status) talk to the provider. The database keeps:
--   * each clinic's sending settings: SMS sender name, WhatsApp number, monthly budget;
--   * QlinicPal's price per message and channel (an estimate, set with the service key);
--   * one log row per message: patient, channel, template, status, cost. Never the text, never the full number.

-- ---------------------------------------------------------------------------
-- Prices per message (QlinicPal sets them from the provider's price list; docs/runbooks/messaging-twilio.md).
-- ---------------------------------------------------------------------------
create table private.message_prices (
  channel text primary key check (channel in ('sms', 'whatsapp')),
  cost_minor bigint not null check (cost_minor between 0 and 1000000),
  currency text not null default 'XAF' check (currency = 'XAF'),
  updated_at timestamptz not null default now()
);
revoke all on private.message_prices from public, anon, authenticated;
-- Estimates until checked against the provider's price list for Cameroon.
insert into private.message_prices (channel, cost_minor) values ('sms', 100), ('whatsapp', 20);

create function public.set_message_price(p_channel text, p_cost_minor bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_channel not in ('sms', 'whatsapp') or p_cost_minor is null or p_cost_minor not between 0 and 1000000 then
    raise exception 'INVALID_REQUEST';
  end if;
  update private.message_prices set cost_minor = p_cost_minor, updated_at = now() where channel = p_channel;
end $$;
revoke execute on function public.set_message_price(text, bigint) from public, anon, authenticated;
grant execute on function public.set_message_price(text, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- Each clinic's sending settings. No row: QlinicPal's shared sender, no budget limit.
-- ---------------------------------------------------------------------------
create table public.messaging_settings (
  organization_id uuid primary key references public.organizations (id),
  -- The SMS sender ID (letters and digits, 3-11 characters, at least one letter). Must be registered with the
  -- networks (MTN, Orange) before it works in Cameroon; empty: QlinicPal's sender.
  sms_sender_name text check (sms_sender_name ~ '^[A-Za-z0-9 ]{3,11}$' and sms_sender_name ~ '[A-Za-z]'),
  -- The clinic's own WhatsApp number at the provider, in international form; empty: QlinicPal's number.
  whatsapp_sender text check (whatsapp_sender ~ '^\+[1-9][0-9]{7,14}$'),
  -- Most the clinic may spend on messages in a calendar month (UTC); empty: no limit.
  monthly_budget_minor bigint check (monthly_budget_minor between 0 and 100000000000),
  currency text not null default 'XAF' check (currency = 'XAF'),
  row_version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id)
);
alter table public.messaging_settings enable row level security;
revoke all on public.messaging_settings from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The message log. Never deleted; the status follows the provider's delivery reports.
-- ---------------------------------------------------------------------------
create table public.message_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid,
  patient_id uuid,
  notification_id uuid,
  channel text not null check (channel in ('sms', 'whatsapp')),
  template text not null check (template in ('test', 'appointment_confirmation', 'appointment_day_before',
    'appointment_hour_before', 'follow_up_recall')),
  -- The number with its middle hidden, e.g. +2376*****12.
  to_masked text not null check (char_length(to_masked) between 4 and 20),
  provider text check (provider in ('twilio', 'fake')),
  provider_message_id text check (char_length(provider_message_id) <= 200),
  status text not null default 'queued' check (status in ('queued', 'sent', 'delivered', 'read', 'failed', 'undelivered')),
  -- A code only (provider error number or ours), never a message.
  error_code text check (char_length(error_code) <= 40),
  cost_minor bigint not null default 0 check (cost_minor >= 0),
  currency text not null default 'XAF' check (currency = 'XAF'),
  -- Empty: the system (automatic reminders). Otherwise the person who sent it (test messages).
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, notification_id) references public.notifications (organization_id, id)
);
create index message_log_clinic on public.message_log (organization_id, created_at desc);
create unique index message_log_provider_id on public.message_log (provider, provider_message_id)
  where provider_message_id is not null;
alter table public.message_log enable row level security;
revoke all on public.message_log from public, anon, authenticated;
create trigger message_log_no_delete before delete on public.message_log
  for each row execute function private.forbid_delete();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.mask_phone(p_phone text) returns text
language sql immutable set search_path = '' as $$
  select left(p_phone, 5) || repeat('*', greatest(char_length(p_phone) - 7, 0)) || right(p_phone, 2);
$$;

-- What a clinic spent on messages this calendar month (UTC), in XAF.
create function private.message_month_spent(p_organization_id uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(l.cost_minor), 0)::bigint from public.message_log l
  where l.organization_id = p_organization_id and l.created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
$$;

-- Start one message: checks the number and the budget, then logs it as queued with its estimated cost. Over budget:
-- logged as failed (BUDGET_EXCEEDED, no cost) and not to be sent. Returns the senders the server function should use.
create function private.begin_message(p_organization_id uuid, p_facility_id uuid, p_patient_id uuid,
  p_notification_id uuid, p_channel text, p_template text, p_phone text, p_created_by uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_settings public.messaging_settings;
  v_price bigint;
  v_id uuid;
  v_over boolean;
begin
  if p_channel not in ('sms', 'whatsapp') or coalesce(p_phone, '') !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'INVALID_REQUEST';
  end if;
  -- One message at a time per clinic, so two sends cannot both pass the budget check.
  perform 1 from public.organizations o where o.id = p_organization_id for update;
  select * into v_settings from public.messaging_settings s where s.organization_id = p_organization_id;
  select p.cost_minor into v_price from private.message_prices p where p.channel = p_channel;
  v_over := v_settings.monthly_budget_minor is not null
            and private.message_month_spent(p_organization_id) + v_price > v_settings.monthly_budget_minor;
  insert into public.message_log (organization_id, facility_id, patient_id, notification_id, channel, template, to_masked,
      status, error_code, cost_minor, created_by)
    values (p_organization_id, p_facility_id, p_patient_id, p_notification_id, p_channel, p_template,
      private.mask_phone(p_phone), case when v_over then 'failed' else 'queued' end,
      case when v_over then 'BUDGET_EXCEEDED' end, case when v_over then 0 else v_price end, p_created_by)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'status', case when v_over then 'failed' else 'queued' end,
    'error_code', case when v_over then 'BUDGET_EXCEEDED' end,
    'sms_sender_name', v_settings.sms_sender_name, 'whatsapp_sender', v_settings.whatsapp_sender);
end $$;
revoke execute on function private.begin_message(uuid, uuid, uuid, uuid, text, text, text, uuid) from public;

-- ---------------------------------------------------------------------------
-- Settings: read and save (owner and clinic admin).
-- ---------------------------------------------------------------------------
create function public.get_messaging(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_s public.messaging_settings;
  v_spent bigint;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select * into v_s from public.messaging_settings s where s.organization_id = p_organization_id;
  v_spent := private.message_month_spent(p_organization_id);
  return jsonb_build_object(
    'sms_sender_name', v_s.sms_sender_name, 'whatsapp_sender', v_s.whatsapp_sender,
    'monthly_budget_minor', v_s.monthly_budget_minor, 'currency', 'XAF', 'row_version', coalesce(v_s.row_version, 0),
    'prices', (select jsonb_object_agg(p.channel, p.cost_minor) from private.message_prices p),
    'month', jsonb_build_object('spent_minor', v_spent,
      'count', (select count(*) from public.message_log l where l.organization_id = p_organization_id
                  and l.created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
                  and l.status <> 'failed'),
      'left_minor', case when v_s.monthly_budget_minor is not null then greatest(v_s.monthly_budget_minor - v_spent, 0) end));
end $$;

create function public.save_messaging_settings(p_organization_id uuid, p_row_version integer, p_sms_sender_name text,
  p_whatsapp_sender text, p_monthly_budget_minor bigint, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_name text := nullif(btrim(coalesce(p_sms_sender_name, '')), '');
  v_wa text := nullif(regexp_replace(coalesce(p_whatsapp_sender, ''), '[\s.-]', '', 'g'), '');
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'name', p_sms_sender_name,
                       'wa', p_whatsapp_sender, 'budget', p_monthly_budget_minor);
  v_existing jsonb;
  v_old public.messaging_settings;
  v_new public.messaging_settings;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('save_messaging_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if (v_name is not null and (v_name !~ '^[A-Za-z0-9 ]{3,11}$' or v_name !~ '[A-Za-z]'))
     or (v_wa is not null and v_wa !~ '^\+[1-9][0-9]{7,14}$')
     or (p_monthly_budget_minor is not null and p_monthly_budget_minor not between 0 and 100000000000)
     or p_row_version is null then
    raise exception 'INVALID_REQUEST';
  end if;
  perform 1 from public.organizations o where o.id = p_organization_id for update;
  select * into v_old from public.messaging_settings s where s.organization_id = p_organization_id;
  if coalesce(v_old.row_version, 0) <> p_row_version then raise exception 'CONFLICT'; end if;

  v_changes := private.diff(v_changes, 'sms_sender_name', v_old.sms_sender_name, v_name);
  v_changes := private.diff(v_changes, 'whatsapp_sender', v_old.whatsapp_sender, v_wa);
  v_changes := private.diff(v_changes, 'monthly_budget_minor', v_old.monthly_budget_minor, p_monthly_budget_minor);
  if v_changes <> '{}'::jsonb then
    insert into public.messaging_settings as s (organization_id, sms_sender_name, whatsapp_sender, monthly_budget_minor,
        updated_by)
      values (p_organization_id, v_name, v_wa, p_monthly_budget_minor, v_user)
      on conflict (organization_id) do update
        set sms_sender_name = excluded.sms_sender_name, whatsapp_sender = excluded.whatsapp_sender,
            monthly_budget_minor = excluded.monthly_budget_minor, updated_by = excluded.updated_by, updated_at = now(),
            row_version = s.row_version + 1
      returning * into v_new;
    perform private.write_audit(p_organization_id, null, 'clinic.messaging_settings', 'organization', p_organization_id,
      jsonb_build_object('changes', v_changes));
  end if;
  v_response := jsonb_build_object('row_version', coalesce(v_new.row_version, v_old.row_version, 0));
  perform private.idempotency_store('save_messaging_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- A test message, sent by the owner or clinic admin from Settings → Messages. The server function calls this as the
-- signed-in person (so the permission and audit are theirs), sends, then reports the outcome with finish_message.
-- ---------------------------------------------------------------------------
create function public.begin_test_message(p_organization_id uuid, p_channel text, p_phone text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'channel', p_channel, 'phone', p_phone);
  v_existing jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('begin_test_message', p_idempotency_key, v_request);
  if v_existing is not null then
    -- A retry: say what became of the first attempt instead of sending again.
    return v_existing || coalesce((select jsonb_build_object('status', l.status, 'error_code', l.error_code)
                                   from public.message_log l where l.id = (v_existing->>'id')::uuid), '{}'::jsonb)
                      || jsonb_build_object('repeated', true);
  end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  v_response := private.begin_message(p_organization_id, null, null, null, p_channel, 'test', p_phone, v_user)
    || jsonb_build_object('clinic_name', (select o.name from public.organizations o where o.id = p_organization_id),
                          'language', (select o.default_locale from public.organizations o where o.id = p_organization_id));
  perform private.write_audit(p_organization_id, null, 'message.test', 'message', (v_response->>'id')::uuid,
    jsonb_build_object('channel', p_channel, 'to', private.mask_phone(p_phone)));
  perform private.idempotency_store('begin_test_message', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Server functions only (service key): the provider's answer and its later delivery reports.
-- ---------------------------------------------------------------------------
create function public.finish_message(p_message_id uuid, p_provider text, p_provider_message_id text, p_error_code text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.message_log;
begin
  if p_provider not in ('twilio', 'fake') or char_length(coalesce(p_error_code, '')) > 40
     or (p_error_code is null and coalesce(p_provider_message_id, '') = '') then
    raise exception 'INVALID_REQUEST';
  end if;
  update public.message_log l
    set provider = p_provider, provider_message_id = case when p_error_code is null then p_provider_message_id end,
        status = case when p_error_code is null then 'sent' else 'failed' end, error_code = p_error_code,
        cost_minor = case when p_error_code is null then l.cost_minor else 0 end,
        sent_at = case when p_error_code is null then now() end, updated_at = now()
    where l.id = p_message_id and l.status = 'queued'
    returning * into v_row;
  if not found then raise exception 'INVALID_TRANSITION'; end if;
  if v_row.notification_id is not null then
    update public.notifications n
      set status = case when p_error_code is null then 'sent' else 'failed' end, error_code = p_error_code,
          provider_message_id = v_row.provider_message_id, sent_at = case when p_error_code is null then now() end,
          attempts = n.attempts + 1, updated_at = now()
      where n.id = v_row.notification_id and n.status = 'scheduled';
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status);
end $$;

-- A delivery report. Never goes backwards (read stays read); failed and undelivered are final. Unknown ids: ignored.
create function public.record_message_status(p_provider text, p_provider_message_id text, p_status text,
  p_error_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.message_log;
  v_rank jsonb := '{"queued": 0, "sent": 1, "delivered": 2, "read": 3, "failed": 4, "undelivered": 4}';
begin
  if p_provider not in ('twilio', 'fake') or p_status not in ('sent', 'delivered', 'read', 'failed', 'undelivered')
     or char_length(coalesce(p_error_code, '')) > 40 then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_row from public.message_log l
    where l.provider = p_provider and l.provider_message_id = p_provider_message_id for update;
  if not found or (v_rank->>v_row.status)::int >= (v_rank->>p_status)::int then
    return jsonb_build_object('changed', false);
  end if;
  update public.message_log l
    set status = p_status, error_code = coalesce(p_error_code, l.error_code), updated_at = now(),
        delivered_at = case when p_status in ('delivered', 'read') then coalesce(l.delivered_at, now()) else l.delivered_at end,
        read_at = case when p_status = 'read' then now() else l.read_at end
    where l.id = v_row.id;
  if v_row.notification_id is not null then
    update public.notifications n
      set status = case when p_status = 'undelivered' then 'failed' else p_status end,
          error_code = coalesce(p_error_code, n.error_code), updated_at = now(),
          delivered_at = case when p_status in ('delivered', 'read') then coalesce(n.delivered_at, now()) else n.delivered_at end,
          read_at = case when p_status = 'read' then now() else n.read_at end
      where n.id = v_row.notification_id and n.status in ('sent', 'delivered');
  end if;
  return jsonb_build_object('changed', true);
end $$;

-- ---------------------------------------------------------------------------
-- The log, for the owner and clinic admin. Patient names only for people who may read patients.
-- ---------------------------------------------------------------------------
create function public.list_message_log(p_organization_id uuid, p_from date, p_to date, p_channel text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_names boolean;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366
     or (p_channel is not null and p_channel not in ('sms', 'whatsapp')) then
    raise exception 'INVALID_DATES';
  end if;
  v_names := app.has_permission(p_organization_id, 'patient.read');
  return (
    with l as (
      select x.* from public.message_log x
      where x.organization_id = p_organization_id and (p_channel is null or x.channel = p_channel)
        and x.created_at >= p_from::timestamp at time zone 'UTC' and x.created_at < (p_to + 1)::timestamp at time zone 'UTC')
    select jsonb_build_object(
      'total', jsonb_build_object('count', count(*), 'cost_minor', coalesce(sum(l.cost_minor), 0),
        'sent', count(*) filter (where l.status in ('sent', 'delivered', 'read')),
        'delivered', count(*) filter (where l.status in ('delivered', 'read')),
        'failed', count(*) filter (where l.status in ('failed', 'undelivered'))),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'created_at', m.created_at, 'channel', m.channel,
                 'template', m.template, 'to', m.to_masked, 'status', m.status, 'error_code', m.error_code,
                 'cost_minor', m.cost_minor, 'provider', m.provider, 'patient_id', m.patient_id,
                 'patient_number', p.patient_number,
                 'patient_name', case when v_names and p.id is not null then upper(p.family_name) || ' ' || p.given_names end,
                 'sent_by', pr.full_name) order by m.created_at desc)
        from (select * from l order by l.created_at desc limit 500) m
        left join public.patients p on p.organization_id = m.organization_id and p.id = m.patient_id
        left join public.profiles pr on pr.id = m.created_by), '[]'::jsonb))
    from l);
end $$;

revoke execute on function public.get_messaging(uuid), public.save_messaging_settings(uuid, integer, text, text, bigint, text),
  public.begin_test_message(uuid, text, text, text), public.list_message_log(uuid, date, date, text) from public, anon;
grant execute on function public.get_messaging(uuid), public.save_messaging_settings(uuid, integer, text, text, bigint, text),
  public.begin_test_message(uuid, text, text, text), public.list_message_log(uuid, date, date, text) to authenticated;
revoke execute on function public.finish_message(uuid, text, text, text), public.record_message_status(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.finish_message(uuid, text, text, text), public.record_message_status(text, text, text, text)
  to service_role;
revoke execute on function private.mask_phone(text), private.message_month_spent(uuid) from public;
