-- Screen standard, phase 3 (docs/feature-specs/screen-standard-phase-3.md, ADR 0013): the consultation.
-- Needs human review. No note, payment or visit is changed or deleted by this migration.
--   1. "Finish" is one command: it signs the note (or keeps the draft), sends the tests to the lab and moves the ticket:
--      Finished, Tests today, or Come back another day.
--   2. Tests today: the ticket goes back to Waiting with the same number, "At lab" then "Results ready". Its payment decision
--      stands: no second consultation fee.
--   3. Tests of a note not signed yet can go to the lab. A test asked after its request passed the payment gate opens a
--      request of its own, so it is paid for like any other.
--   4. The consultation page gets the visit before this one; opening a visit's checked results counts as the doctor opening them.
--   5. Backlog: older lab requests carry the visit's short number.
-- The app works before and after this migration.

-- ── 1. Sent for tests, back in Waiting ───────────────────────────────────────────────────────────────────────
alter table public.visits add column at_lab_since timestamptz;
comment on column public.visits.at_lab_since is
  'Set by finish_consultation (Tests today) while the patient waits for results; cleared when a doctor takes them again or the visit ends.';

-- Only meaningful in Waiting. A patient already seen has not "left before being seen", and their visit is not cancelled: a
-- doctor finishes it, or the desk closes it from Backlog the next day.
create function private.visits_at_lab_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.at_lab_since is not null and old.status = 'checked_in' and new.status = 'cancelled' then
    raise exception 'INVALID_TRANSITION';
  end if;
  if new.status <> 'checked_in' then new.at_lab_since := null; end if;
  return new;
end $$;
create trigger visits_at_lab_rules before update of status on public.visits
  for each row when (old.at_lab_since is not null) execute function private.visits_at_lab_rules();

-- The next day: a person closes them (outcome "left open", bills issued), and the nightly job leaves them in Backlog.
create or replace function private.close_visit_left_open(p_visit public.visits, p_user uuid, p_by text) returns public.visits
language plpgsql set search_path = '' as $$
declare
  v_visit public.visits := p_visit;
  v_column text := private.board_column(p_visit);
begin
  if v_column in ('checked_in', 'waiting') and p_visit.at_lab_since is null then
    update public.visits v set status = 'cancelled', cancelled_at = now(), cancel_reason = 'left_without_being_seen',
        left_reason = 'left_before_seen', left_queue_at = now(), next_stop = null, updated_at = now(),
        row_version = v.row_version + 1
      where v.id = p_visit.id returning * into v_visit;
  else
    perform private.issue_visit_bills(v_visit, p_user);
    update public.visits v set
        status = 'clinically_closed', with_membership_id = null,
        outcome = case when v.status = 'clinically_closed' then v.outcome else 'left_open' end,
        closed_at = coalesce(v.closed_at, now()), closed_by = coalesce(v.closed_by, p_user),
        left_reason = 'finished', left_queue_at = now(), next_stop = null, after_lab = false, after_pharmacy = false,
        updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit.id returning * into v_visit;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (v_visit.organization_id, v_visit.facility_id, v_visit.id, 'left_queue', p_user,
            jsonb_build_object('reason', v_visit.left_reason, 'earlier', true, 'by', p_by));
  perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'visit.close_earlier', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'from', v_column, 'day', v_visit.ticket_date, 'by', p_by));
  return v_visit;
end $$;

create or replace function public.close_stale_visits() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.appointments;
  v_v public.visits;
  v_missed integer := 0;
  v_left integer := 0;
  v_closed integer := 0;
  v_skipped integer := 0;
