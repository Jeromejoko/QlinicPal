import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 11.01 Pharmacy: dispensing against a prescription, partial dispensing, returns, batch recall, medicine prices.
// Synthetic people, medicines and batches only.
interface Given { line_id: string; outcome: string; quantity: number; returned: number; invoice_id: string | null;
  batches: { batch_number: string; quantity: number }[] }
interface Line { index: number; medicine: string; state: string; given: Given[] }
interface Rx { note_id: string; state: string; version: number; patient: { family_name: string; patient_number: string };
  lines: Line[]; dispensation_id?: string; credited_minor?: number; refund_due_minor?: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

const AMOX = { medicine: "Amoxicilline 500 mg", dose: "1 gélule", frequency: "3 fois par jour", duration_days: 7, quantity: "21" };
const PARA = { medicine: "Paracétamol 500 mg", dose: "1 comprimé", frequency: "si fièvre", quantity: "10" };
const VITC = { medicine: "Vitamine C", dose: "1 comprimé", frequency: "1 fois par jour" };
const NOTE = { complaint: "Fièvre", diagnoses: [{ code: null, label: "Fièvre isolée", certainty: "confirmed" }] };

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  // Task 23: only the pharmacist (and the owner) gives out medicine, so the pharmacy keeper holds both roles.
  const store = await addStaff(c.owner, c.org, ["pharmacist", "inventory_officer"], "Pierre Pharmacie");
  const keeper = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Magasin");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const setup = await call<{ categories: { id: string; name: string }[] }>(store.user, "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
  const item = (name: string) => call<{ id: string }>(store.user,
    "select public.save_inventory_item($1, null, null, $2, $3, null, 'comprimé', true, 0, false, $4) as r",
    [c.org, medicines, name, key()]).then((r) => r.id);
  const location = (name: string, kind: string) => call<{ id: string }>(store.user,
    "select public.save_stock_location($1, $2, null, null, $3, $4, null, false, $5) as r",
    [c.org, c.facility, name, kind, key()]).then((r) => r.id);
  const pharmacy = await location("Pharmacie", "pharmacy");
  const amox = await item("Amoxicilline 500 mg gélule");
  const para = await item("Paracétamol 500 mg comprimé");
  const receive = (loc: string, it: string, qty: number, batch: string, expiry: string) =>
    call(store.user, "select public.receive_stock($1, $2, $3, $4, $5, $6::date, null, null, null, null, $7) as r",
      [c.org, loc, it, qty, batch, expiry, key()]);
  // Amoxicillin: two batches, the earlier one expires first. Paracetamol: one batch.
  await receive(pharmacy, amox, 10, "AMX-EARLY", "2031-01-31");
  await receive(pharmacy, amox, 30, "AMX-LATE", "2032-06-30");
  await receive(pharmacy, para, 50, "PAR-1", "2031-12-31");
  // Amoxicillin is sold at 150 FCFA a capsule; paracetamol has no price.
  const service = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Amoxicilline 500 mg', null, 'medication', 150, $2) as r",
    [c.org, key()]);
  await call(store.user, "select public.link_item_service($1, $2, $3, $4) as r", [c.org, amox, service.id, key()]);

  const patient = await call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, 'Zeta', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
    [c.org, c.facility, key()]).then((r) => r.patient_id);
  // Urgent: medicine is given first and billed after, as before (queue fixes keep that for urgent visits only; the
  // pay-first path of other visits is tested in queue-fixes.test.ts).
  const visit = await call<{ id: string }>(reception.user,
    "select public.check_in_patient($1, $2, $3, 'consultation', 'urgent', 'doctor', null, null, $4) as r",
    [c.org, c.facility, patient, key()]).then((v) => v.id);
  const started = await call<{ id: string; row_version: number }>(doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r",
    [c.org, visit, key()]);
  const signed = await call<{ id: string; row_version: number }>(doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r",
    [c.org, started.id, started.row_version, JSON.stringify({ ...NOTE, prescriptions: [AMOX, PARA, VITC] }), key()]);
  return { ...c, reception, doctor, nurse, store, keeper, cashier, lab, pharmacy, amox, para, service: service.id, patient, visit,
    note: signed.id, location };
}

const dispense = (user: string, org: string, note: string, location: string, lines: unknown[], idem = key()) =>
  call<Rx>(user, "select public.dispense_prescription($1, $2, $3, $4, null, $5) as r", [org, note, location, JSON.stringify(lines), idem]);
