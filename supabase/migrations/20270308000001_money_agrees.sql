-- UAT batch 1, part 1 ("money agrees"): one definition of a bill still owed, used by Finance → Unpaid and by Today.
-- Spec: docs/feature-specs/uat-batch1-money-agrees.md (UAT-12, UAT-14, UAT-41).
-- Needs human review: financial logic (which bills are listed as owed). No bill, payment or posting changes: an open
-- (draft) visit bill is only shown, as "Bill open"; it is issued as before, at the desk or when the visit closes.
--
-- Owed = an issued or partly paid bill with a balance, or the open (draft) bill of a visit that is not cancelled, has
-- a total above zero and no waiver waiting for approval. That is what the board's Pay tag counts as Unpaid / Partly
-- paid (private.visit_bill_tag), so the Queue, Today and Finance agree.

-- ---------------------------------------------------------------------------
-- 1. The bills still owed in an organization, at one site or at all.
-- ---------------------------------------------------------------------------
create function private.owed_bills(p_organization_id uuid, p_facility_id uuid)
returns table (invoice_id uuid, facility_id uuid, due_minor bigint, bill_open boolean, bill_day date)
language sql stable set search_path = '' as $$
  select i.id, i.facility_id,
         case when i.status = 'draft' then i.total_minor else i.total_minor - i.paid_minor end,
         i.status = 'draft',
         coalesce(v.ticket_date, (coalesce(i.issued_at, i.created_at) at time zone f.timezone)::date)
  from public.invoices i
  join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
  left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
  where i.organization_id = p_organization_id
    and (p_facility_id is null or i.facility_id = p_facility_id)
    and (i.status in ('issued', 'partially_paid')
         or (i.status = 'draft' and i.visit_id is not null and i.total_minor > 0 and v.status <> 'cancelled'
             and coalesce((select w.status from public.visit_waivers w where w.visit_id = i.visit_id
                           order by w.requested_at desc limit 1), '') <> 'pending'));
$$;
revoke execute on function private.owed_bills(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Finance → Unpaid (replaced from 20270214000001): open visit bills too, flagged bill_open; oldest first.
--    issued_at is the date the bill was opened when it is not issued yet.
-- ---------------------------------------------------------------------------
drop function public.list_unpaid_invoices(uuid, uuid);
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text, payer_kind text, payer_name text, due_on date, bill_open boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select i.id, i.invoice_number, i.status, coalesce(i.issued_at, i.created_at), v.id, v.ticket_date, v.ticket_number,
           f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names, i.total_minor,
           case when o.bill_open then 0::bigint else i.paid_minor end, o.due_minor, i.currency::text, i.kind,
           i.buyer_name, i.payer_kind, i.payer_name, i.due_on, o.bill_open
    from private.owed_bills(p_organization_id, p_facility_id) o
    join public.invoices i on i.organization_id = p_organization_id and i.id = o.invoice_id
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where app.can_access_facility(p_organization_id, i.facility_id)
    order by coalesce(i.issued_at, i.created_at), i.invoice_number nulls last, i.id
    limit 501;
end $$;
revoke execute on function public.list_unpaid_invoices(uuid, uuid) from public, anon;
grant execute on function public.list_unpaid_invoices(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Today (replaced from 20270214000001): "To pay" is every bill still owed at the site (UAT-14), with the part of
--    today and the older part. Rows, permissions and the rest of Today are unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.today_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.today_board_base(p_organization_id, p_facility_id);
  v_today date;
begin
  if v_board ? 'list' then
    v_board := jsonb_set(v_board, '{list}', coalesce((
      select jsonb_agg(case when e ->> 'kind' = 'visit'
                            then e || (select private.visit_flow(v) || jsonb_build_object('row_version', v.row_version,
                                         'closed_by', v.closed_by, 'priority', v.priority)
                                       from public.visits v where v.id = (e ->> 'visit_id')::uuid)
                            else e || jsonb_build_object('journey', 'expected', 'rx_note_id', null, 'pay_tag', null) end
                       order by x.ord)
      from jsonb_array_elements(v_board -> 'list') with ordinality x(e, ord)), '[]'::jsonb));
  end if;
  if v_board ? 'to_pay' then
    v_today := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
    v_board := jsonb_set(v_board, '{to_pay}', (
      select jsonb_build_object(
               'count', count(*), 'due_minor', coalesce(sum(o.due_minor), 0),
               'today_count', count(*) filter (where o.bill_day >= v_today),
               'today_minor', coalesce(sum(o.due_minor) filter (where o.bill_day >= v_today), 0),
               'older_count', count(*) filter (where o.bill_day < v_today),
               'older_minor', coalesce(sum(o.due_minor) filter (where o.bill_day < v_today), 0),
               'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id))
      from private.owed_bills(p_organization_id, p_facility_id) o));
  end if;
  return v_board;
end $$;