begin
  for v_a in
    select a.* from public.appointments a
    join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
    where a.status = 'booked'
      and ((a.starts_at at time zone f.timezone)::date < (now() at time zone f.timezone)::date
           or ((a.starts_at at time zone f.timezone)::date = (now() at time zone f.timezone)::date and private.site_day_over(f)))
    order by a.starts_at
    for update of a skip locked
  loop
    update public.appointments a set status = 'no_show', updated_at = now(), row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (v_a.organization_id, v_a.facility_id, v_a.id, 'no_show', null, jsonb_build_object('by', 'end_of_day'));
    perform private.write_audit(v_a.organization_id, v_a.facility_id, 'appointment.no_show', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('by', 'end_of_day')));
    v_missed := v_missed + 1;
  end loop;

  for v_v in
    select v.* from public.visits v
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where v.ticket_date < (now() at time zone f.timezone)::date
      and private.board_column(v) in ('checked_in', 'waiting', 'after')
      and v.outcome is distinct from 'left_open' and v.at_lab_since is null
    order by v.ticket_date, v.checked_in_at
    for update of v skip locked
  loop
    begin
      perform private.close_visit_left_open(v_v, null, 'end_of_day');
      if private.board_column(v_v) = 'after' then v_closed := v_closed + 1; else v_left := v_left + 1; end if;
    exception when others then
      v_skipped := v_skipped + 1;
    end;
  end loop;

  return jsonb_build_object('closed', v_closed, 'left_queue', v_left, 'no_show', v_missed, 'skipped', v_skipped,
    'to_close', (select count(*) from public.visits v
                 join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
                 where private.board_column(v) <> 'done' and v.outcome is distinct from 'left_open'
                   and (v.ticket_date < (now() at time zone f.timezone)::date
                        or (v.ticket_date = (now() at time zone f.timezone)::date and private.site_day_over(f)))));
end $$;

-- 'at_lab' until every test is checked or cancelled, then 'results_ready'; null when nobody is waiting for tests (or all
-- were cancelled). It never blocks: a doctor may take the patient at any time.
create function private.visit_lab_wait(p_visit public.visits) returns text
language sql stable set search_path = '' as $$
  select case
    when p_visit.at_lab_since is null then null
    when count(*) filter (where o.board_stage in ('payment', 'take_sample', 'enter_result', 'check_result')) > 0 then 'at_lab'
    when count(*) filter (where o.board_stage in ('give_result', 'done')) > 0 then 'results_ready' end
  from public.lab_orders o where o.visit_id = p_visit.id;
$$;

-- ── 2. The tests of a note ───────────────────────────────────────────────────────────────────────────────────
-- A note may have more than one request: tests asked once the first request is settled are a new request, with its own payment.
alter table public.lab_orders drop constraint lab_orders_note_id_key;
create index lab_orders_note on public.lab_orders (note_id) where note_id is not null;

-- Brings the lab in line with a note's tests: orders those not ordered yet, cancels those taken off and not sampled. A test
-- someone cancelled with a reason is not ordered again by the same note.
-- Called when a note is signed (as before) and when Finish sends the tests of a draft. The caller holds the note's lock.
create function private.sync_note_lab_orders(p_note public.clinical_notes, p_content jsonb, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_order public.lab_orders;
  v_wanted jsonb;
  v_new jsonb;
  v_x jsonb;
  v_item public.lab_order_items;
  v_info text;
  v_urgent boolean;
  v_cancelled integer;
begin
  -- One entry per catalogue test (the first request for it wins).
  select coalesce(jsonb_agg(r.value order by r.ordinality), '[]'::jsonb) into v_wanted
  from jsonb_array_elements(coalesce(p_content -> 'requests', '[]'::jsonb)) with ordinality r
  where r.value ? 'test_id' and not exists (
    select 1 from jsonb_array_elements(p_content -> 'requests') with ordinality e
    where e.ordinality < r.ordinality and e.value ->> 'test_id' = r.value ->> 'test_id');
  perform 1 from public.lab_orders o where o.note_id = p_note.id order by o.created_at, o.id for update;

  -- Taken off the note, not sampled yet.
  for v_order in select * from public.lab_orders o where o.note_id = p_note.id order by o.created_at, o.id loop
    v_cancelled := 0;
    for v_item in select * from public.lab_order_items it where it.order_id = v_order.id and it.status = 'requested'
                  and not exists (select 1 from jsonb_array_elements(v_wanted) w where (w.value ->> 'test_id')::uuid = it.test_id)
                  for update loop
      perform private.cancel_lab_item_row(v_item, 'amended', p_user);
      v_cancelled := v_cancelled + 1;
    end loop;
    if v_cancelled > 0 then
      update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
      perform private.lab_order_audit(v_order, 'patient.lab_order', jsonb_build_object('added', 0, 'cancelled', v_cancelled));
    end if;
  end loop;

  select coalesce(jsonb_agg(w.value order by w.ordinality), '[]'::jsonb),
         coalesce(bool_or((w.value ->> 'urgent')::boolean), false)
    into v_new, v_urgent
    from jsonb_array_elements(v_wanted) with ordinality w
    where not exists (select 1 from public.lab_order_items it join public.lab_orders o on o.id = it.order_id
                      where o.note_id = p_note.id and (it.status <> 'cancelled' or it.cancel_reason <> 'amended')
                        and it.test_id = (w.value ->> 'test_id')::uuid);
  if jsonb_array_length(v_new) = 0 then return; end if;

  -- The note's request, while nobody has decided its payment; otherwise a new one.
  select * into v_order from public.lab_orders o
    where o.note_id = p_note.id and o.gate_outcome is null and o.cancelled_at is null
    order by o.created_at desc, o.id desc limit 1;
  if v_order.id is null then
    select left(string_agg(coalesce(d.value ->> 'code' || ' ', '') || (d.value ->> 'label'), '; ' order by d.ordinality), 300)
      into v_info from jsonb_array_elements(coalesce(p_content -> 'diagnoses', '[]'::jsonb)) with ordinality d;
    insert into public.lab_orders (organization_id, facility_id, visit_id, patient_id, order_number, source, note_id, requested_by,
        clinical_info, urgent)
      values (p_note.organization_id, p_note.facility_id, p_note.visit_id, p_note.patient_id,
        private.lab_order_number(p_note.organization_id, p_note.facility_id), 'consultation', p_note.id, p_user,
        nullif(v_info, ''), v_urgent)
      returning * into v_order;
  end if;
  for v_x in select value from jsonb_array_elements(v_new) loop
    perform private.add_lab_item(v_order, (v_x ->> 'test_id')::uuid, v_x ->> 'note', p_user);
  end loop;
  update public.lab_orders o set urgent = o.urgent or v_urgent, row_version = o.row_version + 1
    where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_order',
    jsonb_build_object('added', jsonb_array_length(v_new), 'cancelled', 0));