const giveBack = (user: string, org: string, line: string, qty: number, restock: boolean, reason = "Traitement arrêté") =>
  call<Rx>(user, "select public.return_dispensed($1, $2, $3, $4, $5, $6) as r", [org, line, qty, restock, reason, key()]);
const queue = (user: string, org: string, facility: string) =>
  call<Rx[]>(user, "select public.list_pharmacy_queue($1, $2) as r", [org, facility]);
const onHand = (location: string, item: string) =>
  asSuperuser<{ q: string }>("select coalesce(sum(quantity), 0) as q from public.stock_movements where location_id = $1 and item_id = $2",
    [location, item]).then((r) => Number(r.rows[0]!.q));
const draftTotal = (visit: string) =>
  asSuperuser<{ total_minor: string; status: string; id: string; row_version: number }>(
    "select id, total_minor, status, row_version from public.invoices i where visit_id = $1 " +
    // The empty bill opened at arrival (queue flow) is left out: only bills with lines.
    "and exists (select 1 from public.invoice_items it where it.invoice_id = i.id) order by created_at", [visit])
    .then((r) => r.rows);

describe("dispensing against a prescription (11.01)", () => {
  it("lists the prescription, gives out first-to-expire-first, bills priced medicine, and tracks each line", async () => {
    const c = await clinic("Rx-Give");
    const [rx] = await queue(c.store.user, c.org, c.facility);
    expect(rx).toMatchObject({ note_id: c.note, state: "open", patient: { family_name: "Zeta" } });
    expect(rx!.lines.map((l) => [l.medicine, l.state])).toEqual([
      ["Amoxicilline 500 mg", "open"], ["Paracétamol 500 mg", "open"], ["Vitamine C", "open"]]);
    // The pharmacy sees the medicines, never the diagnosis or the rest of the note.
    expect(JSON.stringify(rx)).not.toContain("Fièvre isolée");

    // 15 capsules: the 10 of the batch that expires first, then 5 of the next. Paracetamol: 4 of 10 now. No vitamin C.
    const out = await dispense(c.store.user, c.org, c.note, c.pharmacy, [
      { index: 0, outcome: "full", item_id: c.amox, quantity: 15 },
      { index: 1, outcome: "partial", item_id: c.para, quantity: 4 },
      { index: 2, outcome: "unavailable" }]);
    expect(out.state).toBe("partial");
    expect(out.lines.map((l) => l.state)).toEqual(["done", "partial", "closed"]);
    expect(out.lines[0]!.given[0]!.batches).toEqual([
      expect.objectContaining({ batch_number: "AMX-EARLY", quantity: 10 }),
      expect.objectContaining({ batch_number: "AMX-LATE", quantity: 5 })]);
    expect(await onHand(c.pharmacy, c.amox)).toBe(25);
    expect(await onHand(c.pharmacy, c.para)).toBe(46);

    // Only the priced medicine is billed: 15 × 150 on the visit's draft bill.
    const [inv] = await draftTotal(c.visit);
    expect(inv).toMatchObject({ status: "draft", total_minor: "2250" });

    // A line already given or closed cannot be given again; the partial one can be completed.
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 1 }]))
      .rejects.toThrow("ALREADY_DISPENSED");
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 2, outcome: "declined" }]))
      .rejects.toThrow("ALREADY_DISPENSED");
    const done = await dispense(c.owner, c.org, c.note, c.pharmacy, [{ index: 1, outcome: "full", item_id: c.para, quantity: 6 }]);
    expect(done.state).toBe("done");
    expect(done.lines[1]!.given.map((g) => [g.outcome, g.quantity])).toEqual([["partial", 4], ["full", 6]]);
    expect(await queue(c.store.user, c.org, c.facility)).toEqual([]);

    // The doctor sees, in the patient file, what the pharmacy gave.
    const [mine] = await call<{ dispensing: { state: string; given: number }[] }[]>(c.doctor.user,
      "select public.list_patient_prescriptions($1, $2) as r", [c.org, c.patient]);
    expect(mine!.dispensing).toEqual([{ state: "done", given: 15 }, { state: "done", given: 10 }, { state: "closed", given: 0 }]);

    // Audit: counts and amounts only, no medicine names.
    const audit = await asSuperuser<{ details: Record<string, unknown> }>(
      "select summary as details from public.audit_events where organization_id = $1 and action = 'pharmacy.dispense' order by seq", [c.org]);
    expect(audit.rows[0]!.details).toMatchObject({ lines: 3, given: 2, billed_minor: 2250 });
    expect(JSON.stringify(audit.rows)).not.toContain("Amoxicilline");
  });

  it("refuses what it cannot do: not enough stock, expired or unknown batch, fractions of billed medicine, a store", async () => {
    const c = await clinic("Rx-Refuse");
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 1, outcome: "full", item_id: c.para, quantity: 51 }]))
      .rejects.toThrow("INSUFFICIENT_STOCK");
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 1.5 }]))
      .rejects.toThrow("WHOLE_UNITS");
    // Unpriced medicine may be given in part units (e.g. half a bottle measured in ml).
    await dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 1, outcome: "partial", item_id: c.para, quantity: 0.5 }]);
    const store = await c.location("Magasin", "store");
    await expect(dispense(c.store.user, c.org, c.note, store, [{ index: 2, outcome: "declined" }])).rejects.toThrow("NOT_A_PHARMACY");
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 3, outcome: "declined" }])).rejects.toThrow("INVALID_REQUEST");
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 2, outcome: "declined" }, { index: 2, outcome: "declined" }]))
      .rejects.toThrow("INVALID_REQUEST");
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 2, outcome: "unavailable", item_id: c.para, quantity: 1 }]))
      .rejects.toThrow("INVALID_REQUEST");
    // An expired batch is never given, even when chosen.
    const old = await asSuperuser<{ id: string }>(
      `insert into public.stock_lots (organization_id, facility_id, item_id, batch_number, expiry_date)
       values ($1, $2, $3, 'AMX-OLD', current_date - 10) returning id`, [c.org, c.facility, c.amox]);
    await expect(dispense(c.store.user, c.org, c.note, c.pharmacy,
      [{ index: 0, outcome: "full", item_id: c.amox, quantity: 1, lot_id: old.rows[0]!.id }])).rejects.toThrow("BATCH_EXPIRED");
    // Nothing was half-done: no stock left, no bill line.
    expect(await onHand(c.pharmacy, c.amox)).toBe(40);
    expect(await draftTotal(c.visit)).toEqual([]);
    // A retry with the same key gives the same answer and gives out nothing more.
    const idem = key();
    await dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 2 }], idem);
    await dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 2 }], idem);
    expect(await onHand(c.pharmacy, c.amox)).toBe(38);
  });

  it("takes medicine back: on the shelf into its batch, or thrown away; reduces a draft bill or shows the refund due", async () => {
    const c = await clinic("Rx-Return");
    const out = await dispense(c.store.user, c.org, c.note, c.pharmacy, [
      { index: 0, outcome: "full", item_id: c.amox, quantity: 15 }, { index: 1, outcome: "full", item_id: c.para, quantity: 10 }]);
    const amoxLine = out.lines[0]!.given[0]!.line_id;
    const paraLine = out.lines[1]!.given[0]!.line_id;

    // 3 capsules back on the shelf: into the batch that expires last (AMX-LATE); the draft bill drops by 450.
    const back = await giveBack(c.store.user, c.org, amoxLine, 3, true);
    expect(back.credited_minor).toBe(450);
    expect(await onHand(c.pharmacy, c.amox)).toBe(28);
    expect((await draftTotal(c.visit))[0]!.total_minor).toBe("1800");
    const lots = await asSuperuser<{ batch_number: string; q: string }>(
      `select l.batch_number, sum(m.quantity) as q from public.stock_movements m join public.stock_lots l on l.id = m.lot_id
       where m.location_id = $1 and m.item_id = $2 group by l.batch_number order by 1`, [c.pharmacy, c.amox]);
    expect(lots.rows.map((r) => [r.batch_number, Number(r.q)])).toEqual([["AMX-EARLY", 0], ["AMX-LATE", 28]]);

    // Paracetamol thrown away: stock does not change; not billed, so nothing to credit.
    const thrown = await giveBack(c.store.user, c.org, paraLine, 2, false, "Boîte ouverte");
    expect(thrown).toMatchObject({ credited_minor: 0, refund_due_minor: 0 });
    expect(await onHand(c.pharmacy, c.para)).toBe(40);
    await expect(giveBack(c.store.user, c.org, paraLine, 9, false)).rejects.toThrow("RETURN_TOO_MUCH");
    await expect(giveBack(c.store.user, c.org, paraLine, 1, false, "")).rejects.toThrow("REASON_REQUIRED");
    await expect(giveBack(c.store.user, c.org, amoxLine, 0.5, true)).rejects.toThrow("WHOLE_UNITS");

    // Once the bill is issued, a return shows the refund due and the bill does not change.
    const [inv] = await draftTotal(c.visit);
    await call(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv!.id, inv!.row_version, key()]);
    const late = await giveBack(c.store.user, c.org, amoxLine, 2, false, "Effet indésirable");
    expect(late).toMatchObject({ credited_minor: 0, refund_due_minor: 300 });
    expect((await draftTotal(c.visit))[0]).toMatchObject({ status: "issued", total_minor: "1800" });
    expect(late.lines[0]!.given[0]!.returned).toBe(5);
  });

  it("finds who received a batch (recall), for the pharmacy and owners only, audited", async () => {
    const c = await clinic("Rx-Recall");
    await dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 12 }]);
    const lot = await asSuperuser<{ id: string }>("select id from public.stock_lots where batch_number = 'AMX-LATE' and facility_id = $1",
      [c.facility]).then((r) => r.rows[0]!.id);
    const recall = await call<{ recipients: { quantity: number; patient: { family_name: string } }[] }>(c.owner,
      "select public.list_batch_recipients($1, $2) as r", [c.org, lot]);
    expect(recall.recipients).toEqual([expect.objectContaining({ quantity: 2, patient: expect.objectContaining({ family_name: "Zeta" }) })]);
    for (const u of [c.cashier.user, c.reception.user, c.doctor.user, c.lab.user]) {
      await expect(call(u, "select public.list_batch_recipients($1, $2) as r", [c.org, lot])).rejects.toThrow("PERMISSION_DENIED");
    }
    const audit = await asSuperuser<{ n: string }>(
      "select count(*) as n from public.audit_events where organization_id = $1 and action = 'pharmacy.batch_recall'", [c.org]);
    expect(audit.rows[0]!.n).toBe("1");
  });
});

