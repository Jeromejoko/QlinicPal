-- Epic 10 (10.03): found by the cross-clinic isolation sweep (tests/db/access-sweep.test.ts).
-- A lab request line points to the invoice line that bills it. That link checked only the line id, not the clinic, so the
-- database alone would not refuse a lab line pointing to another clinic's invoice line. Server code only ever links lines of
-- the same visit, so no wrong link exists; this makes the database refuse one, like every other link between clinic records.

alter table public.invoice_items
  add constraint invoice_items_organization_id_id_key unique (organization_id, id);

alter table public.lab_order_items
  drop constraint lab_order_items_invoice_item_id_fkey,
  -- When the cashier removes the line, only the link is cleared (the clinic column stays).
  add constraint lab_order_items_organization_id_invoice_item_id_fkey
    foreign key (organization_id, invoice_item_id) references public.invoice_items (organization_id, id)
    on delete set null (invoice_item_id);
