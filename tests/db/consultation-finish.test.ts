// Screen standard, phase 3 (docs/feature-specs/screen-standard-phase-3.md): "Finish" signs the note or keeps the draft, sends
// the tests to the lab and moves the ticket: Finished, Tests today (back in Waiting, "At lab" then "Results ready", no
// second fee) or Come back another day. Synthetic data only.
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, checkInLab, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

type Note = { id: string; status: string; row_version: number; current_version: number; draft: Record<string, unknown> | null };
type Finished = { stage: string; row_version: number; next: string; signed: boolean; assigned_membership_id: string | null;
  follow_up: { id: string; due_on: string | null; when: string } | null };
type Card = { visit_id: string; service_label: string; stage: string; lab_wait?: string | null; at_lab_since?: string | null };

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const rows = <T>(sql: string, args: unknown[]) => asSuperuser<T & Record<string, unknown>>(sql, args).then((r) => r.rows);
const visitRow = (id: string) => rows<{ status: string; row_version: number; stage: string; at_lab_since: string | null;
  gate_outcome: string | null; assigned_membership_id: string | null; lab_wait: string | null }>(
  `select v.status, v.row_version, private.visit_stage(v) as stage, v.at_lab_since, v.gate_outcome, v.assigned_membership_id,
          private.visit_lab_wait(v) as lab_wait from visits v where v.id = $1`, [id]).then((r) => r[0]!);
const orders = (visit: string) => rows<{ id: string; board_stage: string; gate_outcome: string | null; row_version: number;
  note_id: string | null; tests: string[]; delivered_at: string | null }>(
  `select o.id, o.board_stage, o.gate_outcome, o.row_version, o.note_id, o.delivered_at,
          array(select it.test_name from lab_order_items it where it.order_id = o.id and it.status <> 'cancelled'
                order by it.created_at) as tests
   from lab_orders o where o.visit_id = $1 order by o.created_at`, [visit]);

const DX = { code: "R53", label: "Fatigue", certainty: "provisional" };
const content = (over: Record<string, unknown> = {}) => ({ complaint: "Fatigue depuis deux semaines", history: null, examination: null,
  assessment: null, plan: null, diagnoses: [], prescriptions: [], advice: null, review_in_days: null, requests: [], referral: null,
  certificates: [], ...over });

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Mbarga");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const consultation = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consultation.id, key()]);
  const test = async (name: string) => {
    const s = await call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', 3000, $3) as r",
      [c.org, name, key()]);
    return (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({ name,
      section: "haematology", sample_type: "blood", service_id: s.id,
      parameters: [{ key: "v", name: "V", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 11.5, high: 16.5 }] }] }), key()])).id;
  };
  const hb = await test("Hémoglobine");
  const crp = await test("CRP");
  const ask = (id: string, name: string) => ({ category: "lab", test: name, test_id: id, urgent: false, note: null });
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  const start = async (visit: string, by = doctor) => call(by.user, "select public.start_visit($1, $2, $3, $4) as r",
    [c.org, visit, (await visitRow(visit)).row_version, key()]);
  // Checked in, paid with Mobile Money, and with the doctor.
  const seen = async (patientId: string, by = doctor) => {
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, patientId, key()]);
    const v = await call<{ id: string }>(reception.user,
      "select test_support.arrive_visit($1, $2, null, null, $3, false, 'none', null, null, null, null, null, null, $4, null) as r",
      [c.org, c.facility, card.walk_in_id, key()]);
    await pay({ visit: v.id }, 5000);
    await start(v.id, by);
    return v.id;
  };
  const pay = (t: { visit?: string; order?: string }, amount: number) => call(cashier.user,
    `select public.record_payment_decision($1, $2, $3, 'paid', $4, 'mobile_money', 'mtn', 'MM-TEST-1', null, null, null, null, null, $5) as r`,
    [c.org, t.visit ?? null, t.order ?? null, amount, key()]);
  const note = (visit: string, by = doctor) => call<Note>(by.user, "select public.start_note($1, $2, 'consultation', $3) as r",
    [c.org, visit, key()]);
  const finish = async (visit: string, next: string, o: { note?: Note; content?: unknown; sign?: boolean; followUp?: unknown; user?: string;
    org?: string; idem?: string; version?: number } = {}) => call<Finished>(o.user ?? doctor.user,
    "select public.finish_consultation($1, $2, $3, $4, 'home', $5, $6, $7) as r", [o.org ?? c.org, visit,
      o.version ?? (await visitRow(visit)).row_version, next,
      o.note ? JSON.stringify({ id: o.note.id, row_version: o.note.row_version, content: o.content, sign: o.sign ?? false }) : null,
      o.followUp === undefined ? null : JSON.stringify(o.followUp), o.idem ?? key()]);
  const card = async (visit: string) => {
    const b = await call<{ visits: Card[] }>(reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
    return b.visits.filter((v) => v.visit_id === visit);
  };
  // Sample, result (normal) and check, by the lab.
  const work = async (order: string) => {
    type Detail = { row_version: number; items: { id: string; status: string; row_version: number }[] };
    const read = () => call<Detail>(lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order]);
    await checkInLab(lab.user, c.org, order);
    let d = await read();
    await call(lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, order, d.items.map((i) => i.id), key()]);
    d = await read();
    for (const i of d.items.filter((x) => x.status === "collected")) {
      await call(lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
        [c.org, i.id, i.row_version, JSON.stringify({ v: 13 }), key()]);
    }
    d = await read();
    for (const i of d.items.filter((x) => x.status === "resulted")) {
      await call(lab.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, i.id, i.row_version, key()]);
    }
  };
  return { ...c, reception, cashier, nurse, doctor, doctor2, lab, hb, crp, ask, patient, start, seen, pay, note, finish, card, work };
}

