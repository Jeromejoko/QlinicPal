-- Backlog 14 Dec 2026, task 18: send patient reminders automatically, WhatsApp first, SMS if WhatsApp fails.
-- Spec: docs/feature-specs/backlog-2026-12-14-task18-automatic-reminders.md
--
-- The reminders themselves are already planned by 11.03 part 2 (booking confirmation, day-before reminder, 1-hour
-- reminder, follow-up recall), only for patients who agreed. This adds:
--   * a per-clinic switch "send reminders automatically" (off until the owner turns it on: messages cost money);
--   * claim_due_reminders, which the send-reminders server function calls every few minutes: it hands out the due
--     reminders, each already logged and checked against the budget;
--   * SMS fallback: a WhatsApp reminder that failed (at sending, or later as undelivered) is sent once by SMS;
--     a patient without WhatsApp (the "call" list) gets an SMS instead of a call.
-- The manual "Send on WhatsApp" list stays: what is not sent automatically is still there.

alter table public.messaging_settings add column auto_send boolean not null default false;

-- ---------------------------------------------------------------------------
-- The switch (owner and clinic admin).
-- ---------------------------------------------------------------------------
create function public.set_auto_reminders(p_organization_id uuid, p_on boolean, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'on', p_on);
  v_existing jsonb;
  v_old boolean;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_auto_reminders', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_on is null then raise exception 'INVALID_REQUEST'; end if;
  perform 1 from public.organizations o where o.id = p_organization_id for update;
  select s.auto_send into v_old from public.messaging_settings s where s.organization_id = p_organization_id;
  if v_old is distinct from p_on then
    insert into public.messaging_settings as s (organization_id, auto_send, updated_by) values (p_organization_id, p_on, v_user)
      on conflict (organization_id) do update
        set auto_send = excluded.auto_send, updated_by = excluded.updated_by, updated_at = now(), row_version = s.row_version + 1;
    perform private.write_audit(p_organization_id, null, 'clinic.auto_reminders', 'organization', p_organization_id,
      jsonb_build_object('on', p_on));
  end if;
  v_response := jsonb_build_object('auto_send', p_on);
  perform private.idempotency_store('set_auto_reminders', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.set_auto_reminders(uuid, boolean, text) from public, anon;
grant execute on function public.set_auto_reminders(uuid, boolean, text) to authenticated;

-- get_messaging also says whether automatic sending is on.
create or replace function public.get_messaging(p_organization_id uuid) returns jsonb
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
    'auto_send', coalesce(v_s.auto_send, false),
    'prices', (select jsonb_object_agg(p.channel, p.cost_minor) from private.message_prices p),
    'month', jsonb_build_object('spent_minor', v_spent,
      'count', (select count(*) from public.message_log l where l.organization_id = p_organization_id
                  and l.created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
                  and l.status <> 'failed'),
      'left_minor', case when v_s.monthly_budget_minor is not null then greatest(v_s.monthly_budget_minor - v_spent, 0) end));
end $$;

