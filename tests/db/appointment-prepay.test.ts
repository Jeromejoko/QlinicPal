import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Paying a future appointment in advance (docs/feature-specs/appointment-prepay.md): Take payment before the day,
// Move keeps it, Cancel asks refund or credit, and on the day the money pays the visit's fee. Synthetic people only.
interface Appt {
  id: string; row_version: number; status: string; pay_choice: string | null; payer_kind: string | null;
  payer_name: string | null; prepaid_minor: number; money: string | null; receipt?: { receipt_number: string } | null;
}
interface Visit { id: string; pay_choice: string; flow: { pay_tag: string | null; due_minor: number } }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const apptVersion = (id: string) =>
  asSuperuser<{ row_version: number }>("select row_version from appointments where id = $1", [id]).then((r) => r.rows[0]!.row_version);

interface Pay { method?: string | null; provider?: string | null; payerKind?: string | null; payerName?: string | null; dueOn?: string | null }
const setPayment = async (user: string, org: string, appt: string, choice: string, o: Pay = {}) =>
  call<Appt>(user, "select public.set_appointment_payment($1, $2, $3, $4, $5, $6, $11, $7, $8, $9, $10) as r",
    [org, appt, await apptVersion(appt), choice, o.method ?? (choice === "paid" ? "cash" : null), o.provider ?? null,
      o.payerKind ?? null, o.payerName ?? null, o.dueOn ?? null, key(), o.method === "mobile_money" ? "MM-0001" : null]);
const cancel = async (user: string, org: string, appt: string, money: string | null = null) =>
  call<Appt>(user, "select public.cancel_appointment($1, $2, $3, 'patient_request', $4, $5) as r",
    [org, appt, await apptVersion(appt), key(), money]);
const arrive = async (user: string, org: string, facility: string, appt: string, settle: string, o: Pay = {}) =>
  call<Visit>(user, "select public.arrive_visit($1, $2, $3, $4, null, false, $5, $6, null, null, $7, $8, null, $9) as r",
    [org, facility, appt, await apptVersion(appt), settle, o.method ?? (settle === "pay" ? "cash" : null),
      o.payerKind ?? null, o.payerName ?? null, key()]);
const decide = (user: string, org: string, adjustment: string, approve: boolean) =>
  call<unknown>(user, "select public.decide_adjustment($1, $2, $3, null, $4) as r", [org, adjustment, approve, key()]);
const prepayment = (appt: string) =>
  asSuperuser<{ state: string; amount_minor: string; applied_minor: string; adjustment_id: string | null; invoice_id: string }>(
    "select state, amount_minor, applied_minor, adjustment_id, invoice_id from prepayments where appointment_id = $1", [appt])
    .then((r) => r.rows[0]);
// The day has come: the appointment is now (booking rules are tested elsewhere).
const today = (appt: string) =>
  asSuperuser("update appointments set starts_at = now(), ends_at = now() + interval '20 minutes' where id = $1", [appt]);

