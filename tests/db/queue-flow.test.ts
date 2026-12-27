import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue flow (docs/feature-specs/queue-flow.md): the bill at arrival, one payment tag, the gate before the doctor,
// Next / ← for every column, payment and "bill to invoice" from the queue. Synthetic people only.
interface QueueRow { visit_id: string; family_name: string; journey: string; pay_tag: string | null; due_minor: string;
  invoiced_minor: string; payer_kind: string | null; fee_missing: boolean; has_vitals: boolean; payment_required: boolean;
  row_version: number }
interface Flow { journey: string; pay_tag: string | null; due_minor: number; fee_missing: boolean; has_vitals: boolean }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const queue = (user: string, org: string, facility: string) =>
  asUser<QueueRow>(user, "select * from public.list_queue($1, $2)", [org, facility]).then((r) => r.rows);
const row = async (user: string, org: string, facility: string, visit: string) =>
  (await queue(user, org, facility)).find((r) => r.visit_id === visit);
const patient = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);
const next = async (user: string, org: string, visit: string, skipVitals = false) =>
  call<{ status: string; waiting_for: string; flow: Flow }>(user, "select public.advance_visit($1, $2, $3, $4, $5) as r",
    [org, visit, await passGate(visit).then(() => version(visit)), skipVitals, key()]);
const back = async (user: string, org: string, visit: string) =>
  call<{ status: string; waiting_for: string; flow: Flow }>(user, "select public.step_back_visit($1, $2, $3, $4) as r",
    [org, visit, await version(visit), key()]);
const vitals = (user: string, org: string, visit: string) =>
  asUser(user, "select public.record_vital_signs($1, $2, $3, null, $4)", [org, visit,
    JSON.stringify({ temperature: 37.1, pulse: 80, systolic: 120, diastolic: 80 }), key()]);
const finish = async (user: string, org: string, visit: string) =>
  asUser(user, "select public.close_visit($1, $2, $3, 'home', null, null, null, $4)", [org, visit, await version(visit), key()]);
const takePayment = (user: string, org: string, visit: string, method = "cash", provider: string | null = null,
  reference: string | null = null) =>
  call<{ receipts: { receipt_id: string }[]; flow: Flow }>(user, "select public.take_visit_payment($1, $2, $3, $4, $5, $6) as r",
    [org, visit, method, provider, reference, key()]);
const billLater = (user: string, org: string, visit: string, kind = "employer", name: string | null = "Brasseries Test SA",
  due: string | null = null) =>
  call<{ bills: number; flow: Flow }>(user, "select public.bill_visit_later($1, $2, $3, $4, $5, $6) as r",
    [org, visit, kind, name, due, key()]);

async function clinic(label: string, timing: "before_doctor" | "after_visit" = "before_doctor", fee = true) {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = $2 where id = $1", [c.org, timing]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  if (fee) {
    await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, service.id, key()]);
  }
  const arrive = async (family: string, o: { urgent?: boolean; waiting?: string } = {}) =>
    call<{ id: string }>(reception.user, "select public.check_in_patient($1, $2, $3, 'consultation', $4, $5, null, null, $6) as r",
      [c.org, c.facility, await patient(reception.user, c.org, c.facility, family), o.urgent ? "urgent" : "normal",
        o.waiting ?? "triage", key()]).then((v) => v.id);
  return { ...c, reception, cashier, doctor, nurse, admin, lab, service: service.id, arrive };
}

