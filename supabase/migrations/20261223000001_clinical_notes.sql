-- Group 7: consultation page (05.04), complaint and symptoms (05.05), examination (05.06), signing and amendment
-- history (05.14). Spec: docs/feature-specs/05.04-05.06-05.14-consultation-signing.md.
-- A signed version is never changed or deleted; an amendment is a new version pointing to the previous one.
-- Clinical text never goes to the audit log.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.clinical_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  visit_id uuid not null,
  author_user_id uuid not null references public.profiles (id),
  author_membership_id uuid not null,
  kind text not null check (kind in ('consultation', 'nursing')),
  status text not null default 'draft' check (status in ('draft', 'signed', 'amending')),
  -- The text being written: the first draft, or an amendment. Seen only by the author.
  draft jsonb,
  amend_reason text check (char_length(amend_reason) between 1 and 200),
  current_version integer not null default 0,
  started_at timestamptz not null default now(),
  -- Started after the visit had ended.
  late_entry boolean not null default false,
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (visit_id, author_user_id, kind),
  check ((status = 'draft') = (current_version = 0)),
  check ((status = 'amending') = (amend_reason is not null)),
  check ((status = 'signed') = (draft is null)),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, author_membership_id) references public.memberships (organization_id, id)
);
create index clinical_notes_visit on public.clinical_notes (visit_id);
create index clinical_notes_patient on public.clinical_notes (patient_id);

create table public.clinical_note_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  note_id uuid not null,
  version integer not null check (version > 0),
  content jsonb not null,
  signed_by uuid not null references public.profiles (id),
  signed_at timestamptz not null default now(),
  -- Null for version 1; the reason for every later version.
  amendment_reason text check (char_length(amendment_reason) between 1 and 200),
  unique (note_id, version),
  check ((version = 1) = (amendment_reason is null)),
  foreign key (organization_id, note_id) references public.clinical_notes (organization_id, id)
);
create trigger clinical_note_versions_append_only before update or delete on public.clinical_note_versions
  for each row execute function private.forbid_change();

alter table public.clinical_notes enable row level security;
alter table public.clinical_note_versions enable row level security;
revoke all on public.clinical_notes, public.clinical_note_versions from anon, authenticated;

-- A merged patient's notes follow their visits to the record that is kept (02.10).
create function private.move_merged_notes() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.clinical_notes n set patient_id = new.merged_into_patient_id, updated_at = now()
    where n.organization_id = new.organization_id and n.patient_id = new.id;
  return new;
end $$;
create trigger patients_move_notes after update of status on public.patients
  for each row when (new.status = 'merged' and old.status is distinct from 'merged')
  execute function private.move_merged_notes();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- The five parts of a note, trimmed; empty parts are null. Anything else is refused.
create function private.note_content(p_content jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_value text;
  v_out jsonb := '{}'::jsonb;
  v_limit integer;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from jsonb_object_keys(p_content) k
             where k not in ('complaint', 'history', 'examination', 'assessment', 'plan')) then
    raise exception 'INVALID_REQUEST';
  end if;
  foreach v_key in array array['complaint', 'history', 'examination', 'assessment', 'plan'] loop
    if p_content ? v_key and jsonb_typeof(p_content -> v_key) not in ('string', 'null') then raise exception 'INVALID_REQUEST'; end if;
    v_value := nullif(btrim(p_content ->> v_key), '');
    v_limit := case v_key when 'complaint' then 500 else 5000 end;
    if char_length(v_value) > v_limit then raise exception 'NOTE_TOO_LONG'; end if;
    v_out := v_out || jsonb_build_object(v_key, v_value);
  end loop;
  return v_out;
end $$;

-- Writing a note of this kind: doctors write consultations, nurses (and doctors) nursing notes.
create function private.require_note_kind(p_organization_id uuid, p_kind text) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_clinical_reader(p_organization_id);
  if p_kind = 'consultation' then
    perform private.require_permission(p_organization_id, 'visit.close_clinical');
  elsif p_kind = 'nursing' then
    perform private.require_permission(p_organization_id, 'triage.record');
  else
    raise exception 'INVALID_REQUEST';
  end if;
end $$;

