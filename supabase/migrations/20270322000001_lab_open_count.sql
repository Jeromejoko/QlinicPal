-- Screen standard, phase 1 (docs/design/screen-standard/README.md): the count on the Queue's Laboratory tab.
-- It counted the lab-only visits of the day, so requests from a consultation, or from an earlier day, were listed
-- but not counted. The board now gives the number of requests on the Laboratory board (`lab_open`), a count only.
-- Needs human review. No data is changed. The body is that of 20270320000001 with `lab_open` added at the end;
-- access (authenticated only) is kept by "create or replace".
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
  -- The Laboratory tab: every request still on the Laboratory board, whoever asked for it and whatever its day.
  return v_board || jsonb_build_object('lab_open', (
    select count(*) from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and o.board_stage not in ('done', 'cancelled')));
end $$;
