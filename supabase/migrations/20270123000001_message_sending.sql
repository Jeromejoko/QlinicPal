-- QlinicPal: reminders to send by hand and the sending log (feature 11.03, part 3 of 5)
-- Spec: docs/feature-specs/11.03-reminders-to-send.md
-- Reception sends due reminders from the clinic's own WhatsApp (a wa.me link opened in the browser) or calls the
-- patient, and marks them here. No message text is stored: the browser writes it at the moment of sending.

-- ---------------------------------------------------------------------------
-- What is due now at a site, and what was done there today (for "undo").
-- ---------------------------------------------------------------------------
create function private.message_to_send_json(p_n public.notifications) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_n.id, 'type', p_n.type, 'channel', p_n.channel, 'status', p_n.status, 'target_at', p_n.target_at,
    'scheduled_at', p_n.scheduled_at, 'expires_at', p_n.expires_at, 'sent_at', p_n.sent_at, 'error_code', p_n.error_code,
    'done_by', (select pr.full_name from public.profiles pr where pr.id = p_n.sent_by),
    'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
    -- D6: the message names the patient by their first name only.
    'first_name', coalesce(nullif(split_part(btrim(p.given_names), ' ', 1), ''), p.family_name),
    'phone', case p_n.channel when 'whatsapp' then p.whatsapp_phone else coalesce(p.whatsapp_phone, p.phone_primary) end,
    'language', p.message_language)
  from public.patients p
  where p.organization_id = p_n.organization_id and p.id = p_n.patient_id;
$$;

