-- Error monitoring without medical data (TD-016; docs/feature-specs/td-016-error-monitoring.md; ADR 0003).
-- A platform table: it holds no clinic and no person. Nobody signed in can read it; it is read in the Supabase
-- dashboard and by the daily check. Reports are cleaned in the browser and again here.

create table public.app_errors (
  id bigint generated always as identity primary key,
  day date not null default (now() at time zone 'utc')::date,
  fingerprint text not null check (fingerprint ~ '^[a-z0-9]{1,32}$'),
  kind text not null check (kind in ('screen', 'unhandled', 'unexpected_answer', 'server_function')),
  message text not null check (char_length(message) <= 300),
  stack text check (char_length(stack) <= 2000),
  route text check (char_length(route) <= 200),
  app_version text check (char_length(app_version) <= 40),
  browser text check (char_length(browser) <= 40),
  occurrences integer not null default 1 check (occurrences > 0),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (day, fingerprint)
);
alter table public.app_errors enable row level security;
revoke all on public.app_errors from anon, authenticated;
comment on table public.app_errors is 'Cleaned error reports, one row per fingerprint per day (TD-016). No person, clinic or patient.';

-- Removes what could identify a person or a patient. p_digits: shortest run of digits replaced by "#".
create function app.scrub_error_text(p_text text, p_digits integer) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(p_text, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g'),
               '"[^"]*"|''[^'']*''|«[^»]*»', '"…"', 'g'),
             '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', ':id', 'g'),
           '[0-9]{' || p_digits || ',}', '#', 'g'),
         '[\u0001-\u0008\u000B-\u001F]', '', 'g');
$$;

create function public.report_client_error(p_kind text, p_fingerprint text, p_message text, p_stack text,
  p_route text, p_app_version text, p_browser text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_message text := left(app.scrub_error_text(split_part(coalesce(p_message, ''), E'\n', 1), 3), 300);
  v_stack text := left(app.scrub_error_text(p_stack, 7), 2000);
  -- The address keeps only its path; every number and id becomes ":id".
  v_route text := left(regexp_replace(app.scrub_error_text(split_part(split_part(coalesce(p_route, ''), '?', 1), '#', 1), 1),
                  '#', ':id', 'g'), 200);
begin
  if auth.uid() is null then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_kind not in ('screen', 'unhandled', 'unexpected_answer') or p_fingerprint !~ '^[a-z0-9]{1,32}$' then
    raise exception 'INVALID_REQUEST';
  end if;

  update public.app_errors set occurrences = occurrences + 1, last_seen_at = now()
  where day = v_day and fingerprint = p_fingerprint;
  if found then
    return;
  end if;
  -- A flood of different errors (or of made-up reports) stops at 500 rows a day.
  if (select count(*) from public.app_errors where day = v_day) >= 500 then
    return;
  end if;
  delete from public.app_errors where day < v_day - 90;
  insert into public.app_errors (day, fingerprint, kind, message, stack, route, app_version, browser)
  values (v_day, p_fingerprint, p_kind, v_message, v_stack, nullif(v_route, ''),
          left(regexp_replace(coalesce(p_app_version, ''), '[^A-Za-z0-9._-]', '', 'g'), 40),
          left(regexp_replace(coalesce(p_browser, ''), '[^A-Za-z0-9 ._-]', '', 'g'), 40))
  on conflict (day, fingerprint) do update set occurrences = public.app_errors.occurrences + 1, last_seen_at = now();
end;
$$;
revoke execute on function public.report_client_error(text, text, text, text, text, text, text) from public, anon;
grant execute on function public.report_client_error(text, text, text, text, text, text, text) to authenticated;
revoke execute on function app.scrub_error_text(text, integer) from public;
-- Server functions record their own unexpected failures with their service-role key: the function's name and the
-- error's type only (never its message, which could hold an email).
create function public.report_server_error(p_source text, p_error_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_message text := left(regexp_replace(coalesce(p_source, '') || ': ' || coalesce(p_error_name, 'Error'), '[^A-Za-z0-9 :._-]', '', 'g'), 100);
  v_fingerprint text := left(md5('server_function|' || v_message), 20);
begin
  insert into public.app_errors (day, fingerprint, kind, message)
  values (v_day, v_fingerprint, 'server_function', v_message)
  on conflict (day, fingerprint) do update set occurrences = public.app_errors.occurrences + 1, last_seen_at = now();
end;
$$;
revoke execute on function public.report_server_error(text, text) from public, anon, authenticated;
grant execute on function public.report_server_error(text, text) to service_role;