async function clinic(label: string) {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = 'before_doctor' where id = $1", [c.org]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  for (const type of ["consultation", "follow_up"]) {
    await asUser(c.owner, "select public.set_visit_type_service($1, $2, $3, $4)", [c.org, type, service.id, key()]);
  }
  const newPatient = (family: string) =>
    call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  // An appointment some days ahead with the doctor, written directly: booking rules are tested elsewhere.
  const book = async (family: string, days = 3, patientId?: string) => {
    const p = patientId ?? await newPatient(family);
    const { rows } = await asSuperuser<{ id: string }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now() + make_interval(days => $5), now() + make_interval(days => $5) + interval '20 minutes',
               'consultation') returning id`,
      [c.org, c.facility, p, doctor.membership, days]);
    return { id: rows[0]!.id, patient: p };
  };
  const openRegister = () => asUser(cashier.user, "select public.open_cash_session($1, $2, 10000, null, $3)", [c.org, c.facility, key()]);
  return { ...c, reception, cashier, doctor, lab, service: service.id, book, openRegister };
}

describe("Take payment before the day", () => {
  it("the cashier takes the fee now: a paid bill and receipt, the money held for the appointment", async () => {
    const c = await clinic("Pp-Pay");
    await c.openRegister();
    const a = await c.book("Alpha");
    // Taking money is the cashier's; a lab technician is not at the desk.
    await expect(setPayment(c.reception.user, c.org, a.id, "paid")).rejects.toThrow("PERMISSION_DENIED");
    await expect(setPayment(c.lab.user, c.org, a.id, "free")).rejects.toThrow("PERMISSION_DENIED");

    const paid = await setPayment(c.cashier.user, c.org, a.id, "paid", { method: "mobile_money", provider: "mtn" });
    expect(paid).toMatchObject({ status: "booked", pay_choice: "paid", prepaid_minor: 5000, money: "held" });
    expect(paid.receipt?.receipt_number).toBeTruthy();
    const p = await prepayment(a.id);
    expect(p).toMatchObject({ state: "held", amount_minor: "5000", applied_minor: "0" });
    const bill = await asSuperuser<{ kind: string; status: string; total_minor: string; paid_minor: string; appointment_id: string }>(
      "select kind, status, total_minor, paid_minor, appointment_id from invoices where id = $1", [p!.invoice_id]);
    expect(bill.rows[0]).toEqual({ kind: "patient", status: "paid", total_minor: "5000", paid_minor: "5000", appointment_id: a.id });
    const audit = await asSuperuser<{ action: string }>(
      "select action from audit_events where organization_id = $1 and entity_id = $2", [c.org, a.id]);
    expect(audit.rows.map((r) => r.action)).toContain("appointment.payment");

    // Paying twice is refused; Move keeps the payment (same appointment).
    await expect(setPayment(c.cashier.user, c.org, a.id, "paid")).rejects.toThrow("ALREADY_PAID");
    await expect(setPayment(c.reception.user, c.org, a.id, "free")).rejects.toThrow("ALREADY_PAID");
    await asSuperuser("update appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = $1",
      [a.id]);
    expect(await prepayment(a.id)).toMatchObject({ state: "held", amount_minor: "5000" });
    const kept = await asSuperuser<{ pay_choice: string }>("select pay_choice from appointments where id = $1", [a.id]);
    expect(kept.rows[0]!.pay_choice).toBe("paid");
  });

  it("stores Invoiced (to a payer) and Free from anyone at the desk, and refuses a type with no fee", async () => {
    const c = await clinic("Pp-Store");
    const a = await c.book("Bravo");
    await expect(setPayment(c.reception.user, c.org, a.id, "invoiced", { payerKind: "insurer" })).rejects.toThrow("PAYER_NAME_REQUIRED");
    const inv = await setPayment(c.reception.user, c.org, a.id, "invoiced", { payerKind: "insurer", payerName: "Assurance Test" });
    expect(inv).toMatchObject({ pay_choice: "invoiced", payer_kind: "insurer", payer_name: "Assurance Test", prepaid_minor: 0 });
    // Changed to Free: the payer is cleared.
    const free = await setPayment(c.reception.user, c.org, a.id, "free");
    expect(free).toMatchObject({ pay_choice: "free", payer_kind: null, payer_name: null });
    expect((await asSuperuser("select 1 from invoices where appointment_id = $1", [a.id])).rowCount).toBe(0);

    await c.openRegister();
    const b = await c.book("Charlie");
    await asSuperuser("delete from visit_type_services where organization_id = $1 and visit_type = 'consultation'", [c.org]);
    await expect(setPayment(c.cashier.user, c.org, b.id, "paid")).rejects.toThrow("NO_VISIT_FEE");
  });

  it("an idle request is replayed, not paid twice", async () => {
    const c = await clinic("Pp-Idem");
    await c.openRegister();
    const a = await c.book("Delta");
    const k = key();
    const v = await apptVersion(a.id);
    const once = () => call<Appt>(c.cashier.user,
      "select public.set_appointment_payment($1, $2, $3, 'paid', 'cash', null, null, null, null, null, $4) as r", [c.org, a.id, v, k]);
    const first = await once();
    const again = await once();
    expect(again).toEqual(first);
    expect((await asSuperuser("select 1 from payments p join payment_allocations pa on pa.payment_id = p.id join invoices i on i.id = pa.invoice_id where i.appointment_id = $1", [a.id])).rowCount).toBe(1);
  });
});

describe("Cancel a paid appointment", () => {
  it("asks what happens to the money; Keep as credit pays the next visit's fee", async () => {
    const c = await clinic("Pp-Credit");
    await c.openRegister();
    const a = await c.book("Echo");
    await setPayment(c.cashier.user, c.org, a.id, "paid");
    await expect(cancel(c.reception.user, c.org, a.id)).rejects.toThrow("MONEY_CHOICE_REQUIRED");
    const cancelled = await cancel(c.reception.user, c.org, a.id, "credit");
    expect(cancelled).toMatchObject({ status: "cancelled", money: "credit", prepaid_minor: 0 });

    // A later appointment of the same patient: the board shows the credit, and Next uses it.
    const b = await c.book("Echo", 0, a.patient);
    await today(b.id);
    const board = await call<{ booked: { appointment_id: string; credit_minor: number; prepaid_minor: number }[] }>(
      c.reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
    expect(board.booked.find((x) => x.appointment_id === b.id)).toMatchObject({ credit_minor: 5000, prepaid_minor: 0 });
    const v = await arrive(c.reception.user, c.org, c.facility, b.id, "none");
    expect(v).toMatchObject({ pay_choice: "paid", flow: { pay_tag: "paid" } });
    expect(await prepayment(a.id)).toMatchObject({ state: "used", applied_minor: "5000" });
    const uses = await asSuperuser<{ visit_id: string; amount_minor: string }>(
      "select visit_id, amount_minor from prepayment_uses where organization_id = $1", [c.org]);
    expect(uses.rows).toEqual([{ visit_id: v.id, amount_minor: "5000" }]);
    // The credit is spent.
    const after = await asSuperuser<{ c: string }>("select private.patient_credit($1, $2)::text as c", [c.org, a.patient]);
    expect(after.rows[0]!.c).toBe("0");
  });

  it("Refund raises a request in Finance; approved → refunded, refused → the patient's credit", async () => {
    const c = await clinic("Pp-Refund");
    await c.openRegister();
    const a = await c.book("Foxtrot");
    await setPayment(c.cashier.user, c.org, a.id, "paid");
    const cancelled = await cancel(c.reception.user, c.org, a.id, "refund");
    expect(cancelled).toMatchObject({ status: "cancelled", money: "refund_requested" });
    const p = await prepayment(a.id);
    const adj = await asSuperuser<{ kind: string; status: string; amount_minor: string; method: string; reason: string }>(
      "select kind, status, amount_minor, method, reason from billing_adjustments where id = $1", [p!.adjustment_id]);
    expect(adj.rows[0]).toEqual({ kind: "refund", status: "pending", amount_minor: "5000", method: "cash",
      reason: "Appointment cancelled" });
    // The person who cancelled cannot approve; the owner can.
    await decide(c.owner, c.org, p!.adjustment_id!, true);
    expect(await prepayment(a.id)).toMatchObject({ state: "refunded" });
    const refunded = await asSuperuser<{ refunded_minor: string }>("select refunded_minor from invoices where id = $1", [p!.invoice_id]);
    expect(refunded.rows[0]!.refunded_minor).toBe("5000");

    const b = await c.book("Golf");
    await setPayment(c.cashier.user, c.org, b.id, "paid");
    await cancel(c.reception.user, c.org, b.id, "refund");
    const pb = await prepayment(b.id);
    await decide(c.owner, c.org, pb!.adjustment_id!, false);
    expect(await prepayment(b.id)).toMatchObject({ state: "credit" });
  });

  it("an unpaid appointment cancels as before, with no money question", async () => {
    const c = await clinic("Pp-Plain");
    const a = await c.book("Hotel");
    expect(await cancel(c.reception.user, c.org, a.id)).toMatchObject({ status: "cancelled", money: null });
  });
});

describe("On the day", () => {
  it("money paid in advance pays the fee: Next with nothing to choose marks the visit paid", async () => {
    const c = await clinic("Pp-Day");
    await c.openRegister();
    const a = await c.book("India");
    await setPayment(c.cashier.user, c.org, a.id, "paid");
    // Not before the day.
    await expect(arrive(c.reception.user, c.org, c.facility, a.id, "none")).rejects.toThrow("NOT_TODAY");
    await today(a.id);
    const board = await call<{ booked: { appointment_id: string; pay_choice: string; prepaid_minor: number }[] }>(
      c.reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
    expect(board.booked[0]).toMatchObject({ appointment_id: a.id, pay_choice: "paid", prepaid_minor: 5000 });
    // The receptionist (who cannot take money) lets the patient in: already paid.
    const v = await arrive(c.reception.user, c.org, c.facility, a.id, "none");
    expect(v).toMatchObject({ pay_choice: "paid", flow: { pay_tag: "paid", due_minor: 0 } });
    expect(await prepayment(a.id)).toMatchObject({ state: "used" });
    // The visit's bill no longer carries the fee: nothing is charged twice.
    const bills = await asSuperuser<{ total_minor: string }>("select total_minor from invoices where visit_id = $1", [v.id]);
    expect(bills.rows.every((r) => r.total_minor === "0")).toBe(true);
  });

  it("a stored Invoiced or Free choice is applied with Next", async () => {
    const c = await clinic("Pp-Choice");
    const a = await c.book("Juliet");
    await setPayment(c.reception.user, c.org, a.id, "invoiced", { payerKind: "employer", payerName: "Société Test" });
    await today(a.id);
    const v = await arrive(c.reception.user, c.org, c.facility, a.id, "bill", { payerKind: "employer", payerName: "Société Test" });
    expect(v).toMatchObject({ pay_choice: "invoiced", flow: { pay_tag: "invoiced" } });

    const b = await c.book("Kilo");
    await setPayment(c.reception.user, c.org, b.id, "free");
    await today(b.id);
    // Free became Waive at check-in (queue fixes): a reason and someone else who approves.
    await expect(arrive(c.reception.user, c.org, c.facility, b.id, "free")).rejects.toThrow("INVALID_REQUEST");
    const w = await call<Visit>(c.reception.user,
      "select public.arrive_visit($1, $2, $3, $4, null, false, 'waive', null, null, null, null, null, null, $5, 'Indigent patient', $6) as r",
      [c.org, c.facility, b.id, await apptVersion(b.id), key(), c.owner]);
    expect(w.pay_choice).toBe("waived");
  });

  it("a fee raised since the payment is not covered: the bill stays to pay and the money becomes credit", async () => {
    const c = await clinic("Pp-Raise");
    await c.openRegister();
    const a = await c.book("Lima");
    await setPayment(c.cashier.user, c.org, a.id, "paid");
    const sv = await asSuperuser<{ row_version: number }>("select row_version from services where id = $1", [c.service]);
    await asUser(c.owner, "select public.set_service_price($1, $2, $3, 7000, $4)", [c.org, c.service, sv.rows[0]!.row_version, key()]);
    await today(a.id);
    const v = await arrive(c.reception.user, c.org, c.facility, a.id, "none");
    expect(v.flow.pay_tag).toBe("to_pay");
    expect(await prepayment(a.id)).toMatchObject({ state: "credit", applied_minor: "0" });
  });

  it("a missed (no-show) paid appointment is the patient's credit for the next visit", async () => {
    const c = await clinic("Pp-NoShow");
    await c.openRegister();
    const a = await c.book("Mike");
    await setPayment(c.cashier.user, c.org, a.id, "paid");
    await asSuperuser("update appointments set status = 'no_show' where id = $1", [a.id]);
    const credit = await asSuperuser<{ c: string }>("select private.patient_credit($1, $2)::text as c", [c.org, a.patient]);
    expect(credit.rows[0]!.c).toBe("5000");
    const b = await c.book("Mike", 0, a.patient);
    await today(b.id);
    const v = await arrive(c.reception.user, c.org, c.facility, b.id, "none");
    expect(v.flow.pay_tag).toBe("paid");
  });
});

describe("isolation", () => {
  it("another clinic cannot pay, cancel or see the money", async () => {
    const c = await clinic("Pp-Iso-A");
    const other = await clinic("Pp-Iso-B");
    await c.openRegister();
    const a = await c.book("November");
    await expect(setPayment(other.owner, c.org, a.id, "free")).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(setPayment(other.owner, other.org, a.id, "free")).rejects.toThrow(/NOT_FOUND|CONFLICT/);
    await setPayment(c.cashier.user, c.org, a.id, "paid");
    await expect(cancel(other.owner, other.org, a.id, "credit")).rejects.toThrow(/NOT_FOUND|CONFLICT/);
    // The tables are closed to the browser.
    await expect(asUser(c.owner, "select * from public.prepayments", [])).rejects.toThrow(/permission denied/);
    await expect(asUser(c.owner, "select * from public.prepayment_uses", [])).rejects.toThrow(/permission denied/);
  });
});
