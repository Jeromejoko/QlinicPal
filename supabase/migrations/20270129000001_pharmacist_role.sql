-- Backlog 14 Dec 2026, task 10: a Pharmacist role (docs/feature-specs/backlog-2026-12-14-task10-pharmacist.md).
-- Needs human review: a new standard role and its permissions. No existing role changes (Store / inventory officer keeps
-- everything it has).
--
-- The pharmacist gives out prescriptions and sells at the counter (pharmacy.dispense: the prescriptions to give out are
-- part of it), adds medicines and receives deliveries (procurement.manage, stock.movement.post) and sees the stock
-- (stock.read). Medicine prices and the limit to medicines only come with tasks 11-13.
-- Not given (product owner, 14 Dec 2026): taking money, even for counter sales: the cashier does it (separation of
-- duties, decision S1 of 11.01). No consultation notes, lab results, bills, finance or reports.
insert into public.roles (organization_id, key, name_en, name_fr, is_system)
values (null, 'pharmacist', 'Pharmacist', 'Pharmacien', true);

insert into public.role_permissions (role_id, permission_key)
select r.id, k.key
from public.roles r
cross join unnest(array['pharmacy.dispense', 'stock.read', 'stock.movement.post', 'procurement.manage']) as k(key)
where r.key = 'pharmacist' and r.organization_id is null;