create function public.list_messages_to_send(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  v_today := (now() at time zone v_tz)::date;
  return jsonb_build_object(
    'clinic_name', (select o.name from public.organizations o where o.id = p_organization_id),
    'site_phone', (select f.phone from public.facilities f where f.id = p_facility_id),
    'timezone', v_tz,
    'due', coalesce((
      select jsonb_agg(private.message_to_send_json(n) order by n.target_at, n.scheduled_at)
      from (select * from public.notifications n
            where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.status = 'scheduled'
              and n.scheduled_at <= now() and n.expires_at > now()
            order by n.target_at limit 500) n), '[]'::jsonb),
    'done', coalesce((
      select jsonb_agg(private.message_to_send_json(n) order by n.updated_at desc)
      from (select * from public.notifications n
            where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.sent_by is not null
              and n.status in ('sent', 'failed') and (n.updated_at at time zone v_tz)::date = v_today
            order by n.updated_at desc limit 200) n), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Mark a due reminder: WhatsApp "sent"; call "sent" (reached) or "no_answer" (counts as failed).
-- ---------------------------------------------------------------------------
create function public.mark_message_sent(p_organization_id uuid, p_notification_id uuid, p_outcome text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'id', p_notification_id, 'outcome', p_outcome);
  v_existing jsonb;
  v_n public.notifications;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('mark_message_sent', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  select * into v_n from public.notifications n
    where n.organization_id = p_organization_id and n.id = p_notification_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_n.facility_id);
  if p_outcome is null or p_outcome not in ('sent', 'no_answer') or (v_n.channel = 'whatsapp' and p_outcome <> 'sent') then
    raise exception 'INVALID_REQUEST';
  end if;
  -- Only a reminder that is due now: not one already marked, cancelled, expired or not yet due.
  if v_n.status <> 'scheduled' or v_n.scheduled_at > now() or v_n.expires_at <= now() then
    raise exception 'CONFLICT';
  end if;

  update public.notifications n set
      status = case p_outcome when 'sent' then 'sent' else 'failed' end,
      sender = case n.channel when 'whatsapp' then 'manual' end,
      sent_at = case p_outcome when 'sent' then now() end,
      error_code = case p_outcome when 'no_answer' then 'no_answer' end,
      sent_by = auth.uid(), attempts = n.attempts + 1, updated_at = now()
    where n.id = v_n.id returning * into v_n;
  perform private.write_audit(p_organization_id, v_n.facility_id, 'notification.sent', 'notification', v_n.id,
    jsonb_build_object('type', v_n.type, 'channel', v_n.channel, 'outcome', p_outcome));

  v_response := jsonb_build_object('id', v_n.id, 'status', v_n.status);
  perform private.idempotency_store('mark_message_sent', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Undo a mark the same day (site time), while the reminder has not expired. It is planned again, then checked
-- against the rules: if the appointment was cancelled meanwhile, it is cancelled with that reason.
-- ---------------------------------------------------------------------------
create function public.undo_message_sent(p_organization_id uuid, p_notification_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'id', p_notification_id);
  v_existing jsonb;
  v_n public.notifications;
  v_tz text;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('undo_message_sent', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  select * into v_n from public.notifications n
    where n.organization_id = p_organization_id and n.id = p_notification_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_n.facility_id);
  select f.timezone into v_tz from public.facilities f where f.id = v_n.facility_id;
  if v_n.sent_by is null or v_n.status not in ('sent', 'failed') or v_n.expires_at <= now()
     or (v_n.updated_at at time zone v_tz)::date <> (now() at time zone v_tz)::date then
    raise exception 'CONFLICT';
  end if;
  -- A newer reminder of the same kind was planned meanwhile (e.g. the appointment moved).
  if exists (select 1 from public.notifications n where n.status = 'scheduled' and n.id <> v_n.id
             and ((v_n.appointment_id is not null and n.appointment_id = v_n.appointment_id and n.type = v_n.type)
                  or (v_n.follow_up_id is not null and n.follow_up_id = v_n.follow_up_id))) then
    raise exception 'CONFLICT';
  end if;

  update public.notifications n set status = 'scheduled', sent_at = null, sent_by = null, error_code = null,
      sender = case n.channel when 'whatsapp' then
        case private.pick_sender(p_organization_id)->>'kind' when 'own' then 'clinic' else 'platform' end end,
      updated_at = now()
    where n.id = v_n.id;
  if v_n.appointment_id is not null then
    perform private.sync_appointment_messages(v_n.appointment_id, false);
  else
    perform private.sync_follow_up_messages(v_n.follow_up_id);
  end if;
  select * into v_n from public.notifications n where n.id = v_n.id;
  perform private.write_audit(p_organization_id, v_n.facility_id, 'notification.undo', 'notification', v_n.id,
    jsonb_build_object('type', v_n.type, 'channel', v_n.channel));

  v_response := jsonb_build_object('id', v_n.id, 'status', private.notification_status(v_n));
  perform private.idempotency_store('undo_message_sent', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- The owner's sending log. Counts only; failures without patient names (admins do not read patients).
-- "Today" and "this month" are per site, in the site's time zone.
-- ---------------------------------------------------------------------------
create function public.get_message_log(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  return (
    with n as (
      select x.*, f.timezone as tz, (now() at time zone f.timezone)::date as today,
             (coalesce(x.sent_at, x.updated_at) at time zone f.timezone)::date as done_on,
             (x.expires_at at time zone f.timezone)::date as expired_on
      from public.notifications x join public.facilities f on f.id = x.facility_id
      where x.organization_id = p_organization_id
        and greatest(coalesce(x.sent_at, x.updated_at), x.expires_at) > now() - interval '62 days')
    select jsonb_build_object(
      'today', jsonb_build_object(
        'whatsapp', count(*) filter (where n.channel = 'whatsapp' and n.status in ('sent', 'delivered', 'read') and n.done_on = n.today),
        'called', count(*) filter (where n.channel = 'call' and n.status = 'sent' and n.done_on = n.today),
        'failed', count(*) filter (where n.status = 'failed' and n.done_on = n.today),
        'missed', count(*) filter (where n.status in ('scheduled', 'expired') and n.expires_at <= now() and n.expired_on = n.today),
        'waiting', count(*) filter (where n.status = 'scheduled' and n.scheduled_at <= now() and n.expires_at > now())),
      'month', jsonb_build_object(
        'manual', count(*) filter (where n.sender = 'manual' and n.status in ('sent', 'delivered', 'read')
                                     and date_trunc('month', n.done_on) = date_trunc('month', n.today)),
        'platform', count(*) filter (where n.sender = 'platform' and n.status in ('sent', 'delivered', 'read')
                                       and date_trunc('month', n.done_on) = date_trunc('month', n.today)),
        'clinic', count(*) filter (where n.sender = 'clinic' and n.status in ('sent', 'delivered', 'read')
                                     and date_trunc('month', n.done_on) = date_trunc('month', n.today)),
        'called', count(*) filter (where n.channel = 'call' and n.status = 'sent'
                                     and date_trunc('month', n.done_on) = date_trunc('month', n.today)),
        'failed', count(*) filter (where n.status = 'failed' and date_trunc('month', n.done_on) = date_trunc('month', n.today))),
      -- Delivery is only known for automatic sending (part 4): none yet means no rate.
      'delivery_rate', (select round(100.0 * count(*) filter (where m.status in ('delivered', 'read'))
                                    / nullif(count(*), 0))::int
                        from n m where m.sender in ('platform', 'clinic') and m.status in ('sent', 'delivered', 'read')
                          and date_trunc('month', m.done_on) = date_trunc('month', m.today)),
      'failures', coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'type', m.type, 'channel', m.channel, 'at', m.updated_at,
                 'error_code', m.error_code, 'timezone', m.tz) order by m.updated_at desc)
        from (select * from n where n.status = 'failed' and n.updated_at > now() - interval '30 days'
              order by n.updated_at desc limit 20) m), '[]'::jsonb))
    from n);
end $$;

-- ---------------------------------------------------------------------------
-- QlinicPal's cost tracking: messages sent per clinic in a month (UTC month). Service key only, like error_summary.
-- ---------------------------------------------------------------------------
create function public.message_usage_summary(p_month date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('organization_id', x.organization_id, 'clinic', x.name,
           'platform', x.platform, 'clinic_sender', x.clinic_sender, 'manual', x.manual, 'called', x.called)
           order by x.name), '[]'::jsonb)
  from (
    select o.id as organization_id, o.name,
      count(*) filter (where n.sender = 'platform') as platform,
      count(*) filter (where n.sender = 'clinic') as clinic_sender,
      count(*) filter (where n.sender = 'manual') as manual,
      count(*) filter (where n.channel = 'call') as called
    from public.notifications n join public.organizations o on o.id = n.organization_id
    where n.status in ('sent', 'delivered', 'read')
      and n.sent_at >= date_trunc('month', p_month)::timestamp at time zone 'UTC'
      and n.sent_at < (date_trunc('month', p_month) + interval '1 month')::timestamp at time zone 'UTC'
    group by o.id, o.name) x;
$$;

revoke execute on function public.list_messages_to_send(uuid, uuid), public.mark_message_sent(uuid, uuid, text, text),
  public.undo_message_sent(uuid, uuid, text), public.get_message_log(uuid) from public, anon;
grant execute on function public.list_messages_to_send(uuid, uuid), public.mark_message_sent(uuid, uuid, text, text),
  public.undo_message_sent(uuid, uuid, text), public.get_message_log(uuid) to authenticated;
revoke execute on function public.message_usage_summary(date) from public, anon, authenticated;
grant execute on function public.message_usage_summary(date) to service_role;
revoke execute on function private.message_to_send_json from public;
