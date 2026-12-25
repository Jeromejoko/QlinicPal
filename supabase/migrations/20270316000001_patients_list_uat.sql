-- UAT batch 5: the patient list (docs/feature-specs/uat-batch5-patients-list.md).
-- 1. search_patients takes the segment filters (UAT-31), so Patients has one list instead of a Segments tab.
--    Same checks as before; the segment part needs the segments rights (owner and clinic admin), as find_segment_patients.
-- 2. possible_duplicate_patients: which patients on a page of the list have a possible duplicate (UAT-26),
--    by the same rules as list_possible_duplicates, without the pairs marked "different people".

drop function public.search_patients(uuid, text, text, uuid, integer, integer, text, integer, integer);

create function public.search_patients(
  p_organization_id uuid,
  p_query text default null,
  p_sex text default null,
  p_facility_id uuid default null,
  p_age_min integer default null,
  p_age_max integer default null,
  p_sort text default 'recent',
  p_limit integer default 25,
  p_offset integer default 0,
  p_segment jsonb default null
) returns table (patient_id uuid, patient_number text, family_name text, given_names text, sex text,
                 date_of_birth date, dob_is_estimated boolean, phone_primary text, city text,
                 registered_facility_id uuid, created_at timestamptz, match text, last_visit date, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_words text[];
  v_patterns text[];
  v_digits text;
  v_number_suffix text;
  v_number text;
  v_document text;
  v_register text;
  v_segment jsonb;
  v_ids uuid[];
  v_last jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');

  if char_length(coalesce(v_query, '')) > 100
     or (p_sex is not null and p_sex not in ('female', 'male', 'other', 'unknown'))
     or p_age_min < 0 or p_age_max > 130 or p_age_min > p_age_max
     or p_sort not in ('recent', 'name')
     or p_limit not between 1 and 100 or p_offset not between 0 and 100000 then
    raise exception 'INVALID_REQUEST';
  end if;

  -- UAT-31: the segment filters (visits, service, town, last visit) narrow the same list. Owner and clinic admin only.
  if p_segment is not null and p_segment <> '{}'::jsonb then
    perform private.require_segments(p_organization_id);
    v_segment := private.segment_filter(p_segment);
    select coalesce(array_agg(s.patient_id), '{}'), coalesce(jsonb_object_agg(s.patient_id, s.last_visit), '{}'::jsonb)
      into v_ids, v_last
      from private.segment_patients(p_organization_id, v_segment) s;
  end if;

  if v_query is not null then
    -- Name: every word must appear in the name, in any order. LIKE wildcards in the input are escaped.
    v_words := array_remove(string_to_array(private.normalize_name(v_query), ' '), '');
    select coalesce(array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'), '{}')
      into v_patterns from unnest(v_words) as w;
    v_digits := regexp_replace(v_query, '\D', '', 'g');
    -- A short number on its own ("123", "000123") is the number part of a patient number on any site.
    if v_query ~ '^[0-9]{1,6}$' then v_number_suffix := '-' || lpad(v_query, 6, '0'); end if;
    -- A full number may be typed without the zeros: "esp-123" is ESP-000123.
    v_number := upper(regexp_replace(v_query, '^([A-Za-z0-9]{2,6})-0*([0-9]{1,6})$', '\1-'));
    if v_number <> upper(v_query) then
      v_number := v_number || lpad(substring(v_query from '([0-9]{1,6})$'), 6, '0');
    end if;
    v_document := upper(regexp_replace(v_query, '[\s.-]', '', 'g'));
    -- Register import (02.12): the old paper register number, written without spaces, dots, slashes or dashes.
    v_register := upper(regexp_replace(v_query, '[\s./-]', '', 'g'));
  end if;

  return query
    with found as (
      select p.*,
        (case
           when v_query is null then null
           when p.patient_number = v_number or right(p.patient_number, 7) = v_number_suffix then 'number'
           when exists (select 1 from public.patient_identifiers i
                        where i.organization_id = p_organization_id and i.patient_id = p.id
                          and i.normalized_value = v_document) then 'document'
           when p.legacy_register_key is not null and p.legacy_register_key = v_register then 'register'
           when char_length(v_digits) >= 6 and char_length(v_digits) = char_length(regexp_replace(v_query, '[\s+().-]', '', 'g'))
                and (p.phone_primary like '%' || v_digits || '%' or p.phone_secondary like '%' || v_digits || '%') then 'phone'
           when cardinality(v_patterns) > 0 and p.search_name like all (v_patterns) then 'name'
         end) as m
      from public.patients p
      where p.organization_id = p_organization_id
        and p.status not in ('merged', 'removed')
        and (p_sex is null or p.sex = p_sex)
        and (p_facility_id is null or p.registered_facility_id = p_facility_id)
        and (p_age_min is null or p.date_of_birth <= current_date - make_interval(years => p_age_min))
        and (p_age_max is null or p.date_of_birth > current_date - make_interval(years => p_age_max + 1))
        and (v_ids is null or p.id = any (v_ids))
    )
    select f.id, f.patient_number, f.family_name, f.given_names, f.sex, f.date_of_birth, f.dob_is_estimated,
           f.phone_primary, f.city, f.registered_facility_id, f.created_at, f.m,
           (v_last->>f.id::text)::date, count(*) over ()
    from found f
    where v_query is null or f.m is not null
    order by (case f.m when 'number' then 0 when 'document' then 0 when 'register' then 0 when 'phone' then 1 else 2 end),
             (case when p_sort = 'name' then f.search_name end),
             f.created_at desc, f.id
    limit p_limit offset p_offset;
end $$;

revoke execute on function public.search_patients(uuid, text, text, uuid, integer, integer, text, integer, integer, jsonb) from public, anon;
grant execute on function public.search_patients(uuid, text, text, uuid, integer, integer, text, integer, integer, jsonb) to authenticated;

create function public.possible_duplicate_patients(p_organization_id uuid, p_patient_ids uuid[])
returns table (patient_id uuid, other_id uuid, reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.merge');
  if p_patient_ids is null or cardinality(p_patient_ids) > 100 then raise exception 'INVALID_REQUEST'; end if;
  return query
    select distinct on (a.id) a.id, b.id,
           (case when a.search_name = b.search_name then 'name'
                 when a.legacy_register_key = b.legacy_register_key then 'register' else 'phone' end)
    from public.patients a
    join public.patients b on b.organization_id = a.organization_id and b.id <> a.id and b.status not in ('merged', 'removed')
      and ((a.search_name = b.search_name
            and (a.date_of_birth is null or b.date_of_birth is null
                 or extract(year from a.date_of_birth) = extract(year from b.date_of_birth)))
           or (a.legacy_register_key is not null and a.legacy_register_key = b.legacy_register_key)
           or (a.phone_primary is not null and a.phone_primary in (b.phone_primary, b.phone_secondary))
           or (a.phone_secondary is not null and a.phone_secondary in (b.phone_primary, b.phone_secondary)))
    where a.organization_id = p_organization_id and a.id = any (p_patient_ids) and a.status not in ('merged', 'removed')
      and not exists (select 1 from public.patient_duplicate_dismissals x
                      where x.organization_id = p_organization_id
                        and x.patient_a = least(a.id, b.id) and x.patient_b = greatest(a.id, b.id))
    order by a.id, b.created_at desc, b.id;
end $$;
revoke execute on function public.possible_duplicate_patients(uuid, uuid[]) from public, anon;
grant execute on function public.possible_duplicate_patients(uuid, uuid[]) to authenticated;
