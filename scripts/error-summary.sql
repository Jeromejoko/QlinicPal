-- TD-016: what the daily check counts (.github/workflows/error-check.yml). Counts only: no message leaves the database.
select count(*)::int as kinds,
       coalesce(sum(e.occurrences), 0)::int as total,
       (count(*) filter (where not exists (
          select 1 from public.app_errors o where o.fingerprint = e.fingerprint and o.day < e.day)))::int as new_kinds
from public.app_errors e
where e.last_seen_at > now() - interval '24 hours';
