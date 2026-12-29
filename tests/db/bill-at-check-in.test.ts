import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog 14 Dec 2026, task 8: the bill starts at check-in (docs/feature-specs/backlog-2026-12-14-task08-bill-at-check-in.md).
// Synthetic people only.
interface Service { id: string; name: string; code: string | null; category: string; archived: boolean; row_version: number }
interface Link { visit_type: string; service_id: string }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string, type = "consultation", idem = key()) =>
  asUser<{ r: { id: string } }>(user,
    "select test_support.check_in_patient($1, $2, $3, $4, 'normal', 'triage', null, null, $5) as r",
    [org, facility, patient, type, idem]).then((r) => r.rows[0]!.r);
const service = (user: string, org: string, name: string, amount: number, category = "consultation") =>
  asUser<{ r: Service }>(user, "select public.create_service($1, $2, null, $3, $4, $5) as r",
    [org, name, category, amount, key()]).then((r) => r.rows[0]!.r);
const archive = (user: string, org: string, s: Service) =>
  asUser(user, "select public.update_service($1, $2, $3, $4, $5, $6, true, $7)",
    [org, s.id, s.row_version, s.name, s.code, s.category, key()]);
const link = (user: string, org: string, type: string, serviceId: string | null, idem = key()) =>
  asUser<{ r: Link[] }>(user, "select public.set_visit_type_service($1, $2, $3, $4) as r", [org, type, serviceId, idem])
    .then((r) => r.rows[0]!.r);
const links = (user: string, org: string) =>
  asUser<{ r: Link[] }>(user, "select public.list_visit_type_services($1) as r", [org]).then((r) => r.rows[0]!.r);
const bills = (visit: string) =>
  asSuperuser<{ status: string; total_minor: string; lines: { description: string; unit_price_minor: number; quantity: number }[] }>(
    `select i.status, i.total_minor, (select jsonb_agg(jsonb_build_object('description', it.description,
        'unit_price_minor', it.unit_price_minor, 'quantity', it.quantity)) from invoice_items it where it.invoice_id = i.id) as lines
     from invoices i where i.visit_id = $1`, [visit]).then((r) => r.rows);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const consult = await service(c.owner, c.org, "Consultation générale", 5000);
  const followUp = await service(c.owner, c.org, "Consultation de contrôle", 2500);
  return { ...c, reception, cashier, admin, consult, followUp };
}

describe("the bill starts at check-in (backlog task 8)", () => {
  // Queue flow (20270214000001): without a fee the bill is still opened, empty, so the queue can say "Set consultation fee".
  it("opens an empty bill while the clinic has not chosen a service for the type of visit", async () => {
    const c = await clinic("NoLink");
    const visit = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Alpha"));
    expect(await bills(visit.id)).toEqual([{ status: "draft", total_minor: "0", lines: null }]);
    expect(await links(c.reception.user, c.org)).toEqual([]);
  });

  it("opens the visit's draft bill with the service chosen for its type, once", async () => {
    const c = await clinic("Link");
    await link(c.owner, c.org, "consultation", c.consult.id);
    const list = await link(c.admin.user, c.org, "follow_up", c.followUp.id);
    expect(list).toEqual([{ visit_type: "consultation", service_id: c.consult.id },
      { visit_type: "follow_up", service_id: c.followUp.id }]);
    // Every member reads what is billed at check-in, like the price list.
    expect(await links(c.reception.user, c.org)).toEqual(list);

    const idem = key();
    const alpha = await register(c.reception.user, c.org, c.facility, "Alpha");
    const visit = await checkIn(c.reception.user, c.org, c.facility, alpha, "consultation", idem);
    // A retried check-in returns the same visit and adds nothing.
    expect((await checkIn(c.reception.user, c.org, c.facility, alpha, "consultation", idem)).id).toBe(visit.id);
    expect(await bills(visit.id)).toEqual([{ status: "draft", total_minor: "5000",
      lines: [{ description: "Consultation générale", unit_price_minor: 5000, quantity: 1 }] }]);

    const beta = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Beta"), "follow_up");
    expect((await bills(beta.id))[0]!.total_minor).toBe("2500");
    // No service for emergencies yet: an empty bill. "Lab only" visits bill their tests: no bill at arrival.
    const gamma = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Gamma"), "emergency");
    const delta = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Delta"), "lab_only");
    expect(await bills(gamma.id)).toEqual([{ status: "draft", total_minor: "0", lines: null }]);
    expect(await bills(delta.id)).toEqual([]);

    // The cashier finds the line on the draft, issues it and takes the money as before.
    const draft = await asUser<{ r: { invoices: { id: string; row_version: number; total_minor: number }[] } }>(c.cashier.user,
      "select public.get_visit_billing($1, $2) as r", [c.org, visit.id]).then((r) => r.rows[0]!.r.invoices[0]!);
    expect(draft.total_minor).toBe(5000);
    const issued = await asUser<{ r: { status: string } }>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r",
      [c.org, draft.id, draft.row_version, key()]).then((r) => r.rows[0]!.r);
    expect(issued.status).toBe("issued");

    // The check-in line is in the audit log with its amount, not the service name.
    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and summary->>'source' = 'check_in' order by seq", [c.org]);
    expect(audit.rows.map((a) => a.action)).toEqual(["invoice.create", "invoice.item_add", "invoice.create", "invoice.item_add",
      "invoice.create"]);
    expect(audit.rows[1]!.summary).toEqual({ category: "consultation", quantity: 1, line_total_minor: 5000, source: "check_in" });
  });

  it("can be cleared, and skips a service that was archived later", async () => {
    const c = await clinic("Clear");
    await link(c.owner, c.org, "consultation", c.consult.id);
    await link(c.owner, c.org, "follow_up", c.followUp.id);
    expect(await link(c.owner, c.org, "consultation", null)).toEqual([{ visit_type: "follow_up", service_id: c.followUp.id }]);
    const a = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Alpha"));
    expect(await bills(a.id)).toEqual([{ status: "draft", total_minor: "0", lines: null }]);

    await archive(c.owner, c.org, c.followUp);
    const b = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Beta"), "follow_up");
    expect(await bills(b.id)).toEqual([{ status: "draft", total_minor: "0", lines: null }]);
    await expect(link(c.owner, c.org, "follow_up", c.followUp.id)).rejects.toThrow("SERVICE_ARCHIVED");
  });

  it("only people who manage the price list choose; other clinics and bad types are refused", async () => {
    const c = await clinic("Rules");
    const other = await clinic("Other");
    for (const who of [c.reception.user, c.cashier.user]) {
      await expect(link(who, c.org, "consultation", c.consult.id)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(link(other.owner, c.org, "consultation", c.consult.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(links(other.owner, c.org)).rejects.toThrow("PERMISSION_DENIED");
    // A service of another clinic cannot be chosen.
    await expect(link(c.owner, c.org, "consultation", other.consult.id)).rejects.toThrow("NOT_FOUND");
    await expect(link(c.owner, c.org, "lab_only", c.consult.id)).rejects.toThrow("INVALID_VISIT_TYPE");
    await expect(link(c.owner, c.org, "surgery", c.consult.id)).rejects.toThrow("INVALID_VISIT_TYPE");
    // The table is closed to the browser.
    await expect(asUser(c.owner, "select * from public.visit_type_services")).rejects.toThrow("permission denied");
  });
});
