import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Reception queue (docs/feature-specs/reception-queue.md, queue-arrival-controls.md): one board of four columns. A Booked
// card has Pay, Vital signs and Next; the doctor starts and ends the visit; lab and pharmacy clear their own tags.
// Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const CASHIER = [...RECEPTION, "invoice.read", "payment.record"];
const ADMIN = [...RECEPTION, "invoice.read", "invoice.bill_later"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];
const LAB = ["patient.read", "lab.worklist.read"];
const PHARMACY = ["patient.read", "pharmacy.dispense"];

const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const FCFA = (n: string) => new RegExp(n.replaceAll(" ", "\\s") + "\\sFCFA");

/** ACHU Kevin is booked today with Dr Daniel (5 000 to pay first); MBALLA and BELLO are not in yet. */
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.payment_timing = "before_doctor";
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.checkInServices = { consultation: "svc-1" };
  state.patients = [["ACHU", "Kevin"], ["MBALLA", "Fictive"], ["BELLO", "Fictif"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  state.appointments = [{ id: "a-1", patient_id: "p-1", membership_id: "m-doctor", starts_at: inMinutes(30), ends_at: inMinutes(50),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 }];
}

/** A visit already on the board. */
function visit(state: MockState, n: number, over: Partial<MockState["visits"][number]>) {
  state.visits.push({ id: `v-${n}`, patient_id: `p-${n}`, ticket_number: n, visit_type: "consultation", priority: "normal",
    status: "checked_in", waiting_for: "doctor", checked_in_at: ago(20), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: siteDay(Date.now()), ...over });
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const col = (page: Page, c: string) => page.getByTestId(`board-col-${c}`);
const card = (page: Page, name: string) => page.getByTestId("queue-card").filter({ hasText: name });

test("a booked patient: the cashier chooses Pay now, then Next moves the card to Waiting for doctor with #1", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/visits");
  const booked = col(page, "booked").getByTestId("booked-card");
  await expect(booked).toHaveCount(1);
  await expect(booked).toContainText("ACHU Kevin");
  await expect(booked.getByTestId("doctor-chip")).toHaveText("Dr Daniel");
  await expect(booked).not.toContainText("Déjà dans la file");

  await booked.getByTestId("booked-pay").click();
  const dialog = page.getByTestId("pay-dialog");
  await expect(dialog.getByTestId("pay-amount")).toHaveText(FCFA("5 000"));
  // The cashier has no right to invoice: greyed.
  await expect(dialog.getByTestId("pay-choice-invoiced")).toBeDisabled();
  await dialog.getByTestId("pay-choice-paid").click();
  await expect(dialog.getByTestId("register-closed")).toBeVisible();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await dialog.getByRole("button", { name: "Choisir" }).click();
  await expect(dialog).toHaveCount(0);
  // Held on the card until Next: nothing sent yet.
  await expect(booked.getByTestId("booked-pay")).toHaveAttribute("data-choice", "paid");
  expect(state.rpcCalls.some((c) => c.name === "arrive_visit")).toBe(false);

  await booked.getByTestId("booked-next").click();
  await expect(page.getByRole("status")).toContainText("ACHU Kevin attend le médecin.");
  await expect(col(page, "booked").getByTestId("booked-card")).toHaveCount(0);
  await expect(col(page, "waiting")).toContainText("ACHU Kevin");
  await expect(card(page, "ACHU").getByTestId("queue-line")).toHaveText("#1");
  await expect(card(page, "ACHU").getByTestId("tag-unpaid")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: "a-1", p_appointment_row_version: 1, p_walk_in_id: null, p_settle: "pay", p_method: "cash", p_urgent: false });
  expect(state.appointments[0]!.status).toBe("checked_in");
});

test("reception presses Next with no payment: the popup asks; Unpaid goes to the doctor in red and stays until settled", async ({ page }) => {
  const state = freshState();
  seed(state, [...RECEPTION, "invoice.bill_later"]);
  await signIn(page, state);
  await page.goto("/visits");
  await col(page, "booked").getByTestId("booked-next").click();
  const dialog = page.getByTestId("pay-dialog");
  await expect(dialog).toContainText("Avant que ACHU Kevin aille chez le médecin");
  // Pay now is the cashier's; reception sees who to ask. No vital signs without the right.
  await expect(dialog.getByTestId("pay-choice-paid")).toBeDisabled();
  await expect(dialog.getByText("Demandez au caissier d'encaisser le paiement.")).toBeVisible();
  await expect(dialog.getByTestId("pay-vitals")).toHaveCount(0);
  await dialog.getByTestId("pay-choice-unpaid").click();
  await expect(dialog).toHaveCount(0);
  const achu = card(page, "ACHU");
  await expect(col(page, "waiting")).toContainText("ACHU Kevin");
  await expect(achu.getByTestId("tag-unpaid")).toHaveText("Non payé");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "none" });
  // The bill is a debt in Finance at once.
  expect(state.invoices.find((i) => i.visit_id === "v-1")!.status).toBe("issued");

  // Seen and ended: still on the board, in After visit, until the payment is set.
  const v = state.visits.find((x) => x.id === "v-1")!;
  Object.assign(v, { status: "clinically_closed", outcome: "home", closed_at: ago(1), left_queue_at: ago(1) });
  await page.reload();
  await expect(col(page, "after")).toContainText("ACHU Kevin");
  await card(page, "ACHU").getByTestId("visit-pay").click();
  const settle = page.getByTestId("pay-dialog");
  await expect(settle.getByTestId("pay-choice-unpaid")).toHaveCount(0);
  await settle.getByTestId("pay-choice-free").click();
  await expect(settle).toHaveCount(0);
  await expect(page.getByTestId("queue-card")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "settle_visit")!.body).toMatchObject({ p_visit_id: "v-1", p_settle: "free" });
  expect(state.invoices.find((i) => i.visit_id === "v-1")!.status).toBe("void");
});

