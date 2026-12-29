-- Only for tests. Consultations checked in with the payment neither made nor decided: before 20270329000001 (ADR 0019) every one
-- started so. The app's commands refuse that now, but such visits exist in every updated clinic (and after a Free refused), and
-- many tests need one with its bill still due. These two stand for the older commands, with the same arguments; everything else
-- is the real code. The rule itself is tested in today-check-in.test.ts, with the real commands.
create schema test_support;
grant usage on schema test_support to authenticated;

do $$
declare
  v_def text := pg_get_functiondef('private.arrive'::regproc);
begin
  if position('if v_unpaid > 0 then' in v_def) = 0 then raise exception 'private.arrive changed: update undecided-visits.sql'; end if;
  v_def := replace(replace(v_def, 'if v_unpaid > 0 then', 'if false then'), 'FUNCTION private.arrive(', 'FUNCTION test_support.arrive(');
  execute replace(v_def, 'perform private.log_check_in(v_visit, v_code, v_note, v_user);', '');
end $$;

create function test_support.arrive_visit(
  p_org uuid, p_facility uuid, p_appointment uuid, p_version integer, p_walk_in uuid, p_urgent boolean, p_settle text, p_method text,
  p_provider text, p_reference text, p_payer_kind text, p_payer_name text, p_due_on date, p_key text, p_reason text default null,
  p_approver uuid default null
) returns jsonb language sql security definer set search_path = '' as $$
  select test_support.arrive(p_org, p_facility, p_appointment, p_version, p_walk_in, null, p_urgent, p_settle, null, p_method, p_provider,
    p_reference, p_payer_kind, p_payer_name, p_due_on, null, p_reason, p_approver, true, p_key, auth.uid());
$$;

create function test_support.check_in_patient(p_org uuid, p_facility uuid, p_patient uuid, p_type text, p_priority text, p_waiting text,
  p_department uuid, p_assigned uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_response jsonb;
begin
  perform set_config('app.check_in_asks', 'on', true);
  v_response := public.check_in_patient(p_org, p_facility, p_patient, p_type, p_priority, p_waiting, p_department, p_assigned, p_key);
  perform set_config('app.check_in_asks', '', true);
  return v_response;
end $$;
grant execute on function test_support.arrive_visit, test_support.check_in_patient to authenticated;