-- A note as a reader sees it: others never see a draft; the author also gets their draft.
create function private.note_json(p_note public.clinical_notes) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_note.id, 'visit_id', p_note.visit_id, 'kind', p_note.kind,
    'author_name', (select pr.full_name from public.profiles pr where pr.id = p_note.author_user_id),
    'is_mine', p_note.author_user_id = auth.uid(), 'status', p_note.status, 'late_entry', p_note.late_entry,
    'started_at', p_note.started_at, 'current_version', p_note.current_version, 'row_version', p_note.row_version,
    'draft', case when p_note.author_user_id = auth.uid() then p_note.draft end,
    'amend_reason', case when p_note.author_user_id = auth.uid() then p_note.amend_reason end,
    'versions', coalesce((select jsonb_agg(jsonb_build_object(
        'version', v.version, 'content', v.content, 'signed_at', v.signed_at, 'amendment_reason', v.amendment_reason,
        'signed_by_name', (select pr.full_name from public.profiles pr where pr.id = v.signed_by)) order by v.version desc)
      from public.clinical_note_versions v where v.note_id = p_note.id), '[]'::jsonb));
$$;

-- The author's note, locked, with the checks every change needs.
create function private.lock_my_note(p_organization_id uuid, p_note_id uuid, p_row_version integer) returns public.clinical_notes
language plpgsql set search_path = '' as $$
declare
  v_note public.clinical_notes;
begin
  select * into v_note from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_note.facility_id);
  if v_note.author_user_id <> auth.uid() then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_note_kind(p_organization_id, v_note.kind);
  if v_note.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  return v_note;
end $$;

create function private.note_audit(p_note public.clinical_notes, p_action text, p_extra jsonb default '{}'::jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  perform private.write_audit(p_note.organization_id, p_note.facility_id, p_action, 'patient', p_note.patient_id,
    jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = p_note.patient_id),
                       'section', p_note.kind,
                       'ticket', (select v.ticket_number from public.visits v where v.id = p_note.visit_id)) || p_extra);
end $$;

-- ---------------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------------
create function public.open_visit_notes(p_organization_id uuid, p_visit_id uuid) returns jsonb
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
    'notes', coalesce((select jsonb_agg(private.note_json(n) order by n.started_at)
                       from public.clinical_notes n
                       where n.visit_id = v_visit.id and (n.current_version > 0 or n.author_user_id = auth.uid())), '[]'::jsonb),
    'can_write_consultation', app.has_permission(p_organization_id, 'visit.close_clinical')
                              and app.has_permission(p_organization_id, 'clinical.write'),
    'can_write_nursing', app.has_permission(p_organization_id, 'triage.record')
                         and app.has_permission(p_organization_id, 'clinical.write'));
end $$;