test("a walk-in from Today's Check a patient in goes on Booked; Invoice to the insurer, then Next", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  await page.getByRole("link", { name: "Enregistrer une arrivée" }).first().click();
  await expect(page).toHaveURL(/\/visits$/);
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Bello");
  await dialog.getByRole("button", { name: "Rechercher" }).click();
  await dialog.getByRole("button", { name: /BELLO Fictif/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("BELLO Fictif est dans Rendez-vous.");
  const walkIn = col(page, "booked").getByTestId("booked-card").filter({ hasText: "BELLO" });
  await expect(walkIn.getByTestId("walk-in-chip")).toHaveText("Sans rendez-vous");

  await walkIn.getByTestId("booked-pay").click();
  const pay = page.getByTestId("pay-dialog");
  await pay.getByTestId("pay-choice-invoiced").click();
  await pay.getByLabel("Qui paie").selectOption("insurer");
  await pay.getByLabel("Nom de l'assureur").fill("Assureur Fictif");
  await pay.getByRole("button", { name: /^Mettre sur facture/ }).click();
  await expect(pay).toHaveCount(0);
  await walkIn.getByTestId("booked-next").click();
  await expect(col(page, "waiting")).toContainText("BELLO Fictif");
  await expect(card(page, "BELLO").getByTestId("tag-invoiced")).toHaveText("Facturé");
  expect(state.rpcCalls.find((c) => c.name === "add_walk_in_card")!.body).toMatchObject({ p_patient_id: "p-3" });
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: null, p_walk_in_id: "wi-1", p_settle: "bill", p_payer_kind: "insurer", p_payer_name: "Assureur Fictif" });
});

test("a new walk-in is quick-registered; vital signs on the card are saved at Next, Free, and line numbers per doctor", async ({ page }) => {
  const state = freshState();
  seed(state, [...CASHIER, "triage.record"]);
  state.appointments = [];
  visit(state, 2, { line_number: 1 });
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Ewane Fictive");
  await dialog.getByRole("button", { name: "Rechercher" }).click();
  await dialog.getByTestId("quick-register").click();
  await dialog.getByLabel("Téléphone").fill("677000111");
  await dialog.getByRole("button", { name: "Enregistrer et choisir" }).click();
  const walkIn = col(page, "booked").getByTestId("booked-card");
  await expect(walkIn).toContainText("EWANE");
  await expect(walkIn.getByTestId("booked-vitals")).toHaveText("Signes vitaux : non pris");
  await walkIn.getByTestId("booked-vitals").click();
  const vitals = page.getByTestId("vitals-dialog");
  await vitals.getByLabel(/^Température/).fill("37,8");
  await vitals.getByRole("button", { name: "Enregistrer" }).click();
  await expect(walkIn.getByTestId("booked-vitals")).toHaveText("Signes vitaux : pris");
  // Vitals never block, nothing is saved yet.
  expect(state.rpcCalls.some((c) => c.name === "record_vital_signs")).toBe(false);
  await walkIn.getByTestId("booked-pay").click();
  await page.getByTestId("pay-dialog").getByTestId("pay-choice-free").click();
  await walkIn.getByTestId("booked-next").click();
  const ewane = card(page, "EWANE");
  await expect(ewane.getByTestId("tag-free")).toHaveText("Gratuit");
  await expect(ewane.getByTestId("tag-vitals")).toHaveText(/^Signes vitaux ✓ \d\d:\d\d$/);
  // No doctor chosen for a walk-in: its own line (#1); MBALLA keeps #1 with Dr Daniel.
  await expect(ewane.getByTestId("queue-line")).toHaveText("#1");
  await expect(card(page, "MBALLA").getByTestId("queue-line")).toHaveText("#1");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "free" });
  expect(state.rpcCalls.find((c) => c.name === "record_vital_signs")!.body).toMatchObject({ p_measures: { temperature: 37.8 } });
});

