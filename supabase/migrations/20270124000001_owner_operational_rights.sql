-- QlinicPal: the owner can do every non-clinical action (ADR 0006, product owner decision, 12 December 2026).
-- Until now the owner managed and approved but could not register patients, check them in, book appointments, take
-- payments, open a cash register, give out medicines or move stock. Clinical work stays with clinical roles: notes,
-- triage, prescriptions, lab requests and results, certificates, referrals, patient documents and the whole-record
-- printout. An owner who is also a doctor adds the Doctor role to their own membership (owners may change their own
-- roles). Separation of duties is unchanged: approvals still refuse the person who asked (SELF_APPROVAL).
insert into public.role_permissions (role_id, permission_key)
select r.id, k.key
from public.roles r
cross join unnest(array[
  -- Patients and front desk
  'patient.create', 'patient.update', 'patient.documents.upload',
  'visit.checkin', 'queue.manage', 'appointment.manage',
  -- Billing and cash
  'invoice.create', 'payment.record', 'receipt.print', 'billing.adjustment.request',
  'cash_session.open', 'cash_session.close',
  -- Pharmacy and stock
  'pharmacy.dispense', 'stock.movement.post', 'stock.adjust.request', 'procurement.manage'
]) as k(key)
where r.key = 'owner' and r.organization_id is null
on conflict do nothing;
