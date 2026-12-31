import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, clinicDay, createClinic, key, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Home, part 2 (docs/feature-specs/09.15-home.md): Record expense, its receipt, and a clinician's own day. Synthetic data only.
interface Expense { id: string; status: string; row_version: number; paid_from: string | null; has_receipt: boolean; spent_on: string; amount_minor: number }
interface Day { notes: { note_id: string; visit_id: string; kind: string; day: string; family_name: string | null }[]; seen: string[] }
type Clinic = Awaited<ReturnType<typeof clinic>>;

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const record = (user: string, c: { org: string; facility: string; category: string }, o: { amount?: number; from?: string | null; what?: string; k?: string } = {}) =>
  call<Expense>(user, "select public.record_expense($1, $2, $3, $4, $5, $6, $7) as r", [c.org, c.facility, c.category,
    o.what ?? "Carburant du groupe électrogène", o.amount ?? 15000, o.from === undefined ? "mobile_money" : o.from, o.k ?? key()]);
const decide = (user: string, org: string, e: Expense, approve: boolean) =>
  call<Expense>(user, "select public.decide_expense($1, $2, $3, $4, 'Vu avec le directeur', $5) as r", [org, e.id, e.row_version, approve, key()]);
const list = (user: string, org: string) => call<{ expenses: Expense[] }>(user, "select public.list_expenses($1, null, $2, $3) as r",
  [org, clinicDay(-1), clinicDay(0)]).then((r) => r.expenses);
const fileOf = (org: string, expense: string, receipt: string, extension = "jpg") => `org/${org}/expenses/${expense}/${receipt}.${extension}`;
const upload = (user: string, name: string, meta: object = { mimetype: "image/jpeg", size: 2048 }) =>
  asUser(user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)", [name, JSON.stringify(meta)]);
const add = (user: string, org: string, expense: string, receipt: string, k = key()) =>
  call<Expense>(user, "select public.add_expense_receipt($1, $2, $3, $4) as r", [org, expense, receipt, k]);
const open = (user: string, org: string, expense: string) =>
  call<{ storage_path: string }>(user, "select public.open_expense_receipt($1, $2) as r", [org, expense]).then((r) => r.storage_path);
const readable = (user: string, name: string) => asUser(user, "select 1 from storage.objects where name = $1", [name]).then((r) => r.rowCount === 1);

async function clinic(label: string) {
  const c = await createClinic(label);
  const staff = async (role: string, name: string) => (await addStaff(c.owner, c.org, [role], name)).user;
  const category = (await call<{ id: string }[]>(c.owner, "select public.list_expense_categories($1) as r", [c.org]))[0]!.id;
  return { ...c, category, cashier: await staff("cashier", "Carl Caisse"), cashier2: await staff("cashier", "Cora Caisse"),
    owner2: await staff("owner", "Odile Directrice"), reception: await staff("receptionist", "Aline Accueil"),
    nurse: await staff("nurse", "Nora Soins"), doctor: await staff("doctor", "Dina Docteur"), doctor2: await staff("doctor", "Dan Docteur"),
    lab: await staff("lab_technician", "Léo Labo") };
}
let c: Clinic;
let other: Clinic;
beforeAll(async () => {
  c = await clinic("HomeA");
  other = await clinic("HomeB");
}, 60000);

