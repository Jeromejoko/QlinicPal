-- Scheduled jobs run by the database (Supabase Cron), not by GitHub.
-- Spec: docs/feature-specs/jobs-in-database.md (TD-213, TD-220).
--
-- GitHub starts scheduled workflows when it can: between 16 and 23 December 2026 the "twice an hour" and "every
-- 10 minutes" schedules ran only 3 to 5 times a day, with gaps of up to about 10 hours, so reminders expired unsent.
-- Supabase Cron (pg_cron) runs inside the project, on time, at most one run of a job at a time.
--
--   * close-old-visits, at 7 and 37 minutes past each hour: select public.close_stale_visits(). Unchanged rules; the
--     function stays idempotent and service-only (the job runs as the database owner).
--   * send-reminders, every 10 minutes: private.request_reminder_sending() asks the send-reminders server function to
--     send what is due, with pg_net. The project address and its service key are read from Supabase Vault
--     (secrets qlinicpal_project_url and qlinicpal_service_role_key), put there by the owner: never in this file.
--     Until both are there, the job does nothing.
--
-- pg_cron, pg_net and Vault are Supabase extensions. Where they are missing (the test database), the functions are
-- still created and nothing is scheduled. No table, RLS, permission or audit change; no patient data is read here.

create or replace function private.request_reminder_sending() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_url text;
  v_key text;
  v_request bigint;
begin
  if to_regclass('vault.decrypted_secrets') is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    return jsonb_build_object('status', 'not_set_up', 'missing', 'extensions');
  end if;
  execute $q$select (select decrypted_secret from vault.decrypted_secrets where name = 'qlinicpal_project_url'),
                    (select decrypted_secret from vault.decrypted_secrets where name = 'qlinicpal_service_role_key')$q$
    into v_url, v_key;
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then
    return jsonb_build_object('status', 'not_set_up', 'missing', 'vault_secrets');
  end if;
  execute $q$select net.http_post(url := $1, body := '{}'::jsonb,
                     headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', $2,
                                                   'Authorization', 'Bearer ' || $2),
                     timeout_milliseconds := 120000)$q$
    into v_request using rtrim(v_url, '/') || '/functions/v1/send-reminders', v_key;
  return jsonb_build_object('status', 'requested', 'request_id', v_request);
end $$;

revoke execute on function private.request_reminder_sending() from public, anon, authenticated;

comment on function private.request_reminder_sending() is
  'Supabase Cron job send-reminders: asks the send-reminders server function to send due reminders (jobs-in-database.md).';

do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions where name = 'pg_net') then
    raise notice 'pg_cron or pg_net is not available here: no job scheduled (expected in the test database).';
    return;
  end if;
  create extension if not exists pg_cron;
  create extension if not exists pg_net with schema extensions;
  -- cron.schedule with an existing name replaces that job, so this is safe to run again.
  perform cron.schedule('close-old-visits', '7,37 * * * *', 'select public.close_stale_visits()');
  perform cron.schedule('send-reminders', '*/10 * * * *', 'select private.request_reminder_sending()');
end $$;
