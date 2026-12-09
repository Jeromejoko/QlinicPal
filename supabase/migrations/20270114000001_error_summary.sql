-- TD-181: the daily error check (.github/workflows/error-check.yml) reads its counts through this function, called with
-- the project's service key, so the scheduled job needs no Supabase account token. Counts only: no message, stack or
-- address leaves the database (docs/runbooks/error-monitoring.md). Same counts as scripts/error-summary.sql, which stays
-- for reading by hand.
create function public.error_summary() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'kinds', count(*)::int,
    'total', coalesce(sum(e.occurrences), 0)::int,
    'new_kinds', (count(*) filter (where not exists (
       select 1 from public.app_errors o where o.fingerprint = e.fingerprint and o.day < e.day)))::int)
  from public.app_errors e
  where e.last_seen_at > now() - interval '24 hours';
$$;

revoke execute on function public.error_summary() from public, anon, authenticated;
grant execute on function public.error_summary() to service_role;
