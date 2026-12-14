-- QlinicPal: booking, moving or cancelling an appointment failed through the app with "DELETE requires a WHERE clause".
-- Supabase's API loads the safeupdate extension, which refuses a DELETE or UPDATE without WHERE, even on a temporary
-- table. private.sync_appointment_messages (20270122000001, 11.03 part 2) emptied its scratch table with a bare DELETE.
-- Replaced unchanged except that one line ("where true"). A database test now checks every function for this
-- (tests/db/safeupdate.test.ts).

create or replace function private.sync_appointment_messages(p_appointment_id uuid, p_with_confirmation boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.appointments;
  v_p public.patients;
  v_o public.organizations;
  v_tz text;
  v_channel text;
  v_sender text;
  v_row public.notifications;
  v_plan record;
  v_reason text;
  v_match boolean;
begin
  select * into v_a from public.appointments a where a.id = p_appointment_id;
  if not found then return; end if;
  select * into v_p from public.patients p where p.organization_id = v_a.organization_id and p.id = v_a.patient_id;
  select * into v_o from public.organizations o where o.id = v_a.organization_id;
  select f.timezone into v_tz from public.facilities f where f.id = v_a.facility_id;
  if v_a.status = 'booked' and v_p.status = 'active' and v_p.message_consent = 'yes' then
    v_channel := case v_p.message_channel when 'whatsapp' then 'whatsapp' else 'call' end;
  end if;
  if v_channel = 'whatsapp' then
    v_sender := case private.pick_sender(v_a.organization_id)->>'kind' when 'own' then 'clinic' else 'platform' end;
  end if;

  create temporary table if not exists pg_temp.message_plan (type text, scheduled_at timestamptz, expires_at timestamptz,
    taken boolean) on commit drop;
  delete from pg_temp.message_plan where true;
  if v_channel is not null then
    insert into pg_temp.message_plan
      select x.type, x.scheduled_at, x.expires_at, false
      from private.appointment_message_plan(v_a.starts_at, now(), v_tz, v_channel, v_o.message_confirmation,
                                            v_o.message_day_before, v_o.message_hour_before, v_o.message_evening_time) x;
  end if;

  for v_row in
    select * from public.notifications n where n.appointment_id = p_appointment_id and n.status = 'scheduled' for update
  loop
    select * into v_plan from pg_temp.message_plan m
      where m.type = v_row.type and not m.taken and v_row.channel = v_channel and v_row.patient_id = v_a.patient_id
        and v_row.target_at = v_a.starts_at;
    v_match := found;
    if v_match then
      update pg_temp.message_plan m set taken = true where m.type = v_row.type;
    end if;
    if v_channel is not null and v_row.channel = v_channel and v_row.patient_id = v_a.patient_id
       and v_row.target_at = v_a.starts_at and v_row.scheduled_at <= now() and v_row.expires_at > now()
       and (case v_row.type when 'appointment_confirmation' then v_o.message_confirmation
                            when 'appointment_day_before' then v_o.message_day_before
                            else v_o.message_hour_before end) then
      -- Already due and not sent yet: still wanted, kept as it is (the rules may no longer plan it: its moment passed).
      null;
    elsif v_match then
      -- Still wanted. The confirmation keeps its time; the others follow the rules (e.g. a new evening time).
      if v_row.type <> 'appointment_confirmation' and v_row.scheduled_at is distinct from v_plan.scheduled_at then
        update public.notifications n set scheduled_at = v_plan.scheduled_at, expires_at = v_plan.expires_at, updated_at = now()
          where n.id = v_row.id;
      end if;
    else
      v_reason := case
        when v_a.status <> 'booked' then 'appointment_' || v_a.status
        when v_row.patient_id <> v_a.patient_id then 'patient_merged'
        when v_p.status = 'merged' then 'patient_merged'
        when v_p.status <> 'active' then 'patient_inactive'
        when coalesce(v_p.message_consent, 'no') <> 'yes' then 'opted_out'
        when v_row.channel is distinct from v_channel then 'consent_changed'
        when v_row.target_at <> v_a.starts_at then 'appointment_moved'
        else 'settings_changed' end;
      update public.notifications n set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason, updated_at = now()
        where n.id = v_row.id;
    end if;
  end loop;

  for v_plan in select * from pg_temp.message_plan m where not m.taken loop
    continue when v_plan.type = 'appointment_confirmation' and not p_with_confirmation;
    -- Already sent (or failed, or expired) for this appointment time: never planned twice.
    continue when exists (select 1 from public.notifications n where n.appointment_id = p_appointment_id
      and n.type = v_plan.type and n.target_at = v_a.starts_at and n.status not in ('scheduled', 'cancelled'));
    insert into public.notifications (organization_id, facility_id, patient_id, type, appointment_id, target_at, channel,
        sender, scheduled_at, expires_at)
      values (v_a.organization_id, v_a.facility_id, v_a.patient_id, v_plan.type, v_a.id, v_a.starts_at, v_channel,
        v_sender, v_plan.scheduled_at, v_plan.expires_at);
  end loop;
end $$;
