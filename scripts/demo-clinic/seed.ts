/*
 * A demo clinic for showing QlinicPal: one account per role, a catalogue, stock, synthetic patients and a clinic day in
 * progress (some patients done, some waiting at each step, an open cash register, appointments, an approval to give).
 * Everything goes through the app's own server commands, each called by the person whose role does it, so the data
 * is exactly what the app would make: permissions, audit and idempotency included. Synthetic people only: names,
 * phones (+237 6 99 00 0x xx) and e-mail addresses on demo.qlinicpal.com, which has no mailbox.
 *
 * Runs against a test database (tests/db/demo-clinic.test.ts) or a Supabase project (run.ts, from the GitHub workflow).
 */

/** A value for a jsonb argument (kept apart from text arrays, which the database receives as arrays). */
export class Json {
  readonly value: unknown;
  constructor(value: unknown) { this.value = value; }
}
export const json = (value: unknown) => new Json(value);

export type Row = Record<string, unknown> & { id: string; row_version: number };
export interface Driver {
  /** Creates a sign-in account (e-mail already confirmed); returns its user id. */
  createUser(email: string, fullName: string): Promise<string>;
  /** Calls public.<fn> with named arguments as that user, exactly as the app does. */
  call<T = Row>(userId: string, fn: string, args: Record<string, unknown>): Promise<T>;
  /** Same, for a command that returns rows (a table). */
  rows<T = Record<string, unknown>>(userId: string, fn: string, args: Record<string, unknown>): Promise<T[]>;
}

export const DEMO_DOMAIN = "demo.qlinicpal.com";
export const STAFF = [
  { key: "owner", roles: ["owner"], name: "Dr Joëlle Owona", title: "Directrice" },
  { key: "admin", roles: ["clinic_admin"], name: "Marc Essomba", title: "Administrateur" },
  { key: "reception", roles: ["receptionist"], name: "Aline Ngo Bassa", title: "Accueil" },
  { key: "cashier", roles: ["cashier"], name: "Carine Fotso", title: "Caissière" },
  { key: "nurse", roles: ["nurse"], name: "Nadia Mbarga", title: "Infirmière" },
  { key: "doctor", roles: ["doctor"], name: "Dr Daniel Tchoua", title: "Médecin généraliste" },
  { key: "lab", roles: ["lab_technician"], name: "Luc Abena", title: "Technicien de laboratoire" },
  { key: "store", roles: ["inventory_officer"], name: "Ivan Kamga", title: "Magasinier" },
  { key: "pharmacist", roles: ["pharmacist"], name: "Prisca Eyenga", title: "Pharmacienne" },
] as const;
export type StaffKey = (typeof STAFF)[number]["key"];
export const emailOf = (key: StaffKey, tag = "") => `${key}${tag ? `.${tag}` : ""}@${DEMO_DOMAIN}`;

const PATIENTS = [
  ["Ngono", "Synthia", "female", "1990-05-14", "fr"],
  ["Mballa", "Paul Herve", "male", "1984-02-03", "fr"],
  ["Eyenga", "Marie Claire", "female", "1978-11-21", "fr"],
  ["Tamba", "Brice", "male", "2016-07-09", "fr"],
  ["Nkemelu", "Grace", "female", "1995-03-30", "en"],
  ["Fomum", "Emmanuel", "male", "1969-09-12", "en"],
  ["Atangana", "Josiane", "female", "2001-01-25", "fr"],
  ["Bello", "Ibrahim", "male", "1988-06-17", "fr"],
  ["Mvondo", "Cécile", "female", "1956-12-02", "fr"],
  ["Achu", "Kevin", "male", "2010-04-05", "en"],
] as const;

