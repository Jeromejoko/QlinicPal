-- 02.03 Patient directory and 02.04 Patient search and filtering.
-- One search box finds a patient by name (any order, accents ignored), patient number ("123" finds
-- ESP-000123), phone (6+ digits, spaces ignored) or identity document number. Filters: sex, site of
-- registration, age range. Read-only: no audit event (opening a record is logged with 02.05, TD-035).

-- Trigram index for "contains" searches on names (docs/03 §5.2). Supabase keeps extensions in "extensions".
create extension if not exists pg_trgm with schema extensions;
create index patients_search_name_trgm on public.patients using gin (search_name extensions.gin_trgm_ops);
create index patient_identifiers_org_value on public.patient_identifiers (organization_id, normalized_value);

create function public.search_patients(
  p_organization_id uuid,
  p_query text default null,
  p_sex text default null,
  p_facility_id uuid default null,
  p_age_min integer default null,
  p_age_max integer default null,
  p_sort text default 'recent',
  p_limit integer default 25,
  p_offset integer default 0
) returns table (patient_id uuid, patient_number text, family_name text, given_names text, sex text,
                 date_of_birth date, dob_is_estimated boolean, phone_primary text, city text,
                 registered_facility_id uuid, created_at timestamptz, match text, total_count bigint)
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
           when char_length(v_digits) >= 6 and char_length(v_digits) = char_length(regexp_replace(v_query, '[\s+().-]', '', 'g'))
                and (p.phone_primary like '%' || v_digits || '%' or p.phone_secondary like '%' || v_digits || '%') then 'phone'
           when cardinality(v_patterns) > 0 and p.search_name like all (v_patterns) then 'name'
         end) as m
      from public.patients p
      where p.organization_id = p_organization_id
        and p.status <> 'merged'
        and (p_sex is null or p.sex = p_sex)
        and (p_facility_id is null or p.registered_facility_id = p_facility_id)
        and (p_age_min is null or p.date_of_birth <= current_date - make_interval(years => p_age_min))
        and (p_age_max is null or p.date_of_birth > current_date - make_interval(years => p_age_max + 1))
    )
    select f.id, f.patient_number, f.family_name, f.given_names, f.sex, f.date_of_birth, f.dob_is_estimated,
           f.phone_primary, f.city, f.registered_facility_id, f.created_at, f.m, count(*) over ()
    from found f
    where v_query is null or f.m is not null
    order by (case f.m when 'number' then 0 when 'document' then 0 when 'phone' then 1 else 2 end),
             (case when p_sort = 'name' then f.search_name end),
             f.created_at desc, f.id
    limit p_limit offset p_offset;
end $$;

revoke execute on function public.search_patients from public, anon;
grant execute on function public.search_patients to authenticated;