end $$;

create or replace function private.lab_orders_from_note() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_note public.clinical_notes;
begin
  select * into v_note from public.clinical_notes n where n.id = new.note_id;
  if v_note.kind = 'consultation' then perform private.sync_note_lab_orders(v_note, new.content, new.signed_by); end if;
  return new;
end $$;

-- ── 3. Finish: "What happens next?" ──────────────────────────────────────────────────────────────────────────
-- p_note: {id, row_version, content, sign}, or null when there is nothing to save. All or nothing: a note that cannot be
-- signed leaves the ticket where it is.
create function public.finish_consultation(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_next text, p_outcome text, p_note jsonb, p_follow_up jsonb,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version, 'next', p_next,
                       'outcome', p_outcome, 'note', p_note, 'follow_up', p_follow_up);
  v_existing jsonb;
  v_visit public.visits;
  v_note public.clinical_notes;
  v_sign boolean := false;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('finish_consultation', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.close_clinical');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.visit_board(v_visit) not in ('consultation', 'follow_up') then raise exception 'NOT_A_CONSULTATION'; end if;
  if private.visit_stage(v_visit) <> 'with_doctor' then raise exception 'INVALID_TRANSITION'; end if;
  if p_next is null or p_next not in ('finished', 'tests_today', 'come_back')
     or (p_next = 'come_back') <> (p_follow_up is not null)
     or (p_note is not null and jsonb_typeof(p_note) <> 'object') then
    raise exception 'INVALID_REQUEST';
  end if;

  if p_note is not null then
    begin
      v_sign := p_next <> 'tests_today' and coalesce((p_note ->> 'sign')::boolean, false);
      select * into v_note from public.clinical_notes n
        where n.organization_id = p_organization_id and n.id = (p_note ->> 'id')::uuid and n.visit_id = p_visit_id
          and n.kind = 'consultation';
    exception when invalid_text_representation then
      raise exception 'INVALID_REQUEST';
    end;
    if v_note.id is null then raise exception 'NOT_FOUND'; end if;
    if v_sign then
      -- Signing sends the tests to the lab and the medicines to the pharmacy, as before.
      perform public.sign_note(p_organization_id, v_note.id, (p_note ->> 'row_version')::integer, p_note -> 'content',
                               p_idempotency_key || ':sign');
    else
      -- The draft stays its author's alone; only its tests go to the lab (save_note_draft checks lab.request).
      perform public.save_note_draft(p_organization_id, v_note.id, (p_note ->> 'row_version')::integer, p_note -> 'content',
                                     p_idempotency_key || ':save');
      select * into v_note from public.clinical_notes n where n.id = v_note.id for update;
      perform private.sync_note_lab_orders(v_note, v_note.draft, v_user);
    end if;
    select * into v_visit from public.visits v where v.id = p_visit_id;
  end if;

  if p_next = 'tests_today' then
    if not exists (select 1 from public.lab_orders o where o.visit_id = p_visit_id
                   and o.board_stage in ('payment', 'take_sample', 'enter_result', 'check_result')) then
      raise exception 'TESTS_REQUIRED';
    end if;
    update public.visits v set status = 'checked_in', waiting_for = 'doctor', at_lab_since = now(),
        assigned_membership_id = coalesce(v.with_membership_id, v.assigned_membership_id), with_membership_id = null,
        updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit_id returning * into v_visit;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (p_organization_id, v_visit.facility_id, p_visit_id, 'returned_to_queue', v_user, jsonb_build_object('at_lab', true));
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.moved', 'visit', p_visit_id,
      jsonb_build_object('ticket', private.service_label(v_visit), 'from', 'with_doctor', 'to', 'waiting', 'at_lab', true));
    v_response := private.visit_json(v_visit) || jsonb_build_object('stage', private.visit_stage(v_visit), 'follow_up', null);
  else
    v_response := public.close_consultation(p_organization_id, p_visit_id, v_visit.row_version, p_outcome, null, p_follow_up,
                                            p_idempotency_key || ':close');
  end if;
  v_response := v_response || jsonb_build_object('next', p_next, 'signed', v_sign);
  perform private.idempotency_store('finish_consultation', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 4. The consultation page ─────────────────────────────────────────────────────────────────────────────────
-- The visit before this one, at a site the reader may open: its day and type and, when its consultation is signed, the
-- reason, the diagnoses and the medicines. Never a draft.
create function private.last_visit_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('visit_id', v.id, 'date', v.ticket_date, 'visit_type', v.visit_type,
    'complaint', c.content ->> 'complaint',
    'diagnoses', coalesce((select jsonb_agg(d.value ->> 'label' order by d.ordinality)
                           from jsonb_array_elements(c.content -> 'diagnoses') with ordinality d), '[]'::jsonb),
    'medicines', case when c.content is null then null else
                 coalesce((select jsonb_agg(m.value ->> 'medicine' order by m.ordinality)
                           from jsonb_array_elements(c.content -> 'prescriptions') with ordinality m), '[]'::jsonb) end)
  from public.visits v
  left join lateral (
    select cv.content from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    where n.visit_id = v.id and n.kind = 'consultation' and n.current_version > 0
    order by cv.signed_at desc limit 1) c on true
  where v.organization_id = p_visit.organization_id and v.patient_id = p_visit.patient_id and v.id <> p_visit.id
    and v.status <> 'cancelled' and v.checked_in_at < p_visit.checked_in_at
    and app.can_access_facility(p_visit.organization_id, v.facility_id)
  order by v.checked_in_at desc limit 1;
$$;

create or replace function public.open_visit_notes(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_patient from public.patients p where p.id = v_visit.patient_id;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'patient.notes_open', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'notes', 'ticket', v_visit.ticket_number));
  return jsonb_build_object(
    'visit', private.visit_json(v_visit) || jsonb_build_object('closed_at', v_visit.closed_at, 'outcome', v_visit.outcome,
      'facility_name', (select f.name from public.facilities f where f.id = v_visit.facility_id),
      'timezone', (select f.timezone from public.facilities f where f.id = v_visit.facility_id)),
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number, 'family_name', v_patient.family_name,
      'given_names', v_patient.given_names, 'sex', v_patient.sex, 'date_of_birth', v_patient.date_of_birth,
      'dob_is_estimated', v_patient.dob_is_estimated),
    'allergies', coalesce((select jsonb_agg(jsonb_build_object('label', b.label, 'severity', b.severity) order by b.label)
                           from public.patient_background_items b
                           where b.organization_id = p_organization_id and b.patient_id = v_patient.id and b.kind = 'allergy'
                             and b.removed_at is null), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(private.note_json(n) order by n.started_at)
                       from public.clinical_notes n
                       where n.visit_id = v_visit.id and (n.current_version > 0 or n.author_user_id = auth.uid())), '[]'::jsonb),
    'can_write_consultation', app.has_permission(p_organization_id, 'visit.close_clinical')
                              and app.has_permission(p_organization_id, 'clinical.write'),
    'can_write_nursing', app.has_permission(p_organization_id, 'triage.record')
                         and app.has_permission(p_organization_id, 'clinical.write'),
    'can_prescribe', app.has_permission(p_organization_id, 'prescription.create'),
    -- Screen standard, phase 3: what Finish needs, and the visit before this one.
    'finish', jsonb_build_object('stage', private.visit_stage(v_visit), 'service', v_visit.service,
      'service_label', private.service_label(v_visit), 'lab_wait', private.visit_lab_wait(v_visit),
      'doctor_membership_id', coalesce(v_visit.with_membership_id, v_visit.assigned_membership_id),
      'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id)),
    'last_visit', private.last_visit_json(v_visit));