describe("who may dispense, and other clinics (11.01)", () => {
  it("is the pharmacist and the owner (ADR 0006); nurses, the storekeeper, other roles and other clinics are refused", async () => {
    const a = await clinic("Rx-Who-A");
    const b = await clinic("Rx-Who-B");
    expect(await queue(a.owner, a.org, a.facility)).toHaveLength(1);
    for (const u of [a.doctor.user, a.cashier.user, a.reception.user, a.lab.user, a.nurse.user, a.keeper.user]) {
      await expect(queue(u, a.org, a.facility)).rejects.toThrow("PERMISSION_DENIED");
      await expect(dispense(u, a.org, a.note, a.pharmacy, [{ index: 2, outcome: "declined" }])).rejects.toThrow("PERMISSION_DENIED");
    }
    // Clinic B's pharmacy keeper cannot read or give out clinic A's prescription, by either clinic's id.
    await expect(queue(b.store.user, a.org, a.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(dispense(b.store.user, b.org, a.note, b.pharmacy, [{ index: 2, outcome: "declined" }])).rejects.toThrow("NOT_FOUND");
    await expect(call(b.store.user, "select public.get_prescription_dispensing($1, $2) as r", [b.org, a.note])).rejects.toThrow("NOT_FOUND");
    // Nor use clinic A's stock item in clinic B.
    await expect(dispense(b.store.user, b.org, b.note, b.pharmacy, [{ index: 0, outcome: "full", item_id: a.amox, quantity: 1 }]))
      .rejects.toThrow("ITEM_UNAVAILABLE");
    // Only the pharmacist or the owner sets a medicine's price.
    await expect(call(a.nurse.user, "select public.link_item_service($1, $2, null, $3) as r", [a.org, a.amox, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(call(b.store.user, "select public.link_item_service($1, $2, $3, $4) as r", [b.org, b.amox, a.service, key()]))
      .rejects.toThrow("NOT_FOUND");
    // The tables are closed to the browser.
    for (const t of ["dispensations", "dispensation_lines", "dispensation_returns"]) {
      await expect(asUser(a.store.user, `select * from public.${t}`, [])).rejects.toThrow(/permission denied/);
    }
  });

  it("never changes or deletes a dispensing record", async () => {
    const c = await clinic("Rx-Immutable");
    await dispense(c.store.user, c.org, c.note, c.pharmacy, [{ index: 2, outcome: "declined" }]);
    await expect(asSuperuser("update public.dispensation_lines set outcome = 'full'", [])).rejects.toThrow();
    await expect(asSuperuser("delete from public.dispensations where organization_id = $1", [c.org])).rejects.toThrow();
  });
});
