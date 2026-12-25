-- TD-277: the daily error check (.github/workflows/error-check.yml) also reads how the database jobs went.
-- Spec: docs/feature-specs/jobs-in-database.md ("Alerts").
--
-- public.job_health(), called with the project's service key, answers with counts and times only:
--   * for each expected Supabase Cron job (close-old-visits, send-reminders): whether it is scheduled and active, its
--     runs and failed runs in the last 24 hours, its last successful run, and "late" when it has not succeeded for
--     longer than it should (2 hours for close-old-visits, 1 hour for send-reminders);
--   * which of the two Vault secrets the reminder job needs are missing or empty (names only, never a value);
--   * how many calls to the send-reminders server function failed in the last 24 hours (pg_net answers: an error, a
--     timeout or a status other than 2xx). A cron run of send-reminders "succeeds" as soon as it has asked, so a failing
--     server function shows only here.
-- No job message, address or key leaves the database. pg_cron, pg_net and Vault are read with dynamic SQL, so the
-- function exists where they are missing (the test database) and says so ('cron_available' false).

create function public.job_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_jobs jsonb := '[]'::jsonb;
  v_missing text[] := array[]::text[];
  v_http jsonb := null;
  v_cron boolean := to_regclass('cron.job') is not null and to_regclass('cron.job_run_details') is not null;
begin
  if v_cron then
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object(
          'name', e.name,
          'scheduled', j.jobid is not null,
          'active', coalesce(j.active, false),
          'runs', coalesce(r.runs, 0),
          'failed', coalesce(r.failed, 0),
          'last_success_at', r.last_success_at,
          'late', j.jobid is null or not coalesce(j.active, false)
                  or coalesce(r.last_success_at, '-infinity'::timestamptz) < now() - e.max_gap)
        order by e.name), '[]'::jsonb)
      from (values ('close-old-visits', interval '2 hours'), ('send-reminders', interval '1 hour')) as e(name, max_gap)
      left join cron.job j on j.jobname = e.name
      left join lateral (
        select count(*) filter (where d.start_time > now() - interval '24 hours')::int as runs,
               count(*) filter (where d.start_time > now() - interval '24 hours' and d.status = 'failed')::int as failed,
               max(d.end_time) filter (where d.status = 'succeeded') as last_success_at
        from cron.job_run_details d where d.jobid = j.jobid) r on true
    $q$ into v_jobs;
  end if;

  if to_regclass('vault.decrypted_secrets') is null then
    v_missing := array['qlinicpal_project_url', 'qlinicpal_service_role_key'];
  else
    execute $q$
      select coalesce(array_agg(n.name order by n.name), array[]::text[])
      from unnest(array['qlinicpal_project_url', 'qlinicpal_service_role_key']) as n(name)
      where not exists (select 1 from vault.decrypted_secrets s where s.name = n.name and coalesce(s.decrypted_secret, '') <> '')
    $q$ into v_missing;
  end if;

  -- pg_net keeps its answers for a few hours only; the reminder job is its only user in this project.
  if to_regclass('net._http_response') is not null then
    execute $q$
      select jsonb_build_object('total', count(*)::int,
        'failed', (count(*) filter (where r.error_msg is not null or coalesce(r.timed_out, false)
                                     or r.status_code is null or r.status_code not between 200 and 299))::int)
      from net._http_response r where r.created > now() - interval '24 hours'
    $q$ into v_http;
  end if;

  return jsonb_build_object('cron_available', v_cron, 'jobs', v_jobs, 'secrets_missing', to_jsonb(v_missing),
                            'reminder_calls', v_http);
end $$;

revoke execute on function public.job_health() from public, anon, authenticated;
grant execute on function public.job_health() to service_role;

comment on function public.job_health() is
  'TD-277: how the Supabase Cron jobs went (counts and times only), read by the daily error check.';