describe("Record expense, the short form", () => {
  it("is spent today, waits for approval, keeps how it is paid, and is no money out yet", async () => {
    const k = key();
    const e = await record(c.cashier, c, { k });
    expect(e).toMatchObject({ status: "pending", paid_from: "mobile_money", has_receipt: false, spent_on: clinicDay(0), amount_minor: 15000 });
    // The same tap sent twice is one expense.
    expect((await record(c.cashier, c, { k })).id).toBe(e.id);
    await expect(record(c.cashier, c, { k, amount: 1 })).rejects.toThrow("IDEMPOTENCY");
    expect((await asSuperuser("select 1 from journal_entries where source_id = $1", [e.id])).rowCount).toBe(0);
    // The person who asked cannot approve; the payment still says for itself how it was made.
    await expect(decide(c.cashier, c.org, e, true)).rejects.toThrow("PERMISSION_DENIED");
    const approved = await decide(c.owner, c.org, e, true);
    const paid = await call<Expense & { method: string }>(c.cashier, "select public.pay_expense($1, $2, $3, 'cash', null, null, $4) as r",
      [c.org, e.id, approved.row_version, key()]);
    expect(paid).toMatchObject({ status: "paid", method: "cash", paid_from: "mobile_money" });
    await expect(asSuperuser("update expenses set paid_from = 'cash' where id = $1", [e.id])).rejects.toThrow("IMMUTABLE_RECORD");
  });
  it("has the same checks as the long form", async () => {
    await expect(record(c.cashier, c, { from: "card" })).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.cashier, c, { from: null })).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.cashier, c, { amount: 0 })).rejects.toThrow("INVALID_AMOUNT");
    await expect(record(c.cashier, c, { what: "x" })).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.cashier, { ...c, category: other.category })).rejects.toThrow("CATEGORY_UNAVAILABLE");
    await expect(record(c.cashier, { ...c, facility: other.facility })).rejects.toThrow("NOT_FOUND");
    for (const user of [c.reception, c.nurse, c.doctor, c.lab, other.cashier, other.owner]) {
      await expect(record(user, c)).rejects.toThrow("PERMISSION_DENIED");
    }
    // The long form still works and says nothing about where the money comes from.
    const long = await call<Expense>(c.cashier, "select public.create_expense($1, $2, $3, 'Loyer du mois', 90000, $4, null, $5) as r",
      [c.org, c.facility, c.category, clinicDay(-2), key()]);
    expect(long).toMatchObject({ status: "pending", paid_from: null, spent_on: clinicDay(-2) });
  });
});