describe("the bill at arrival and the payment tag", () => {
  it("opens the visit bill with the fee of the price list, or empty with 'Set consultation fee'", async () => {
    const c = await clinic("Flow-Fee");
    const v = await c.arrive("Alpha");
    expect(await row(c.reception.user, c.org, c.facility, v)).toMatchObject({ journey: "waiting_nurse", pay_tag: "to_pay",
      due_minor: "5000", fee_missing: false, has_vitals: false });

    const d = await clinic("Flow-NoFee", "before_doctor", false);
    const w = await d.arrive("Bravo");
    expect(await row(d.reception.user, d.org, d.facility, w)).toMatchObject({ pay_tag: null, due_minor: "0", fee_missing: true });
    const bills = await asSuperuser<{ status: string; total_minor: string }>(
      "select status, total_minor from invoices where visit_id = $1", [w]);
    expect(bills.rows).toEqual([{ status: "draft", total_minor: "0" }]);
  });

  it("is the same on the queue, Today, the 'To pay' tile and Finance", async () => {
    const c = await clinic("Flow-Same", "after_visit");
    await c.arrive("Alpha");
    const paid = await c.arrive("Bravo");
    await takePayment(c.cashier.user, c.org, paid, "mobile_money", "mtn", "MM-TEST-1");
    const invoiced = await c.arrive("Charlie");
    await billLater(c.owner, c.org, invoiced, "employer", "Brasseries Test SA", null);

    const q = Object.fromEntries((await queue(c.owner, c.org, c.facility)).map((r) => [r.family_name, [r.pay_tag, r.due_minor]]));
    expect(q).toEqual({ Alpha: ["to_pay", "5000"], Bravo: ["paid", "0"], Charlie: ["invoiced", "0"] });
    const board = await call<{ list: { family_name: string; pay_tag: string | null; due_minor: number }[];
      to_pay: { count: number; due_minor: number } }>(c.owner, "select public.today_board($1, $2) as r", [c.org, c.facility]);
    expect(Object.fromEntries(board.list.map((r) => [r.family_name, [r.pay_tag, String(r.due_minor)]]))).toEqual(q);
    // UAT-14: To pay is every bill still owed, as Finance → Unpaid lists them: Alpha's open bill and Charlie's bill
    // for later, all of today.
    expect(board.to_pay).toMatchObject({ count: 2, due_minor: 10000, today_count: 2, older_count: 0, older_minor: 0 });
    // Finance → Unpaid (UAT-12): Alpha's open bill, flagged, and the bill billed for later, with who pays.
    const unpaid = await asUser<{ family_name: string; due_minor: string; payer_kind: string | null; payer_name: string | null;
      bill_open: boolean }>(c.owner,
      "select family_name, due_minor, payer_kind, payer_name, bill_open from public.list_unpaid_invoices($1, $2)", [c.org, c.facility]);
    expect(unpaid.rows).toEqual([
      { family_name: "Alpha", due_minor: "5000", payer_kind: null, payer_name: null, bill_open: true },
      { family_name: "Charlie", due_minor: "5000", payer_kind: "employer", payer_name: "Brasseries Test SA", bill_open: false }]);
  });
});