test("+ New patient in Check-in: registered without a search, with an age, and checked in", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.appointments = [];
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByTestId("new-patient").click();
  await dialog.getByLabel("Nom complet").fill("EWANE Fictive");
  await dialog.getByLabel("Téléphone").fill("677000222");
  await dialog.getByLabel("Âge ou date de naissance").fill("34");
  await dialog.getByRole("button", { name: "Enregistrer et choisir" }).click();
  await expect(col(page, "booked").getByTestId("booked-card")).toContainText("EWANE");
  expect(state.rpcCalls.find((c) => c.name === "register_patient")!.body)
    .toMatchObject({ p_family_name: "EWANE", p_estimated_age_years: 34, p_date_of_birth: null });
});

test("a walk-in who left before Next is removed from Booked", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.appointments = [];
  state.walkIns = [{ id: "wi-1", patient_id: "p-3", created_at: ago(5), visit_id: null, removed: false }];
  await signIn(page, state);
  await page.goto("/visits");
  await col(page, "booked").getByTestId("walk-in-remove").click();
  await expect(col(page, "booked").getByTestId("booked-card")).toHaveCount(0);
  expect(state.walkIns[0]!.removed).toBe(true);
});

test("Open in queue from Today shows the patient's card", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/visits?focus=a-1");
  await expect(page).toHaveURL(/\/visits$/);
  const booked = col(page, "booked").getByTestId("booked-card");
  await expect(booked).toHaveClass(/ring-brand/);
});

test("the doctor starts and finishes a visit; Done once the lab and the pharmacy are complete", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.appointments = [];
  visit(state, 2, { line_number: 1, pay_choice: "paid" });
  state.invoices = [{ id: "inv-2", visit_id: "v-2", invoice_number: "ESP-INV-2026-000001", status: "paid", total_minor: 5000,
    paid_minor: 5000, created_at: ago(20), issued_at: ago(20), row_version: 2, items: [] }];
  await signIn(page, state);
  await page.goto("/visits");
  // No booked column actions and no check-in for a doctor.
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  // No vital signs yet: one question, never a block (queue-board-buttons.md).
  await card(page, "MBALLA").getByRole("button", { name: /^Envoyer au médecin/ }).click();
  await expect(page.getByTestId("send-anyway-dialog")).toContainText("Signes vitaux non pris. Envoyer quand même ?");
  await page.getByTestId("send-anyway").click();
  await expect(col(page, "with_doctor")).toContainText("MBALLA Fictive");
  await expect(card(page, "MBALLA").getByTestId("in-progress")).toBeVisible();

  await card(page, "MBALLA").getByRole("button", { name: /^Terminer la visite/ }).click();
  const form = page.getByRole("form", { name: "Terminer la visite" });
  await form.getByTestId("end-lab").check();
  await form.getByTestId("end-pharmacy").check();
  await form.getByTestId("end-confirm").click();
  // "Lab & meds" (finish-visit.md): each tag with its number; Done only once both are complete.
  const after = col(page, "after");
  await expect(after.getByTestId("tag-lab")).toHaveText(/Labo L-001 : en cours/);
  await expect(after.getByTestId("tag-pharmacy")).toHaveText(/Médicaments P-001 : à donner/);
  await expect(after.getByTestId("after-done")).toBeDisabled();
  expect(state.rpcCalls.find((c) => c.name === "finish_visit")!.body).toMatchObject({ p_lab: true, p_pharmacy: true,
    p_follow_up_on: null, p_follow_up_at: null });

  // The lab finishes: Lab is ready, Done still waits for the medicine.
  state.permissions = LAB;
  const v = state.visits.find((x) => x.id === "v-2")!;
  v.lab_finished = true;
  await page.reload();
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await expect(page.getByTestId("tag-lab")).toHaveText(/Labo L-001 : résultats prêts/);
  await expect(page.getByTestId("after-done")).toBeDisabled();

  // The pharmacy gives the medicine out: Done takes the card off the board.
  state.permissions = PHARMACY;
  v.rx_note_id = "note-2";
  v.rx_given = true;
  await page.reload();
  await expect(page.getByTestId("tag-pharmacy")).toHaveText(/Médicaments P-001 : donnés/);
  await page.getByTestId("after-done").click();
  await expect(page.getByTestId("queue-card")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "complete_after_visit")).toHaveLength(1);
});

test("in English, and on a phone the columns are tabs", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  visit(state, 2, {});
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByRole("combobox", { name: "Langue" }).selectOption("en");
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveText([/^Booked/, /^Waiting for doctor/, /^With doctor/, /^Lab & meds/]);
  await expect(page.getByTestId("booked-card").getByTestId("booked-pay")).toHaveText("Pay");
  await expect(page.getByTestId("booked-card").getByTestId("booked-next")).toHaveText("Check in");
  await page.getByRole("tab", { name: /^Waiting for doctor/ }).click();
  await expect(col(page, "waiting")).toBeVisible();
  await expect(col(page, "waiting")).toContainText("MBALLA Fictive");
  await expect(col(page, "booked")).toBeHidden();
});