let counter = 0;
const key = () => `demo-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
/** The clinic's day in Douala (UTC+1, no daylight saving), `offset` days from today. Never the UTC date: after 23:00 UTC
 * Douala is already on the next day, and "today's" appointments would be in the past. */
const day = (offset: number) => new Date(Date.now() + 60 * 60000 + offset * 86400000).toISOString().slice(0, 10);

/** A time in Douala (UTC+1, no daylight saving) on day `offset`, as UTC ISO; hh:mm local. */
function doualaAt(offset: number, hh: number, mm: number): string {
  const date = day(offset);
  return new Date(`${date}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+01:00`).toISOString();
}
/** The next 20-minute slot at least `ahead` minutes from now in Douala today, or null if outside the demo hours. */
function slotToday(ahead: number): string | null {
  const now = new Date(Date.now() + 60 * 60000);
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes() + ahead;
  const slot = Math.ceil(minutes / 20) * 20;
  // Inside the doctors' demo hours (07:00-23:40): just after midnight there is no slot left "later today".
  return slot < 7 * 60 || slot > 23 * 60 + 20 ? null : doualaAt(0, Math.floor(slot / 60), slot % 60);
}

export interface DemoClinic {
  organizationId: string; facilityId: string; clinicName: string;
  users: Record<StaffKey, { userId: string; email: string; name: string }>;
  counts: { patients: number; visitsToday: number; appointments: number };
}

/**
 * Creates the demo clinic. `tag` keeps e-mail addresses unique when several demo clinics exist (empty: owner@demo…).
 * `password` is used for every account; it never appears in the result or the logs.
 */
export async function seedDemoClinic(db: Driver, opts: { tag?: string; clinicName?: string; log?: (line: string) => void } = {}): Promise<DemoClinic> {
  const log = opts.log ?? (() => undefined);
  const tag = opts.tag ?? "";
  const clinicName = opts.clinicName ?? "Clinique Démo QlinicPal";

  // ── Accounts ──
  const users = {} as DemoClinic["users"];
  for (const s of STAFF) {
    const email = emailOf(s.key, tag);
    users[s.key] = { userId: await db.createUser(email, s.name), email, name: s.name };
  }
  const as = (k: StaffKey) => users[k].userId;
  log("accounts created");

  // ── The clinic, its site and its team ──
  const slug = `demo${tag ? `-${tag}` : ""}-${Math.random().toString(36).slice(2, 7)}`;
  const created = await db.call<{ organization_id: string; facility_id: string }>(as("owner"), "create_organization", {
    p_name: clinicName, p_slug: slug, p_facility_name: "Douala – Akwa", p_facility_code: "DEMO", p_idempotency_key: key() });
  const org = created.organization_id;
  const facility = created.facility_id;
  await db.call(as("owner"), "update_facility", { p_organization_id: org, p_facility_id: facility, p_row_version: 1,
    p_name: "Douala – Akwa", p_code: "DEMO", p_timezone: "Africa/Douala", p_address: "Rue Joss, Akwa, Douala",
    p_phone: "+237233000111", p_email: null, p_idempotency_key: key() });
  // The demo day is laid out on 20-minute slots (reception flow A: one length for the clinic).
  await db.call(as("owner"), "set_appointment_slot_minutes", { p_organization_id: org, p_minutes: 20, p_idempotency_key: key() });
  const members = {} as Record<StaffKey, string>;
  for (const s of STAFF) {
    if (s.key === "owner") continue;
    const m = await db.call<{ membership_id: string }>(as("owner"), "add_staff_member", { p_organization_id: org,
      p_user_id: as(s.key), p_role_keys: [...s.roles], p_idempotency_key: key(), p_job_title: s.title, p_professional_reg_no: null });
    members[s.key] = m.membership_id;
  }
  log("clinic and team created");

  // ── Catalogue: services and laboratory tests ──
  const service = async (name: string, code: string, category: string, amount: number) =>
    db.call(as("owner"), "create_service", { p_organization_id: org, p_name: name, p_code: code, p_category: category,
      p_amount_minor: amount, p_idempotency_key: key() });
  const consult = await service("Consultation générale", "CONS", "consultation", 5000);
  await service("Consultation spécialisée", "CSPE", "consultation", 10000);
  await service("Pansement simple", "PANS", "nursing", 1500);
  await service("Injection", "INJ", "nursing", 1000);
  const geService = await service("Goutte épaisse", "GE", "laboratory", 2000);
  const glyService = await service("Glycémie à jeun", "GLY", "laboratory", 1500);
  await service("Numération formule sanguine", "NFS", "laboratory", 4000);
  const labTest = (definition: unknown) => db.call(as("lab"), "create_lab_test", { p_organization_id: org,
    p_definition: json(definition), p_idempotency_key: key() });
  const ge = await labTest({ name: "Goutte épaisse", code: "GE", section: "parasitology", sample_type: "blood", service_id: geService.id,
    parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] },
      { key: "density", name: "Densité parasitaire", kind: "number", unit: "/µL", decimals: 0 }] });
  const gly = await labTest({ name: "Glycémie à jeun", code: "GLY", section: "biochemistry", sample_type: "blood", service_id: glyService.id,
    parameters: [{ key: "glucose", name: "Glucose", kind: "number", unit: "g/L", decimals: 2,
      ranges: [{ sex: "any", low: 0.7, high: 1.1, critical_low: 0.4, critical_high: 3 }] }] });
  // The doctor sees patients every day, all day, in 20-minute slots.
  await db.call(as("reception"), "set_clinician_schedule", { p_organization_id: org, p_facility_id: facility,
    p_membership_id: members.doctor, p_row_version: null, p_slot_minutes: 20,
    p_blocks: json([1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "07:00", end: "23:40" }))), p_idempotency_key: key() });
  log("services, lab tests and the doctor's schedule created");

  // ── Stock: a pharmacy with a few medicines ──
  const pharmacy = await db.call(as("store"), "save_stock_location", { p_organization_id: org, p_facility_id: facility,
    p_location_id: null, p_row_version: null, p_name: "Pharmacie", p_kind: "pharmacy", p_department_id: null, p_archived: false,
    p_idempotency_key: key() });
  // [name, code, unit, minimum, quantity, unit cost, selling price] (backlog task 12: every medicine has a selling price).
  const medicines: [string, string, string, number, number, number, number][] = [
    ["Artéméther-luméfantrine 20/120", "ALU", "boîte", 10, 100, 1500, 2000],
    ["Paracétamol 500 mg", "PARA", "plaquette", 20, 200, 250, 350],
    ["Amoxicilline 500 mg", "AMOX", "boîte", 10, 60, 1800, 2500],
    ["Sérum salé 0,9 % 500 mL", "SSI", "flacon", 15, 8, 900, 1200],
  ];
  // Medicines track their batch number and expiry date, as real medicines do (backlog task 6).
  const expiry = new Date();
  expiry.setUTCMonth(expiry.getUTCMonth() + 18);
  for (const [name, code, unit, min, qty, cost, price] of medicines) {
    // Added as the pharmacist does it (task 11): in the "Médicaments" category, with its selling price.
    const item = await db.call(as("pharmacist"), "add_medicine", { p_organization_id: org, p_name: name, p_code: code, p_unit: unit,
      p_min_level: min, p_price_minor: price, p_location_id: null, p_quantity: null, p_batch_number: null, p_expiry_date: null,
      p_idempotency_key: key() });
    await db.call(as("store"), "receive_stock", { p_organization_id: org, p_location_id: pharmacy.id, p_item_id: item.id,
      p_quantity: qty, p_batch_number: `${code}-DEMO1`, p_expiry_date: expiry.toISOString().slice(0, 10), p_unit_cost_minor: cost,
      p_supplier_id: null,
      p_reference: "BL-DEMO-001", p_note: null, p_idempotency_key: key() });
  }
  log("stock received (one item below its minimum)");

  // ── Laboratory stock (backlog task 14): a Laboratory location, lab items added and received by the lab technician,
  //    and what each test uses, so saving a result takes them out of stock. ──
  const laboratory = await db.call(as("store"), "save_stock_location", { p_organization_id: org, p_facility_id: facility,
    p_location_id: null, p_row_version: null, p_name: "Laboratoire", p_kind: "laboratory", p_department_id: null,
    p_archived: false, p_idempotency_key: key() });
  const labSetup = await db.call<{ categories: { id: string; kind: string }[] }>(as("lab"), "list_stock_setup",
    { p_organization_id: org });
  const categoryOf = (kind: string) => labSetup.categories.find((c) => c.kind === kind)!.id;
  // [name, kind, unit, minimum, quantity, unit cost]
  const labItems: [string, string, string, number, number, number][] = [
    ["Bandelettes glycémie", "lab", "bandelette", 20, 100, 150],
    ["Lames porte-objet", "lab", "lame", 50, 200, 25],
    ["Colorant Giemsa", "lab", "mL", 50, 500, 10],
    ["Lancettes stériles", "consumable", "lancette", 50, 300, 20],
  ];
  const labItem: Record<string, string> = {};
  for (const [name, kind, unit, min, qty, cost] of labItems) {
    const item = await db.call(as("lab"), "save_inventory_item", { p_organization_id: org, p_item_id: null, p_row_version: null,
      p_category_id: categoryOf(kind), p_name: name, p_code: null, p_unit: unit, p_tracks_batches: true, p_min_level: min,
      p_archived: false, p_idempotency_key: key() });
    labItem[name] = item.id;
    await db.call(as("lab"), "receive_stock", { p_organization_id: org, p_location_id: laboratory.id, p_item_id: item.id,
      p_quantity: qty, p_batch_number: `LAB-${String(Object.keys(labItem).length)}-DEMO1`,
      p_expiry_date: expiry.toISOString().slice(0, 10), p_unit_cost_minor: cost, p_supplier_id: null,
      p_reference: "BL-DEMO-002", p_note: null, p_idempotency_key: key() });
  }
  const reagents = (testId: string, list: [string, number][]) => db.call(as("lab"), "set_lab_test_reagents", {
    p_organization_id: org, p_test_id: testId, p_reagents: json(list.map(([name, quantity]) => ({ item_id: labItem[name], quantity }))),
    p_idempotency_key: key() });
  await reagents(ge.id, [["Lames porte-objet", 1], ["Colorant Giemsa", 2], ["Lancettes stériles", 1]]);
  await reagents(gly.id, [["Bandelettes glycémie", 1], ["Lancettes stériles", 1]]);
  log("laboratory stock received; reagents set for GE and GLY");

  // ── Patients (synthetic); half agree to WhatsApp reminders ──
  const patients: string[] = [];
  for (const [i, [family, given, sex, dob, lang]] of PATIENTS.entries()) {
    const phone = `+2376990000${String(10 + i)}`;
    const p = await db.call<{ patient_id: string }>(as("reception"), "register_patient", { p_organization_id: org,
      p_facility_id: facility, p_family_name: family, p_given_names: given, p_sex: sex, p_date_of_birth: dob,
      p_estimated_age_years: null, p_phone_primary: phone, p_phone_secondary: null, p_address_text: null, p_city: "Douala",
      p_preferred_language: lang, p_occupation: null, p_identifiers: json([]), p_idempotency_key: key() });
    patients.push(p.patient_id);
    if (i % 2 === 0) {
      await db.call(as("reception"), "set_patient_messaging", { p_organization_id: org, p_patient_id: p.patient_id,
        p_row_version: 1, p_consent: "yes", p_channel: "whatsapp", p_whatsapp_phone: phone, p_language: lang, p_idempotency_key: key() });
    }
  }
  log(`${patients.length} patients registered`);

  // ── Today's clinic day ──
  const session = await db.call(as("cashier"), "open_cash_session", { p_organization_id: org, p_facility_id: facility,
    p_opening_float_minor: 20000, p_note: null, p_idempotency_key: key() });
  void session;
  const checkIn = (patient: string, waitingFor: "triage" | "doctor") => db.call(as("reception"), "check_in_patient", {
    p_organization_id: org, p_facility_id: facility, p_patient_id: patient, p_visit_type: "consultation", p_priority: "normal",
    p_waiting_for: waitingFor, p_department_id: null, p_assigned_membership_id: members.doctor, p_idempotency_key: key() });
  const move = async (who: StaffKey, visit: Row, action: string) =>
    db.call(as(who), "move_visit", { p_organization_id: org, p_visit_id: visit.id, p_row_version: visit.row_version,
      p_action: action, p_cancel_reason: null, p_idempotency_key: key() });
  const vitals = (visit: Row, m: Record<string, number>) => db.call(as("nurse"), "record_vital_signs", {
    p_organization_id: org, p_visit_id: visit.id, p_measures: json(m), p_note: null, p_idempotency_key: key() });
  const billConsultation = async (visit: Row, pay: boolean) => {
    let inv = await db.call(as("cashier"), "start_invoice", { p_organization_id: org, p_visit_id: visit.id, p_idempotency_key: key() });
    inv = await db.call(as("cashier"), "add_invoice_item", { p_organization_id: org, p_invoice_id: inv.id,
      p_row_version: inv.row_version, p_service_id: consult.id, p_quantity: 1, p_idempotency_key: key() });
    inv = await db.call(as("cashier"), "issue_invoice", { p_organization_id: org, p_invoice_id: inv.id,
      p_row_version: inv.row_version, p_idempotency_key: key() });
    if (pay) {
      await db.call(as("cashier"), "record_payment", { p_organization_id: org, p_invoice_id: inv.id, p_row_version: inv.row_version,
        p_parts: json([{ method: "cash", amount_minor: 5000 }]), p_idempotency_key: key() });
    }
    return inv;
  };
  const visitNow = async (visitId: string) => {
    const queue = await db.rows<{ visit_id: string; row_version: number }>(as("reception"), "list_queue",
      { p_organization_id: org, p_facility_id: facility });
    const v = queue.find((x) => x.visit_id === visitId);
    if (!v) throw new Error("visit not in the queue");
    return { id: v.visit_id, row_version: v.row_version } as Row;
  };

  // 1. Synthia: the whole journey is done — vitals, paid, consultation signed (malaria), lab validated, follow-up booked.
  let v1 = await checkIn(patients[0]!, "triage");
  v1 = await move("nurse", v1, "call");
  await vitals(v1, { temperature: 39.2, pulse: 104, systolic: 118, diastolic: 76, weight: 62, height: 165 });
  v1 = await move("nurse", await visitNow(v1.id), "send_to_doctor");
  await billConsultation(v1, true);
  v1 = await move("doctor", await visitNow(v1.id), "call");
  const note1 = await db.call(as("doctor"), "start_note", { p_organization_id: org, p_visit_id: v1.id, p_kind: "consultation",
    p_idempotency_key: key() });
  await db.call(as("doctor"), "sign_note", { p_organization_id: org, p_note_id: note1.id, p_row_version: note1.row_version,
    p_content: json({ complaint: "Fièvre depuis trois jours, frissons", examination: "Fébrile, pas de signe de gravité",
      assessment: "Suspicion de paludisme simple",
      diagnoses: [{ code: "B54", label: "Paludisme", certainty: "provisional" }],
      prescriptions: [{ medicine: "Artéméther-luméfantrine", strength: "20/120 mg", form: "tablet", dose: "4 comprimés",
        route: "oral", frequency: "2 fois par jour", duration_days: 3, quantity: "24" }],
      requests: [{ category: "lab", test: "Goutte épaisse", urgent: true, note: null, test_id: ge.id }] }), p_idempotency_key: key() });
  const [order1] = await db.call<Row[]>(as("lab"), "list_visit_lab_orders", { p_organization_id: org, p_visit_id: v1.id });
  let lab1 = await db.call<Row & { items: Row[] }>(as("lab"), "get_lab_order", { p_organization_id: org, p_order_id: order1!.id });
  // The cashier takes MTN Mobile Money, then the lab checks the request in (ADR 0018) and takes the sample.
  await db.call(as("cashier"), "record_payment_decision", { p_organization_id: org, p_visit_id: null, p_lab_order_id: lab1.id,
    p_outcome: "paid", p_amount_minor: 2000, p_method: "mobile_money", p_provider: "mtn", p_reference: "MP2612120001",
    p_reason: null, p_approver: null, p_payer_kind: null, p_payer_name: null, p_due_on: null, p_idempotency_key: key() });
  lab1 = await db.call(as("lab"), "get_lab_order", { p_organization_id: org, p_order_id: lab1.id });
  await db.call(as("lab"), "check_in_lab_order", { p_organization_id: org, p_order_id: lab1.id, p_row_version: lab1.row_version,
    p_payment: null, p_reason_code: null, p_note: null, p_idempotency_key: key() });
  lab1 = await db.call(as("lab"), "collect_lab_samples", { p_organization_id: org, p_order_id: lab1.id,
    p_item_ids: lab1.items.map((i) => i.id), p_idempotency_key: key() });
  lab1 = await db.call(as("lab"), "enter_lab_result", { p_organization_id: org, p_item_id: lab1.items[0]!.id,
    p_row_version: lab1.items[0]!.row_version, p_values: json({ result: "Positif", density: 12000 }), p_comment: null,
    p_reason: null, p_idempotency_key: key() });
  // A positive smear is not normal: the doctor confirms it (UAT-46).
  await db.call(as("doctor"), "validate_lab_result", { p_organization_id: org, p_item_id: lab1.items[0]!.id,
    p_row_version: lab1.items[0]!.row_version, p_idempotency_key: key() });
  await db.call(as("doctor"), "close_visit", { p_organization_id: org, p_visit_id: v1.id, p_row_version: (await visitNow(v1.id)).row_version,
    p_outcome: "home", p_follow_up_on: day(14), p_follow_up_membership_id: members.doctor, p_follow_up_note: "Contrôle goutte épaisse",
    p_idempotency_key: key() });

  // 2. Paul: seen by the doctor, a fasting glucose requested; the request waits in the lab's Requested list, unpaid.
  let v2 = await checkIn(patients[1]!, "triage");
  v2 = await move("nurse", v2, "call");
  await vitals(v2, { temperature: 37.1, pulse: 82, systolic: 142, diastolic: 91, weight: 88, height: 175 });
  v2 = await move("nurse", await visitNow(v2.id), "send_to_doctor");
  await billConsultation(v2, true);
  v2 = await move("doctor", await visitNow(v2.id), "call");
  const note2 = await db.call(as("doctor"), "start_note", { p_organization_id: org, p_visit_id: v2.id, p_kind: "consultation",
    p_idempotency_key: key() });
  await db.call(as("doctor"), "sign_note", { p_organization_id: org, p_note_id: note2.id, p_row_version: note2.row_version,
    p_content: json({ complaint: "Soif et fatigue depuis un mois", examination: "Tension un peu élevée",
      diagnoses: [{ code: "R53", label: "Malaise et fatigue", certainty: "provisional" }], prescriptions: [],
      requests: [{ category: "lab", test: "Glycémie à jeun", urgent: false, note: null, test_id: gly.id }] }),
    p_idempotency_key: key() });

  // 3. Marie Claire: triage done, paid, waiting for the doctor.
  let v3 = await checkIn(patients[2]!, "triage");
  v3 = await move("nurse", v3, "call");
  await vitals(v3, { temperature: 36.8, pulse: 76, systolic: 125, diastolic: 80, weight: 70, height: 160 });
  v3 = await move("nurse", await visitNow(v3.id), "send_to_doctor");
  await billConsultation(v3, true);

  // 4. Brice (a child): waiting for the doctor, the consultation billed but not paid yet (to take payment in the demo).
  let v4 = await checkIn(patients[3]!, "triage");
  v4 = await move("nurse", v4, "call");
  await vitals(v4, { temperature: 38.4, pulse: 110, weight: 24, height: 125 });
  v4 = await move("nurse", await visitNow(v4.id), "send_to_doctor");
  await billConsultation(v4, false);

  // 5–6. Grace and Emmanuel: just arrived, waiting for the nurse.
  await checkIn(patients[4]!, "triage");
  await checkIn(patients[5]!, "triage");

  // ── Appointments: later today (when there is time left) and tomorrow; a WhatsApp reminder is planned for each ──
  let appointments = 0;
  const book = async (patient: string, at: string | null) => {
    if (!at) return;
    await db.call(as("reception"), "book_appointment", { p_organization_id: org, p_facility_id: facility, p_patient_id: patient,
      p_membership_id: members.doctor, p_starts_at: at, p_appointment_type: "consultation", p_note: null, p_idempotency_key: key() });
    appointments += 1;
  };
  await book(patients[6]!, slotToday(90));
  await book(patients[8]!, slotToday(150));
  await book(patients[7]!, doualaAt(1, 9, 0));
  await book(patients[9]!, doualaAt(1, 10, 20));
  await book(patients[4]!, doualaAt(2, 11, 0));

  // ── An expense waiting for the owner's approval ──
  const [category] = await db.call<Row[]>(as("owner"), "list_expense_categories", { p_organization_id: org });
  if (category) {
    await db.call(as("cashier"), "create_expense", { p_organization_id: org, p_facility_id: facility, p_category_id: category.id,
      p_description: "Carburant du groupe électrogène", p_amount_minor: 15000, p_spent_on: day(0), p_payee: "Station Total Akwa",
      p_idempotency_key: key() });
  }
  // From now on, checking a patient in opens their bill with the consultation (backlog task 8). Set last, so the visits
  // above keep the bills built for them.
  for (const type of ["consultation", "follow_up"]) {
    await db.call(as("owner"), "set_visit_type_service", { p_organization_id: org, p_visit_type: type, p_service_id: consult.id,
      p_idempotency_key: key() });
  }
  log("clinic day in progress");

  return { organizationId: org, facilityId: facility, clinicName, users,
    counts: { patients: patients.length, visitsToday: 6, appointments } };
}