-- ---------------------------------------------------------------------------
-- Writing
-- ---------------------------------------------------------------------------
-- Opens the person's note of this kind for the visit, starting it if needed.
create function public.start_note(p_organization_id uuid, p_visit_id uuid, p_kind text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'kind', p_kind);
  v_existing jsonb;
  v_visit public.visits;
  v_member uuid;
  v_note public.clinical_notes;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_note', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_note_kind(p_organization_id, p_kind);
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_member := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status = 'cancelled' then raise exception 'VISIT_CANCELLED'; end if;
  insert into public.clinical_notes (organization_id, facility_id, patient_id, visit_id, author_user_id, author_membership_id, kind,
      draft, late_entry)
    values (p_organization_id, v_visit.facility_id, v_visit.patient_id, v_visit.id, v_user, v_member, p_kind, '{}'::jsonb,
      v_visit.status = 'clinically_closed')
    on conflict (visit_id, author_user_id, kind) do nothing
    returning * into v_note;
  if v_note.id is null then
    select * into v_note from public.clinical_notes n where n.visit_id = v_visit.id and n.author_user_id = v_user and n.kind = p_kind;
  else
    perform private.note_audit(v_note, 'patient.note_start');
  end if;
  v_response := private.note_json(v_note);
  perform private.idempotency_store('start_note', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.save_note_draft(p_organization_id uuid, p_note_id uuid, p_row_version integer, p_content jsonb,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'version', p_row_version, 'content', p_content);
  v_existing jsonb;
  v_note public.clinical_notes;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_note_draft', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_note := private.lock_my_note(p_organization_id, p_note_id, p_row_version);
  if v_note.status = 'signed' then raise exception 'INVALID_TRANSITION'; end if;
  update public.clinical_notes n set draft = private.note_content(p_content), updated_at = now(), row_version = n.row_version + 1
    where n.id = v_note.id returning * into v_note;
  v_response := private.note_json(v_note);
  perform private.idempotency_store('save_note_draft', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Saves the text and signs it as a new version, in one step.
create function public.sign_note(p_organization_id uuid, p_note_id uuid, p_row_version integer, p_content jsonb,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'version', p_row_version, 'content', p_content);
  v_existing jsonb;
  v_note public.clinical_notes;
  v_content jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('sign_note', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_note := private.lock_my_note(p_organization_id, p_note_id, p_row_version);
  perform private.require_permission(p_organization_id, 'clinical.sign');
  if v_note.status = 'signed' then raise exception 'INVALID_TRANSITION'; end if;
  v_content := private.note_content(p_content);
  if v_content ->> 'complaint' is null then raise exception 'COMPLAINT_REQUIRED'; end if;
  if v_note.status = 'amending' and v_content = (select v.content from public.clinical_note_versions v
                                                 where v.note_id = v_note.id and v.version = v_note.current_version) then
    raise exception 'NOTHING_TO_CHANGE';
  end if;
  insert into public.clinical_note_versions (organization_id, note_id, version, content, signed_by, amendment_reason)
    values (p_organization_id, v_note.id, v_note.current_version + 1, v_content, v_user, v_note.amend_reason);
  update public.clinical_notes n set status = 'signed', draft = null, amend_reason = null, current_version = n.current_version + 1,
      updated_at = now(), row_version = n.row_version + 1
    where n.id = v_note.id returning * into v_note;
  perform private.note_audit(v_note, 'patient.note_sign', jsonb_build_object('version', v_note.current_version));
  v_response := private.note_json(v_note);
  perform private.idempotency_store('sign_note', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.start_amendment(p_organization_id uuid, p_note_id uuid, p_row_version integer, p_reason text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_note public.clinical_notes;
  v_reason text := nullif(btrim(p_reason), '');
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('start_amendment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_note := private.lock_my_note(p_organization_id, p_note_id, p_row_version);
  perform private.require_permission(p_organization_id, 'clinical.amend');
  if v_note.status <> 'signed' then raise exception 'INVALID_TRANSITION'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 200 then raise exception 'INVALID_REASON'; end if;
  update public.clinical_notes n set status = 'amending', amend_reason = v_reason,
      draft = (select v.content from public.clinical_note_versions v where v.note_id = n.id and v.version = n.current_version),
      updated_at = now(), row_version = n.row_version + 1
    where n.id = v_note.id returning * into v_note;
  perform private.note_audit(v_note, 'patient.note_amend');
  v_response := private.note_json(v_note);
  perform private.idempotency_store('start_amendment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.cancel_amendment(p_organization_id uuid, p_note_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'version', p_row_version);
  v_existing jsonb;
  v_note public.clinical_notes;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('cancel_amendment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_note := private.lock_my_note(p_organization_id, p_note_id, p_row_version);
  if v_note.status <> 'amending' then raise exception 'INVALID_TRANSITION'; end if;
  update public.clinical_notes n set status = 'signed', amend_reason = null, draft = null, updated_at = now(),
      row_version = n.row_version + 1
    where n.id = v_note.id returning * into v_note;
  v_response := private.note_json(v_note);
  perform private.idempotency_store('cancel_amendment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.open_visit_notes, public.start_note, public.save_note_draft, public.sign_note,
  public.start_amendment, public.cancel_amendment from public, anon;
grant execute on function public.open_visit_notes, public.start_note, public.save_note_draft, public.sign_note,
  public.start_amendment, public.cancel_amendment to authenticated;
revoke execute on function private.move_merged_notes, private.note_content, private.require_note_kind, private.note_json,
  private.lock_my_note, private.note_audit from public;