describe("the gate before the doctor", () => {
  // payment state × vital signs × clinic setting × role
  const cases = [
    { pay: "to_pay", vitals: true, timing: "before_doctor", expect: "PAYMENT_REQUIRED" },
    { pay: "to_pay", vitals: false, timing: "before_doctor", expect: "PAYMENT_REQUIRED" },
    { pay: "to_pay", vitals: true, timing: "after_visit", expect: "ok" },
    { pay: "to_pay", vitals: false, timing: "after_visit", expect: "VITALS_MISSING" },
    { pay: "paid", vitals: true, timing: "before_doctor", expect: "ok" },
    { pay: "paid", vitals: false, timing: "before_doctor", expect: "VITALS_MISSING" },
    { pay: "invoiced", vitals: true, timing: "before_doctor", expect: "ok" },
    { pay: "invoiced", vitals: false, timing: "before_doctor", expect: "VITALS_MISSING" },
  ] as const;
  for (const k of cases) {
    it(`${k.pay}, ${k.vitals ? "with" : "without"} vital signs, ${k.timing}: ${k.expect}`, async () => {
      const c = await clinic(`G-${k.pay.replace("_", "")}-${k.vitals ? 1 : 0}-${k.timing.slice(0, 1)}`, k.timing);
      const v = await c.arrive("Alpha");
      if (k.pay === "paid") await takePayment(c.cashier.user, c.org, v, "mobile_money", "mtn", "MM-TEST-1");
      if (k.pay === "invoiced") await billLater(c.admin.user, c.org, v, "patient", null);
      if (k.vitals) await vitals(c.nurse.user, c.org, v);
      if (k.expect === "ok") {
        expect(await next(c.nurse.user, c.org, v)).toMatchObject({ status: "checked_in", waiting_for: "doctor" });
      } else {
        await expect(next(c.nurse.user, c.org, v)).rejects.toThrow(k.expect);
        // "Send anyway" skips only the vital signs.
        if (k.expect === "VITALS_MISSING") {
          expect((await next(c.nurse.user, c.org, v, true)).flow.journey).toBe("waiting_doctor");
        } else {
          await expect(next(c.nurse.user, c.org, v, true)).rejects.toThrow("PAYMENT_REQUIRED");
        }
      }
    });
  }

  it("urgent patients are never held for payment; vital signs are still asked for", async () => {
    const c = await clinic("Gate-Urgent");
    const v = await c.arrive("Alpha", { urgent: true });
    await expect(next(c.nurse.user, c.org, v)).rejects.toThrow("VITALS_MISSING");
    expect((await next(c.nurse.user, c.org, v, true)).flow).toMatchObject({ journey: "waiting_doctor", pay_tag: "to_pay" });
    expect((await next(c.doctor.user, c.org, v, true)).flow.journey).toBe("being_seen");
  });

  it("'Call in' checks again after a patient was moved back; saving vital signs never moves anyone", async () => {
    const c = await clinic("Gate-CallIn");
    const v = await c.arrive("Alpha");
    await vitals(c.nurse.user, c.org, v);
    expect((await row(c.reception.user, c.org, c.facility, v))!.journey).toBe("waiting_nurse");
    await billLater(c.owner, c.org, v, "family", "Famille Test");
    await next(c.reception.user, c.org, v);
    // The doctor calls in: needs visit.close_clinical, not reception or a nurse.
    for (const who of [c.reception.user, c.nurse.user]) await expect(next(who, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    expect((await next(c.doctor.user, c.org, v)).flow.journey).toBe("being_seen");
    // Later lab tests or medicines open a new bill: money due again, held again once moved back.
    await back(c.doctor.user, c.org, v);
    const draft = await call<{ id: string; row_version: number }>(c.cashier.user, "select public.start_invoice($1, $2, $3) as r",
      [c.org, v, key()]);
    await asUser(c.cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5)", [c.org, draft.id, draft.row_version,
      c.service, key()]);
    await expect(next(c.doctor.user, c.org, v)).rejects.toThrow("PAYMENT_REQUIRED");
  });

  it("only staff of the queue move patients; other clinics are refused", async () => {
    const c = await clinic("Gate-Roles", "after_visit");
    const v = await c.arrive("Alpha");
    await vitals(c.nurse.user, c.org, v);
    for (const who of [c.cashier.user, c.lab.user]) await expect(next(who, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("Gate-Roles-Other");
    await expect(next(other.owner, c.org, v)).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(asUser(c.nurse.user, "select public.advance_visit($1, $2, $3, false, $4)", [c.org, v, 999, key()]))
      .rejects.toThrow("CONFLICT");
    expect((await next(c.admin.user, c.org, v)).flow.journey).toBe("waiting_doctor");
  });
});

describe("Next and ← for every column", () => {
  it("walks forward and back through every column, and closes the visit", async () => {
    const c = await clinic("Flow-Walk", "after_visit");
    const v = await c.arrive("Alpha");
    await expect(back(c.nurse.user, c.org, v)).rejects.toThrow("INVALID_TRANSITION");
    await vitals(c.nurse.user, c.org, v);
    const idem = key();
    const first = await call<{ flow: Flow }>(c.nurse.user, "select public.advance_visit($1, $2, $3, false, $4) as r",
      [c.org, v, await version(v), idem]);
    expect(first.flow.journey).toBe("waiting_doctor");
    // A retry with the same key moves nothing more.
    expect((await call<{ flow: Flow }>(c.nurse.user, "select public.advance_visit($1, $2, $3, false, $4) as r",
      [c.org, v, (await version(v)) - 1, idem])).flow.journey).toBe("waiting_doctor");
    expect((await back(c.reception.user, c.org, v)).flow.journey).toBe("waiting_nurse");
    await next(c.nurse.user, c.org, v);
    expect((await next(c.doctor.user, c.org, v)).flow.journey).toBe("being_seen");
    expect((await back(c.doctor.user, c.org, v)).flow.journey).toBe("waiting_doctor");
    await next(c.doctor.user, c.org, v);
    // "Finish" is the end-of-visit form (an outcome); Next refuses on "Being seen".
    await expect(next(c.doctor.user, c.org, v)).rejects.toThrow("OUTCOME_REQUIRED");
    await finish(c.doctor.user, c.org, v);
    expect((await row(c.reception.user, c.org, c.facility, v))!.journey).toBe("after_doctor");
    // ← from "After the doctor" reopens the visit (by whoever ended it), then Finish again.
    await expect(back(c.nurse.user, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    expect((await back(c.doctor.user, c.org, v)).flow.journey).toBe("being_seen");
    await finish(c.doctor.user, c.org, v);
    // "Close visit": refused while money is due (Done only when settled), then leaves the queue once paid.
    await expect(next(c.lab.user, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    await expect(next(c.reception.user, c.org, v)).rejects.toThrow("NOT_SETTLED");
    // 03.08c: once paid, with nothing ordered, the visit goes to Done by itself.
    await takePayment(c.cashier.user, c.org, v, "mobile_money", "mtn", "MM-TEST-1");
    expect(await row(c.reception.user, c.org, c.facility, v)).toBeUndefined();
    const events = await asSuperuser<{ event: string; details: { auto?: boolean } }>(
      "select event, details from queue_events where visit_id = $1 and event <> 'moved' order by id", [v]);
    expect(events.rows.map((e) => e.event)).toEqual(["checked_in", "sent_to_doctor", "sent_back", "sent_to_doctor", "called",
      "sent_back", "called", "closed", "reopened", "closed", "closed"]);
    expect(events.rows.at(-1)!.details).toEqual({ auto: true });
    const audit = await asSuperuser<{ summary: { vitals_skipped: boolean } }>(
      "select summary from audit_events where organization_id = $1 and action = 'visit.sent_to_doctor' order by seq", [c.org]);
    expect(audit.rows.map((a) => a.summary.vitals_skipped)).toEqual([false, false]);
  });
});

describe("taking payment from the queue", () => {
  it("issues the bill and takes the whole amount; cash joins the person's open register", async () => {
    const c = await clinic("Flow-Pay");
    const v = await c.arrive("Alpha");
    for (const who of [c.reception.user, c.nurse.user, c.admin.user]) {
      await expect(takePayment(who, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(takePayment(c.cashier.user, c.org, v, "mobile_money", "mtn", null)).rejects.toThrow("REFERENCE_REQUIRED");
    // Cash needs the cashier's open register (queue fixes).
    await expect(takePayment(c.cashier.user, c.org, v)).rejects.toThrow("NO_OPEN_REGISTER");
    const session = await call<{ id: string }>(c.cashier.user, "select public.open_cash_session($1, $2, 10000, null, $3) as r",
      [c.org, c.facility, key()]);
    const paid = await takePayment(c.cashier.user, c.org, v);
    expect(paid.flow).toMatchObject({ pay_tag: "paid", due_minor: 0 });
    const receipt = await asSuperuser<{ cash_session_id: string; total_minor: string }>(
      "select cash_session_id, total_minor from receipts where id = $1", [paid.receipts[0]!.receipt_id]);
    expect(receipt.rows[0]).toEqual({ cash_session_id: session.id, total_minor: "5000" });
    await expect(takePayment(c.cashier.user, c.org, v)).rejects.toThrow("NOTHING_TO_PAY");
    // Mobile Money with its reference, by the owner.
    const w = await c.arrive("Bravo");
    expect((await takePayment(c.owner, c.org, w, "mobile_money", "orange", "OM-2612-0001")).flow.pay_tag).toBe("paid");
  });
});

describe("bill to invoice", () => {
  it("is for the desk (owner, admin, reception, cashier: 20270218000001); asks who pays; the balance goes to Finance → Unpaid", async () => {
    const c = await clinic("Flow-Later");
    const v = await c.arrive("Alpha");
    for (const who of [c.nurse.user, c.doctor.user]) {
      await expect(billLater(who, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(billLater(c.admin.user, c.org, v, "neighbour")).rejects.toThrow("INVALID_PAYER");
    await expect(billLater(c.admin.user, c.org, v, "insurer", null)).rejects.toThrow("PAYER_NAME_REQUIRED");
    await expect(billLater(c.admin.user, c.org, v, "employer", "Brasseries Test SA", "2020-01-01")).rejects.toThrow("INVALID_DUE_DATE");
    const due = (await asSuperuser<{ d: string }>("select to_char(current_date + 30, 'YYYY-MM-DD') as d")).rows[0]!.d;
    const r = await billLater(c.admin.user, c.org, v, "insurer", "Assurance Test", due);
    // An insurer is tagged "invoiced" for now; its payer kind travels with it for the future "Insurance" tag.
    expect(r.flow).toMatchObject({ pay_tag: "invoiced", due_minor: 0 });
    expect(await row(c.reception.user, c.org, c.facility, v)).toMatchObject({ pay_tag: "invoiced", invoiced_minor: "5000",
      payer_kind: "insurer", payment_required: false });
    const inv = await asSuperuser<{ status: string; payer_name: string; due_on: string; billed_later_by: string }>(
      "select status, payer_name, to_char(due_on, 'YYYY-MM-DD') as due_on, billed_later_by from invoices where visit_id = $1", [v]);
    expect(inv.rows[0]).toEqual({ status: "issued", payer_name: "Assurance Test", due_on: due, billed_later_by: c.admin.user });
    await expect(billLater(c.admin.user, c.org, v)).rejects.toThrow("NOTHING_TO_PAY");
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'invoice.bill_later'", [c.org]);
    expect(audit.rows[0]!.summary).toMatchObject({ payer_kind: "insurer", due_minor: 5000 });
    // The bill is paid later at the desk: the tag becomes "Paid".
    const issued = await asSuperuser<{ id: string; row_version: number }>("select id, row_version from invoices where visit_id = $1", [v]);
    await asUser(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5)", [c.org, issued.rows[0]!.id,
      issued.rows[0]!.row_version, JSON.stringify([{ method: "cash", amount_minor: 5000 }]), key()]);
    expect((await row(c.reception.user, c.org, c.facility, v))!.pay_tag).toBe("paid");
  });
});