describe("the photo of the receipt", () => {
  it("is added once, by the person who asked, and never changed", async () => {
    const e = await record(c.cashier, c);
    const id = randomUUID();
    const name = fileOf(c.org, e.id, id);
    // Storage takes a file only from them, only in this expense's folder.
    for (const user of [c.cashier2, c.owner, c.reception, other.cashier]) await expect(upload(user, name)).rejects.toThrow(/row-level security/);
    await expect(upload(c.cashier, fileOf(other.org, e.id, id))).rejects.toThrow(/row-level security/);
    await expect(upload(c.cashier, fileOf(c.org, randomUUID(), id))).rejects.toThrow(/row-level security/);
    await expect(upload(c.cashier, fileOf(c.org, e.id, id, "pdf"))).rejects.toThrow(/row-level security/);
    await expect(add(c.cashier, c.org, e.id, id)).rejects.toThrow("FILE_NOT_FOUND");
    await upload(c.cashier, name);
    for (const user of [c.cashier2, c.owner]) await expect(add(user, c.org, e.id, id)).rejects.toThrow("NOT_FOUND");
    await expect(add(c.reception, c.org, e.id, id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(add(other.cashier, c.org, e.id, id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(add(other.cashier, other.org, e.id, id)).rejects.toThrow("NOT_FOUND");
    const k = key();
    expect((await add(c.cashier, c.org, e.id, id, k)).has_receipt).toBe(true);
    expect((await add(c.cashier, c.org, e.id, id, k)).has_receipt).toBe(true);
    await expect(add(c.cashier, c.org, e.id, randomUUID())).rejects.toThrow("ALREADY_EXISTS");
    await expect(upload(c.cashier, fileOf(c.org, e.id, randomUUID()))).rejects.toThrow(/row-level security/);
    // Neither the row nor the file is replaced or deleted.
    await expect(asSuperuser("update expense_receipts set size_bytes = 1 where id = $1", [id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from expense_receipts where id = $1", [id])).rejects.toThrow("APPEND_ONLY");
    await open(c.cashier, c.org, e.id);
    expect((await asUser(c.cashier, "delete from storage.objects where name = $1", [name])).rowCount).toBe(0);
    expect((await asUser(c.cashier, "update storage.objects set metadata = '{}' where name = $1", [name])).rowCount).toBe(0);
    await expect(asUser(c.cashier, "select 1 from public.expense_receipts")).rejects.toThrow(/permission denied/);
  });
  it("a wrong file is refused, and none is taken once the expense is rejected", async () => {
    const e = await record(c.cashier, c);
    const id = randomUUID();
    await upload(c.cashier, fileOf(c.org, e.id, id), { mimetype: "text/html", size: 20 });
    await expect(add(c.cashier, c.org, e.id, id)).rejects.toThrow("INVALID_FILE");
    await decide(c.owner, c.org, e, false);
    await expect(upload(c.cashier, fileOf(c.org, e.id, randomUUID()))).rejects.toThrow(/row-level security/);
    await expect(add(c.cashier, c.org, e.id, id)).rejects.toThrow("INVALID_TRANSITION");
  });
  it("is read only by who sees the expense, only after a logged opening", async () => {
    const e = await record(c.cashier, c, { what: "Réparation du climatiseur" });
    const id = randomUUID();
    const name = fileOf(c.org, e.id, id);
    await upload(c.cashier, name);
    await add(c.cashier, c.org, e.id, id);
    for (const user of [c.cashier, c.owner]) {
      expect(await readable(user, name)).toBe(false);
      expect(await open(user, c.org, e.id)).toBe(name);
      expect(await readable(user, name)).toBe(true);
    }
    // Another cashier sees neither the pending expense nor its receipt; once approved, both.
    await expect(open(c.cashier2, c.org, e.id)).rejects.toThrow("NOT_FOUND");
    expect((await list(c.cashier2, c.org)).map((x) => x.id)).not.toContain(e.id);
    await decide(c.owner, c.org, e, true);
    expect(await open(c.cashier2, c.org, e.id)).toBe(name);
    for (const user of [c.reception, c.doctor, other.owner, other.cashier]) {
      await expect(open(user, c.org, e.id)).rejects.toThrow("NOT_FOUND");
      expect(await readable(user, name)).toBe(false);
    }
    await expect(open(other.owner, other.org, e.id)).rejects.toThrow("NOT_FOUND");
    const audit = await asSuperuser<{ action: string; summary: object }>("select action, summary from audit_events where entity_id = $1 order by seq", [e.id]);
    expect(audit.rows.map((a) => a.action)).toEqual(["expense.create", "expense.receipt_add", "expense.receipt_open", "expense.receipt_open",
      "expense.approve", "expense.receipt_open"]);
    expect(JSON.stringify(audit.rows)).not.toContain("climatiseur");
  });
});

describe("a clinician's own day", () => {
  let n = 0;
  const day = (user: string, x: Clinic = c) => call<Day>(user, "select public.my_clinical_day($1, $2) as r", [x.org, x.facility]);
  /** A visit already with a doctor, set directly: how it gets there is tested elsewhere. */
  async function visit(x: Clinic, doctor: string) {
    const p = await call<{ patient_id: string }>(x.reception, "select public.register_patient($1, $2, $3, 'Fictive', 'female', null, $4, null, null, null, null, null, null, '[]', $5) as r",
      [x.org, x.facility, `Testa${++n}`, 20 + n, key()]);
    const v = await call<{ id: string }>(x.reception, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [x.org, x.facility, p.patient_id, key()]);
    await passGate(v.id);
    await asSuperuser(`update visits set status = 'in_care', with_membership_id = (select id from memberships where user_id = $2 and organization_id = $3)
      where id = $1`, [v.id, doctor, x.org]);
    return v.id;
  }
  const note = (user: string, x: Clinic, v: string) => call<{ id: string }>(user, "select public.start_note($1, $2, 'consultation', $3) as r", [x.org, v, key()]);
  const finish = async (user: string, x: Clinic, v: string) => {
    const { row_version } = (await asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [v])).rows[0]!;
    await call(user, "select public.finish_consultation($1, $2, $3, 'finished', 'home', null, null, $4) as r", [x.org, v, row_version, key()]);
  };

  it("lists my unsigned notes once the patient has gone, and the visits I finished today", async () => {
    const v = await visit(c, c.doctor);
    const mine = await note(c.doctor, c, v);
    // The patient is still here: nothing was forgotten yet.
    expect(await day(c.doctor)).toEqual({ notes: [], seen: [] });
    await finish(c.doctor, c, v);
    const after = await day(c.doctor);
    expect(after.seen).toEqual([v]);
    expect(after.notes).toEqual([{ note_id: mine.id, visit_id: v, kind: "consultation", day: clinicDay(0), family_name: expect.stringMatching(/testa/i), given_names: "Fictive" }]);
    // Another doctor and the nurse have their own list, and see nothing of mine.
    expect(await day(c.doctor2)).toEqual({ notes: [], seen: [] });
    expect(await day(c.nurse)).toEqual({ notes: [], seen: [] });
    // Signed: it leaves the list, the visit stays seen.
    await asSuperuser("update clinical_notes set status = 'signed', draft = null, current_version = 1 where id = $1", [mine.id]);
    expect(await day(c.doctor)).toEqual({ notes: [], seen: [v] });
  });
  it("only for who writes notes, and only in their own clinic", async () => {
    for (const user of [c.owner, c.reception, c.cashier, c.lab, other.doctor]) await expect(day(user)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.doctor, "select public.my_clinical_day($1, $2) as r", [other.org, c.facility])).rejects.toThrow("NOT_FOUND");
  });
});
