-- 03.08d: after the release, how open tickets sit on the boards (docs/feature-specs/03.08d-payment-gate-and-boards.md).
-- Read-only, counts only: no name, no patient, no clinical content. Run in the SQL editor of the project.
-- Expect: each clinic's earlier tickets as 'before_gate' or a money outcome; 'payment' only for visits still to settle;
-- a lab request waits at 'requested' until it is checked in, whatever its payment (ADR 0018).
select o.name as clinic, 'visit' as kind, private.visit_stage(v) as stage, coalesce(v.gate_outcome, '(none yet)') as gate,
       count(*)::int as tickets
from public.visits v
join public.organizations o on o.id = v.organization_id
where v.status not in ('completed', 'cancelled')
group by 1, 2, 3, 4
union all
select o.name, 'lab request', private.lab_board_stage(l), coalesce(l.gate_outcome, '(none yet)'), count(*)::int
from public.lab_orders l
join public.organizations o on o.id = l.organization_id
where l.cancelled_at is null and private.lab_board_stage(l) <> 'done'
group by 1, 2, 3, 4
order by 1, 2, 3, 4;