-- ---------------------------------------------------------------------------
-- Hand out due reminders to the sending function (service key only). Each one comes back already logged (queued)
-- with its estimated cost, the number to use and what the text needs (first name only, D6). Never anything medical.
-- ---------------------------------------------------------------------------
create function public.claim_due_reminders(p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_n record;
  v_channel text;
  v_phone text;
  v_price bigint;
  v_begun jsonb;
  v_jobs jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'INVALID_REQUEST'; end if;
  -- An attempt left "queued" for 15 minutes was interrupted: count it as failed (no cost) so the reminder is tried again.
  update public.message_log l set status = 'failed', error_code = 'TIMEOUT', cost_minor = 0, updated_at = now()
    where l.status = 'queued' and l.notification_id is not null and l.created_at < now() - interval '15 minutes';

  for v_n in
    select n.*, p.whatsapp_phone, p.phone_primary, p.given_names, p.family_name, coalesce(p.message_language, 'fr') as language,
           s.monthly_budget_minor,
           exists (select 1 from public.message_log w where w.notification_id = n.id and w.channel = 'whatsapp'
                     and w.error_code is distinct from 'TIMEOUT') as tried_whatsapp
    from public.notifications n
    join public.messaging_settings s on s.organization_id = n.organization_id and s.auto_send
    join public.patients p on p.organization_id = n.organization_id and p.id = n.patient_id
    where n.expires_at > now()
      and p.status = 'active' and p.message_consent = 'yes'
      and not exists (select 1 from public.message_log q where q.notification_id = n.id and q.status = 'queued')
      and (
        -- Due and never tried (an interrupted attempt does not count: it is tried again).
        (n.status = 'scheduled' and n.scheduled_at <= now()
         and not exists (select 1 from public.message_log a where a.notification_id = n.id
                           and a.error_code is distinct from 'TIMEOUT'))
        -- SMS fallback: WhatsApp was tried by the provider and failed, and no SMS was tried yet.
        or (n.status = 'failed' and n.channel = 'whatsapp'
            and exists (select 1 from public.message_log w where w.notification_id = n.id and w.channel = 'whatsapp'
                          and w.status in ('failed', 'undelivered') and coalesce(w.error_code, '') not in ('BUDGET_EXCEEDED', 'TIMEOUT'))
            and not exists (select 1 from public.message_log m where m.notification_id = n.id and m.channel = 'sms')))
    order by n.scheduled_at
    limit p_limit
    for update of n skip locked
  loop
    -- WhatsApp first, to the patient's WhatsApp number; otherwise (no WhatsApp, or it failed) an SMS to their phone.
    if v_n.channel = 'whatsapp' and not v_n.tried_whatsapp and v_n.whatsapp_phone is not null then
      v_channel := 'whatsapp';
      v_phone := v_n.whatsapp_phone;
    else
      v_channel := 'sms';
      v_phone := coalesce(v_n.phone_primary, v_n.whatsapp_phone);
    end if;
    -- No number to text: the reminder stays on the list to send or call by hand.
    continue when v_phone is null;
    -- Over budget: not sent, and not logged again and again; it stays on the list to send by hand.
    select p.cost_minor into v_price from private.message_prices p where p.channel = v_channel;
    continue when v_n.monthly_budget_minor is not null
      and private.message_month_spent(v_n.organization_id) + v_price > v_n.monthly_budget_minor;

    v_begun := private.begin_message(v_n.organization_id, v_n.facility_id, v_n.patient_id, v_n.id, v_channel, v_n.type,
      v_phone, null);
    continue when v_begun->>'status' <> 'queued';
    v_jobs := v_jobs || jsonb_build_object(
      'message_id', v_begun->>'id', 'notification_id', v_n.id, 'type', v_n.type, 'channel', v_channel, 'phone', v_phone,
      'language', v_n.language,
      'first_name', coalesce(nullif(split_part(btrim(v_n.given_names), ' ', 1), ''), v_n.family_name),
      'target_at', v_n.target_at,
      'clinic_name', (select o.name from public.organizations o where o.id = v_n.organization_id),
      'site_phone', (select f.phone from public.facilities f where f.id = v_n.facility_id),
      'timezone', (select f.timezone from public.facilities f where f.id = v_n.facility_id),
      'sms_sender_name', v_begun->>'sms_sender_name', 'whatsapp_sender', v_begun->>'whatsapp_sender');
  end loop;
  return v_jobs;
end $$;
revoke execute on function public.claim_due_reminders(integer) from public, anon, authenticated;
grant execute on function public.claim_due_reminders(integer) to service_role;

-- ---------------------------------------------------------------------------
-- finish_message: a reminder that failed on WhatsApp can now be sent again by SMS (failed → sent).
-- ---------------------------------------------------------------------------
create or replace function public.finish_message(p_message_id uuid, p_provider text, p_provider_message_id text,
  p_error_code text) returns jsonb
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
          provider_message_id = v_row.provider_message_id,
          sent_at = case when p_error_code is null then now() else n.sent_at end,
          attempts = least(n.attempts + 1, 20), updated_at = now()
      where n.id = v_row.notification_id and n.status in ('scheduled', 'failed');
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status);
end $$;

-- record_message_status: a late report on an earlier attempt (e.g. WhatsApp "undelivered" after the SMS fallback was
-- sent) updates the log, but not the reminder, which follows its latest attempt.
create or replace function public.record_message_status(p_provider text, p_provider_message_id text, p_status text,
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
  if v_row.notification_id is not null
     and not exists (select 1 from public.message_log later where later.notification_id = v_row.notification_id
                       and later.created_at > v_row.created_at) then
    update public.notifications n
      set status = case when p_status = 'undelivered' then 'failed' else p_status end,
          error_code = coalesce(p_error_code, n.error_code), updated_at = now(),
          delivered_at = case when p_status in ('delivered', 'read') then coalesce(n.delivered_at, now()) else n.delivered_at end,
          read_at = case when p_status = 'read' then now() else n.read_at end
      where n.id = v_row.notification_id and n.status in ('sent', 'delivered');
  end if;
  return jsonb_build_object('changed', true);
end $$;

create index message_log_notification on public.message_log (notification_id) where notification_id is not null;