end $$;

create or replace function public.list_visit_lab_orders(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
  v_order uuid;
begin
  perform private.require_user();
  if not ((app.has_permission(p_organization_id, 'clinical.read') and app.has_permission(p_organization_id, 'clinical.write'))
          or app.has_permission(p_organization_id, 'lab.worklist.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  -- The doctor who asked reads the checked results here: they leave the Laboratory board (as with the report).
  if private.can_read_lab_results(p_organization_id) then
    for v_order in select o.id from public.lab_orders o where o.visit_id = p_visit_id and o.requested_by = auth.uid() loop
      perform private.lab_result_opened(v_order);
    end loop;
  end if;
  return coalesce((select jsonb_agg(
             case when private.can_read_lab_results(p_organization_id) then private.lab_order_reader_json(o.id)
                  else private.lab_order_json(o.id) end order by o.created_at)
           from public.lab_orders o where o.visit_id = p_visit_id), '[]'::jsonb);
end $$;

-- ── 5. The board and the Backlog ─────────────────────────────────────────────────────────────────────────────
create or replace function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.reception_board_uat(p_organization_id, p_facility_id);
  v_fee bigint := private.visit_type_fee(p_organization_id, 'follow_up');
begin
  -- Expected: a follow-up's card or appointment carries its follow-up (and, for a card, its type, doctor and price).
  v_board := jsonb_set(v_board, '{booked}', coalesce((
    select jsonb_agg(case
        when f.id is null then x.e
        when c.id is null then x.e || jsonb_build_object('follow_up_id', f.id, 'lab_results', private.follow_up_json(f) -> 'lab_results')
        else x.e || jsonb_build_object('appointment_type', 'follow_up', 'follow_up_id', f.id, 'membership_id', c.membership_id,
               'doctor_name', (select pr.full_name from public.memberships m
                               join public.profiles pr on pr.id = m.user_id where m.id = c.membership_id),
               'fee_minor', coalesce(v_fee, 0), 'pay_first', private.pay_first(p_organization_id, v_fee),
               'price_missing', private.billing_in_use(p_organization_id) and v_fee is null,
               'lab_results', private.follow_up_json(f) -> 'lab_results') end
      order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'booked', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.walk_in_cards c on c.id = nullif(x.e ->> 'walk_in_id', '')::uuid
    left join public.follow_ups f on f.organization_id = p_organization_id
      and (f.id = c.follow_up_id or (c.id is null and f.appointment_id = nullif(x.e ->> 'appointment_id', '')::uuid))),
    '[]'::jsonb));
  -- Today's visits that came from a follow-up: Results not ready / ready (it never blocks).
  v_board := jsonb_set(v_board, '{visits}', coalesce((
    select jsonb_agg(case when f.id is null then x.e
                          else x.e || jsonb_build_object('follow_up_id', f.id,
                                 'lab_results', private.follow_up_json(f) -> 'lab_results') end order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'visits', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.follow_ups f on f.organization_id = p_organization_id
      and f.arrived_visit_id = nullif(x.e ->> 'visit_id', '')::uuid), '[]'::jsonb));
  -- Sent for tests today and back in Waiting: "At lab" until every result is checked, then "Results ready".
  v_board := jsonb_set(v_board, '{visits}', coalesce((
    select jsonb_agg(case when v.id is null then x.e
                          else x.e || jsonb_build_object('at_lab_since', v.at_lab_since, 'lab_wait', private.visit_lab_wait(v)) end
                     order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'visits', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.visits v on v.organization_id = p_organization_id and v.at_lab_since is not null
      and v.id = nullif(x.e ->> 'visit_id', '')::uuid), '[]'::jsonb));
  -- The Laboratory tab: every request still on the Laboratory board, whoever asked for it and whatever its day.
  return v_board || jsonb_build_object('lab_open', (
    select count(*) from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and o.board_stage not in ('done', 'cancelled')));
end $$;

create or replace function public.list_backlog(p_organization_id uuid, p_facility_id uuid, p_board text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_items jsonb;
  v_due jsonb := '[]'::jsonb;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.assign')
          or app.has_permission(p_organization_id, 'lab.worklist.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_board is null or p_board not in ('consultation', 'follow_up', 'lab') then raise exception 'INVALID_REQUEST'; end if;
  if p_board = 'lab' then
    perform private.require_permission(p_organization_id, 'lab.worklist.read');
  else
    perform private.require_appointment_view(p_organization_id);
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;

  if p_board = 'consultation' then
    select coalesce(jsonb_agg(x.j order by x.starts_at), '[]'::jsonb) into v_items from (
      select a.starts_at, jsonb_build_object('kind', 'appointment', 'board', 'consultation',
               'day', (a.starts_at at time zone v_tz)::date,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'doctor_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                               where m.id = a.membership_id)) || private.appointment_json(a) as j
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
        and a.appointment_type in ('consultation', 'procedure')
        and (a.starts_at at time zone v_tz)::date > v_today
      order by a.starts_at limit 500) x;
  elsif p_board = 'follow_up' then
    select coalesce(jsonb_agg(x.j order by x.sort_day nulls first, x.starts_at nulls last, x.created_at), '[]'::jsonb)
      into v_items from (
      select coalesce((a.starts_at at time zone v_tz)::date, f.due_on) as sort_day, a.starts_at, f.created_at,
             jsonb_build_object('kind', 'follow_up', 'board', 'follow_up',
               'day', coalesce((a.starts_at at time zone v_tz)::date, f.due_on),
               'overdue', coalesce((a.starts_at at time zone v_tz)::date, f.due_on) < v_today,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'visit_date', v.ticket_date,
               'asked_by', (select pr.full_name from public.profiles pr where pr.id = f.created_by))
             || private.follow_up_json(f) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      join public.visits v on v.organization_id = f.organization_id and v.id = f.visit_id
      left join public.appointments a on a.id = f.appointment_id and a.status = 'booked'
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id
        and private.follow_up_status(f) in ('to_book', 'booked')
        and (f.due_on is null or coalesce((a.starts_at at time zone v_tz)::date, f.due_on) <> v_today)
        and not exists (select 1 from public.walk_in_cards c where c.follow_up_id = f.id and c.removed_at is null)
      union all
      select (a.starts_at at time zone v_tz)::date, a.starts_at, a.created_at,
             jsonb_build_object('kind', 'appointment', 'board', 'follow_up', 'day', (a.starts_at at time zone v_tz)::date,
               'overdue', false, 'when', 'time',
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'doctor_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                               where m.id = a.membership_id)) || private.appointment_json(a)
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
        and a.appointment_type = 'follow_up' and (a.starts_at at time zone v_tz)::date > v_today
        and not exists (select 1 from public.follow_ups f where f.appointment_id = a.id)
      limit 500) x;
    select coalesce(jsonb_agg(x.j order by x.created_at), '[]'::jsonb) into v_due from (
      select f.created_at, jsonb_build_object('kind', 'follow_up', 'board', 'follow_up', 'day', f.due_on,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary)
             || private.follow_up_json(f) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id and f.due_on = v_today
        and private.follow_up_status(f) = 'to_book'
        and not exists (select 1 from public.walk_in_cards c where c.follow_up_id = f.id and c.removed_at is null)
      limit 500) x;
  else
    select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_items from (
      select o.urgent, o.created_at, jsonb_build_object('kind', 'lab_order', 'board', 'lab',
               'day', (o.created_at at time zone v_tz)::date)
             || private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id)
             -- The visit's short number (C-007); the long request number stays on the request and its report.
             || jsonb_build_object('service_label', (select coalesce(private.service_label(vv), vv.after_lab_label)
                                                     from public.visits vv where vv.id = o.visit_id)) as j
      from public.lab_orders o
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id and o.board_stage = 'payment'
        and (o.created_at at time zone v_tz)::date < v_today
      order by o.created_at limit 500) x;
  end if;
  return jsonb_build_object('board', p_board, 'today', v_today, 'items', v_items, 'due_today', v_due,
                            'count', jsonb_array_length(v_items));
end $$;

-- ── Access ───────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function public.finish_consultation(uuid, uuid, integer, text, text, jsonb, jsonb, text) from public, anon;
grant execute on function public.finish_consultation(uuid, uuid, integer, text, text, jsonb, jsonb, text) to authenticated;
revoke execute on function private.visits_at_lab_rules(), private.visit_lab_wait(public.visits),
  private.sync_note_lab_orders(public.clinical_notes, jsonb, uuid), private.last_visit_json(public.visits)
  from public, anon, authenticated;