describe("Tests today", () => {
  it("sends a draft's tests, keeps one ticket in Waiting, and never charges the consultation again", async () => {
    const c = await clinic("Finish-Tests");
    const v = await c.seen(await c.patient("Abena"));
    const n = await c.note(v);
    const r = await c.finish(v, "tests_today", { note: n, content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    expect(r).toMatchObject({ stage: "waiting", next: "tests_today", signed: false, assigned_membership_id: c.doctor.membership });

    // The note is still its author's draft; nothing was signed.
    const [kept] = await rows<{ status: string; current_version: number; draft: { complaint: string } }>(
      "select status, current_version, draft from clinical_notes where id = $1", [n.id]);
    expect(kept).toMatchObject({ status: "draft", current_version: 0, draft: { complaint: "Fatigue depuis deux semaines" } });
    const other = await call<{ notes: unknown[] }>(c.doctor2.user, "select public.open_visit_notes($1, $2) as r", [c.org, v]);
    expect(other.notes).toHaveLength(0);

    // One ticket, the same number, At lab.
    expect(await c.card(v)).toEqual([expect.objectContaining({ service_label: "C-001", stage: "waiting", lab_wait: "at_lab" })]);
    const [order] = await orders(v);
    expect(order).toMatchObject({ board_stage: "requested", tests: ["Hémoglobine"], note_id: n.id });
    // The desk cannot cancel someone already seen, nor say they left before being seen.
    await expect(call(c.reception.user, "select public.patient_left($1, $2, $3, 'left_before_seen', $4) as r",
      [c.org, v, (await visitRow(v)).row_version, key()])).rejects.toThrow("INVALID_TRANSITION");

    await c.pay({ order: order!.id }, 3000);
    await c.work(order!.id);
    expect((await visitRow(v)).lab_wait).toBe("results_ready");
    expect((await c.card(v))[0]).toMatchObject({ lab_wait: "results_ready" });

    // The doctor takes them again: nothing to pay, the label is gone, and reading the results takes them off the lab's board.
    await c.start(v);
    expect(await visitRow(v)).toMatchObject({ stage: "with_doctor", at_lab_since: null, gate_outcome: "paid" });
    await call(c.doctor.user, "select public.list_visit_lab_orders($1, $2) as r", [c.org, v]);
    expect((await orders(v))[0]).toMatchObject({ board_stage: "done" });
    const fees = await rows<{ n: number }>(`select count(*)::int as n from invoice_items ii join invoices i on i.id = ii.invoice_id
      where i.visit_id = $1 and ii.description = 'Consultation générale'`, [v]);
    expect(fees[0]!.n).toBe(1);

    // Signing at the end does not order the test twice.
    const [draft] = await rows<{ row_version: number }>("select row_version from clinical_notes where id = $1", [n.id]);
    const end = await c.finish(v, "finished", { note: { ...n, row_version: draft!.row_version }, sign: true,
      content: content({ diagnoses: [DX], requests: [c.ask(c.hb, "Hémoglobine")] }) });
    expect(end).toMatchObject({ stage: "done", signed: true });
    expect(await orders(v)).toHaveLength(1);
  });

  it("a test asked after the first request was settled is a new request, to be paid; a test taken off is cancelled", async () => {
    const c = await clinic("Finish-Second");
    const v = await c.seen(await c.patient("Bella"));
    const n = await c.note(v);
    await c.finish(v, "tests_today", { note: n, content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    await c.pay({ order: (await orders(v))[0]!.id }, 3000);
    await c.start(v);
    const again = await c.note(v);
    await c.finish(v, "tests_today", { note: again, content: content({ requests: [c.ask(c.hb, "Hémoglobine"), c.ask(c.crp, "CRP")] }) });
    expect(await orders(v)).toMatchObject([{ board_stage: "requested", gate_outcome: "paid", tests: ["Hémoglobine"] },
      { board_stage: "requested", gate_outcome: null, tests: ["CRP"] }]);
    await c.start(v);
    await c.finish(v, "finished", { note: await c.note(v), content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    expect(await orders(v)).toMatchObject([{ board_stage: "requested" }, { board_stage: "cancelled", tests: [] }]);
  });

  it("the doctor may take the patient before the results, and see someone else meanwhile; no test, no Tests today", async () => {
    const c = await clinic("Finish-Free");
    const v = await c.seen(await c.patient("Chantal"));
    const n = await c.note(v);
    await expect(c.finish(v, "tests_today", { note: n, content: content() })).rejects.toThrow("TESTS_REQUIRED");
    expect((await visitRow(v)).stage).toBe("with_doctor");
    await c.finish(v, "tests_today", { note: n, content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    const w = await c.seen(await c.patient("Denise"));
    expect((await visitRow(w)).stage).toBe("with_doctor");
    await c.finish(w, "finished");
    await c.start(v);
    expect((await visitRow(v)).stage).toBe("with_doctor");
  });
});

describe("Sent for tests and never came back", () => {
  it("the nightly job leaves the visit; a person closes it, seen and not \"left without being seen\"", async () => {
    const c = await clinic("Finish-Gone");
    const v = await c.seen(await c.patient("Josette"));
    await c.finish(v, "tests_today", { note: await c.note(v), content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    await asSuperuser("update visits set ticket_date = ticket_date - 1, checked_in_at = checked_in_at - interval '1 day' where id = $1", [v]);
    await asSuperuser("select public.close_stale_visits()");
    expect((await visitRow(v)).status).toBe("checked_in");
    const b = await call<{ earlier: { visit_id: string }[] }>(c.reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
    expect(JSON.stringify(b.earlier)).toContain(v);
    await call(c.doctor.user, "select public.close_earlier_visit($1, $2, $3, $4) as r", [c.org, v, (await visitRow(v)).row_version, key()]);
    const [end] = await rows("select status, outcome, at_lab_since from visits where id = $1", [v]);
    expect(end).toMatchObject({ status: "clinically_closed", outcome: "left_open", at_lab_since: null });
    expect(await orders(v)).toMatchObject([{ tests: ["Hémoglobine"] }]);
  });

  it("a test the lab cancelled with a reason is not ordered again when the note is signed", async () => {
    const c = await clinic("Finish-Cancelled");
    const v = await c.seen(await c.patient("Karine"));
    const n = await c.note(v);
    await c.finish(v, "tests_today", { note: n, content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    const [item] = await rows<{ id: string; row_version: number }>(
      "select it.id, it.row_version from lab_order_items it join lab_orders o on o.id = it.order_id where o.visit_id = $1", [v]);
    await call(c.lab.user, "select public.cancel_lab_item($1, $2, $3, 'Réactif épuisé', $4) as r", [c.org, item!.id, item!.row_version, key()]);
    await c.start(v);
    await c.finish(v, "finished", { note: await c.note(v), sign: true,
      content: content({ diagnoses: [DX], requests: [c.ask(c.hb, "Hémoglobine")] }) });
    expect(await orders(v)).toMatchObject([{ board_stage: "cancelled", tests: [] }]);
  });
});

describe("Finished and Come back another day", () => {
  it("signs and finishes together or not at all; finishing without signing keeps the draft", async () => {
    const c = await clinic("Finish-Sign");
    const v = await c.seen(await c.patient("Estelle"));
    const n = await c.note(v);
    // No diagnosis: nothing is signed and the patient stays with the doctor.
    await expect(c.finish(v, "finished", { note: n, content: content(), sign: true })).rejects.toThrow("DIAGNOSIS_REQUIRED");
    expect((await visitRow(v)).stage).toBe("with_doctor");
    const r = await c.finish(v, "finished", { note: n, content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    expect(r).toMatchObject({ stage: "done", signed: false });
    const [kept] = await rows<{ status: string }>("select status from clinical_notes where id = $1", [n.id]);
    expect(kept!.status).toBe("draft");
    expect(await orders(v)).toHaveLength(1);
  });

  it("books a follow-up with Come back; the next visit shows this one, never a draft", async () => {
    const c = await clinic("Finish-Back");
    const p = await c.patient("Florence");
    const v = await c.seen(p);
    const signed = content({ diagnoses: [DX], prescriptions: [{ medicine: "Fer", strength: null, form: null, dose: "1", route: null,
      frequency: "1 fois par jour", duration_days: 30, quantity: null, instructions: null }] });
    await expect(c.finish(v, "come_back", {})).rejects.toThrow("INVALID_REQUEST");
    const r = await c.finish(v, "come_back", { note: await c.note(v), content: signed, sign: true, followUp: { on: null } });
    expect(r).toMatchObject({ stage: "done", signed: true, follow_up: { when: "to_schedule" } });
    await asSuperuser("update visits set checked_in_at = checked_in_at - interval '1 hour' where id = $1", [v]);
    const v2 = await c.seen(p);
    const page = await call<{ last_visit: { visit_id: string; diagnoses: string[]; medicines: string[] }; finish: { stage: string } }>(
      c.doctor.user, "select public.open_visit_notes($1, $2) as r", [c.org, v2]);
    expect(page.last_visit).toMatchObject({ visit_id: v, diagnoses: ["Fatigue"], medicines: ["Fer"] });
    expect(page.finish).toMatchObject({ stage: "with_doctor", service_label: "C-002" });
    await c.finish(v2, "finished", { note: await c.note(v2), content: content({ complaint: "Texte privé" }) });
    await asSuperuser("update visits set checked_in_at = checked_in_at - interval '30 minutes' where id = $1", [v2]);
    const v3 = await c.seen(p);
    const next = await call<{ last_visit: unknown }>(c.doctor2.user, "select public.open_visit_notes($1, $2) as r", [c.org, v3]);
    expect(next.last_visit).toMatchObject({ visit_id: v2, complaint: null, diagnoses: [], medicines: null });
  });

  it("only a doctor of the clinic, only With doctor, once per key; another author's note is refused", async () => {
    const c = await clinic("Finish-Rules");
    const other = await clinic("Finish-Other");
    const v = await c.seen(await c.patient("Grace"));
    const n = await c.note(v);
    for (const u of [c.nurse.user, c.reception.user, c.lab.user, other.doctor.user]) {
      await expect(c.finish(v, "finished", { user: u })).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(c.finish(v, "finished", { user: other.doctor.user, org: other.org })).rejects.toThrow("NOT_FOUND");
    await expect(c.finish(v, "finished", { version: 1 })).rejects.toThrow("CONFLICT");
    await expect(c.finish(v, "elsewhere")).rejects.toThrow("INVALID_REQUEST");
    await expect(c.finish(v, "finished", { user: c.doctor2.user, note: n, content: content(), sign: false }))
      .rejects.toThrow("PERMISSION_DENIED");
    const w = await c.seen(await c.patient("Helene"), c.doctor2);
    await expect(c.finish(w, "finished", { user: c.doctor2.user, note: n, content: content() })).rejects.toThrow("NOT_FOUND");
    const idem = key();
    const version = (await visitRow(v)).row_version;
    const first = await c.finish(v, "finished", { idem, version });
    expect(await c.finish(v, "finished", { idem, version })).toEqual(first);
    await expect(c.finish(v, "finished")).rejects.toThrow("INVALID_TRANSITION");
  });
});

describe("Backlog", () => {
  it("an older lab request carries the visit's short number", async () => {
    const c = await clinic("Finish-Backlog");
    const v = await c.seen(await c.patient("Irene"));
    await c.finish(v, "finished", { note: await c.note(v), content: content({ requests: [c.ask(c.hb, "Hémoglobine")] }) });
    await asSuperuser("update lab_orders set created_at = created_at - interval '2 days' where visit_id = $1", [v]);
    const b = await call<{ items: { service_label: string; order_number: string }[] }>(c.lab.user,
      "select public.list_backlog($1, $2, 'lab') as r", [c.org, c.facility]);
    expect(b.items).toMatchObject([{ service_label: "C-001" }]);
  });
});
