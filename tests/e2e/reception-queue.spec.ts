import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Reception queue (docs/feature-specs/reception-queue.md): one board of four columns. Payment is arrival; the doctor
// starts and ends the visit; lab and pharmacy clear their own tags. Synthetic patients only.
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

test("a booked patient arrives by paying: the cashier takes cash and the card moves to Waiting for doctor", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/visits");
  const booked = col(page, "booked").getByTestId("booked-card");
  await expect(booked).toHaveCount(1);
  await expect(booked).toContainText("ACHU Kevin");
  await expect(booked.getByTestId("doctor-chip")).toHaveText("Dr Daniel");

  await booked.getByTestId("take-payment").click();
  const dialog = page.getByTestId("arrival-dialog");
  await expect(dialog.getByTestId("arrival-amount")).toHaveText(FCFA("5 000"));
  // The cashier cannot bill to insurance or invoice: greyed, with who to ask.
  await expect(dialog.getByTestId("arrival-insurance")).toBeDisabled();
  await expect(dialog.getByTestId("arrival-invoice")).toBeDisabled();
  await expect(dialog.getByText("Demandez à un administrateur.").first()).toBeVisible();
  // Pay first: no "Mark arrived" unless urgent.
  await expect(dialog.getByTestId("arrival-come-in")).toHaveCount(0);

  await dialog.getByTestId("arrival-pay").click();
  await expect(dialog.getByTestId("register-closed")).toBeVisible();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await dialog.getByRole("button", { name: FCFA("Enregistrer 5 000") }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("ACHU Kevin attend le médecin.");
  await expect(col(page, "booked").getByTestId("booked-card")).toHaveCount(0);
  await expect(card(page, "ACHU")).toBeVisible();
  await expect(col(page, "waiting")).toContainText("ACHU Kevin");
  await expect(card(page, "ACHU").getByTestId("pay-tag")).toHaveText("Payé");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: "a-1", p_appointment_row_version: 1, p_settle: "pay", p_method: "cash", p_urgent: false });
  expect(state.appointments[0]!.status).toBe("checked_in");
});

test("reception cannot take money: Pay is greyed, and an urgent patient comes in without paying", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  await col(page, "booked").getByTestId("take-payment").click();
  const dialog = page.getByTestId("arrival-dialog");
  await expect(dialog.getByTestId("arrival-pay")).toBeDisabled();
  await expect(dialog.getByText("Demandez au caissier d'encaisser le paiement.")).toBeVisible();
  await expect(dialog.getByTestId("arrival-come-in")).toHaveCount(0);
  // Emergency care is never blocked by billing.
  await dialog.getByTestId("arrival-urgent").check();
  await dialog.getByTestId("arrival-come-in").click();
  await expect(dialog).toHaveCount(0);
  await expect(col(page, "waiting")).toContainText("ACHU Kevin");
  await expect(card(page, "ACHU")).toContainText("Urgent");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "none", p_urgent: true });
});

test("an admin bills a walk-in to the insurer from Today's Check a patient in", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  await page.getByRole("link", { name: "Enregistrer une arrivée" }).first().click();
  await expect(page).toHaveURL(/\/visits$/);
  const dialog = page.getByTestId("arrival-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Bello");
  await dialog.getByRole("button", { name: "Rechercher" }).click();
  await dialog.getByRole("button", { name: /BELLO Fictif/ }).click();
  await expect(dialog.getByTestId("arrival-pay")).toBeDisabled();
  await dialog.getByTestId("arrival-insurance").click();
  await dialog.getByLabel("Nom de l'assureur").fill("Assureur Fictif");
  await dialog.getByRole("button", { name: /^Mettre sur facture/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(col(page, "waiting")).toContainText("BELLO Fictif");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: null, p_patient_id: "p-3", p_settle: "bill", p_payer_kind: "insurer", p_payer_name: "Assureur Fictif" });
});

test("a new walk-in is quick-registered, then arrives", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.org.payment_timing = "after_visit";
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("arrival-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Ewane Fictive");
  await dialog.getByRole("button", { name: "Rechercher" }).click();
  await dialog.getByTestId("quick-register").click();
  await dialog.getByLabel("Téléphone").fill("677000111");
  await dialog.getByRole("button", { name: "Enregistrer et choisir" }).click();
  await expect(dialog.getByTestId("arrival-patient")).toContainText("EWANE");
  // Paid after the visit at this clinic: reception may simply mark the patient arrived.
  await expect(dialog.getByTestId("arrival-amount")).toContainText("payé après la visite");
  await dialog.getByTestId("arrival-come-in").click();
  await expect(col(page, "waiting")).toContainText("EWANE");
});

test("the doctor starts and ends a visit; lab and pharmacy each clear their own tag", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.appointments = [];
  visit(state, 2, {});
  state.invoices = [{ id: "inv-2", visit_id: "v-2", invoice_number: "ESP-INV-2026-000001", status: "paid", total_minor: 5000,
    paid_minor: 5000, created_at: ago(20), issued_at: ago(20), row_version: 2, items: [] }];
  await signIn(page, state);
  await page.goto("/visits");
  // No booked column actions and no check-in for a doctor.
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await card(page, "MBALLA").getByRole("button", { name: /^Commencer/ }).click();
  await expect(col(page, "with_doctor")).toContainText("MBALLA Fictive");
  await expect(card(page, "MBALLA").getByTestId("in-progress")).toBeVisible();

  await card(page, "MBALLA").getByRole("button", { name: /^Terminer la visite/ }).click();
  const form = page.getByRole("form", { name: "Terminer la visite" });
  await form.getByTestId("end-lab").check();
  await form.getByTestId("end-pharmacy").check();
  await form.getByTestId("end-confirm").click();
  const after = col(page, "after");
  await expect(after.getByTestId("tag-lab")).toBeVisible();
  await expect(after.getByTestId("tag-pharmacy")).toBeVisible();
  // The doctor cannot clear the lab's or the pharmacy's tag.
  await expect(after.getByTestId("clear-lab")).toHaveCount(0);
  await expect(after.getByTestId("clear-pharmacy")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "end_visit")!.body).toMatchObject({ p_lab: true, p_pharmacy: true, p_follow_up_on: null });

  // The lab technician sees the board with only their action.
  state.permissions = LAB;
  await page.reload();
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await expect(page.getByTestId("clear-pharmacy")).toHaveCount(0);
  await page.getByTestId("clear-lab").click();
  await expect(page.getByTestId("tag-lab")).toHaveCount(0);
  await expect(page.getByTestId("tag-pharmacy")).toBeVisible();

  // The pharmacy clears the last tag: the card leaves the board.
  state.permissions = PHARMACY;
  await page.reload();
  await page.getByTestId("clear-pharmacy").click();
  await expect(page.getByTestId("queue-card")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "clear_visit_tag").map((c) => c.body.p_tag)).toEqual(["lab", "pharmacy"]);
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
  await expect(tabs).toHaveText([/^Booked/, /^Waiting for doctor/, /^With doctor/, /^After visit/]);
  await expect(page.getByTestId("booked-card").getByTestId("take-payment")).toHaveText("Take payment");
  await page.getByRole("tab", { name: /^Waiting for doctor/ }).click();
  await expect(col(page, "waiting")).toBeVisible();
  await expect(col(page, "waiting")).toContainText("MBALLA Fictive");
  await expect(col(page, "booked")).toBeHidden();
});
