import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Reception queue (docs/feature-specs/reception-queue.md, 03.08-queue-fixes.md): one board of five columns. A Checked in
// card has Check in (and Payment, Vital signs in its "…" menu); Check in gives the ticket (C-001) that never changes; the
// doctor calls in and sends on; Finish only once settled. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const CASHIER = [...RECEPTION, "invoice.read", "payment.record"];
const ADMIN = [...RECEPTION, "invoice.read", "invoice.bill_later"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];
const LAB = ["patient.read", "lab.worklist.read"];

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
/** Opens a card's "…" menu and picks an item. */
async function menu(scope: ReturnType<Page["getByTestId"]>, page: Page, item: string) {
  await scope.getByTestId("card-menu").click();
  await page.getByTestId(`menu-${item}`).click();
}

test("a booked patient: the cashier takes the payment from the card, then Check in gives ticket C-001, 1st in line", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/visits");
  const booked = col(page, "booked").getByTestId("booked-card");
  await expect(booked).toHaveCount(1);
  await expect(booked.getByTestId("card-name")).toHaveText("Achu Kevin");
  await expect(booked.getByTestId("card-meta")).toContainText("Daniel");
  await expect(booked).not.toContainText("Déjà dans la file");

  await menu(booked, page, "pay");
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
  // Held on the card until Check in: nothing sent yet.
  await expect(booked.getByTestId("booked-choice")).toHaveText("Payer maintenant");
  expect(state.rpcCalls.some((c) => c.name === "arrive_visit")).toBe(false);

  await booked.getByTestId("booked-next").click();
  await expect(page.getByRole("status")).toContainText("Achu Kevin a le ticket C-001.");
  await expect(col(page, "booked").getByTestId("booked-card")).toHaveCount(0);
  const achu = col(page, "waiting").getByTestId("queue-card").filter({ hasText: "Achu" });
  await expect(achu.getByTestId("queue-number")).toHaveText("C-001");
  await expect(achu.getByTestId("queue-position")).toHaveText("1er dans la file");
  await expect(achu.getByTestId("pay-chip")).toHaveText("Payé");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: "a-1", p_appointment_row_version: 1, p_walk_in_id: null, p_settle: "pay", p_method: "cash", p_urgent: false });
  expect(state.appointments[0]!.status).toBe("checked_in");
});

test("Check in with no payment: Unpaid in red; after the doctor the card waits at the cashier, Waive asks an approver, Finish once settled", async ({ page }) => {
  const state = freshState();
  seed(state, [...RECEPTION, "invoice.bill_later"]);
  await signIn(page, state);
  await page.goto("/visits");
  await col(page, "booked").getByTestId("booked-next").click();
  const dialog = page.getByTestId("pay-dialog");
  await expect(dialog).toContainText("Avant que Achu Kevin aille chez le médecin");
  // Pay now is the cashier's; reception sees who to ask. No vital signs without the right.
  await expect(dialog.getByTestId("pay-choice-paid")).toBeDisabled();
  await expect(dialog.getByText("Demandez au caissier d'encaisser le paiement.")).toBeVisible();
  await expect(dialog.getByTestId("pay-vitals")).toHaveCount(0);
  await dialog.getByTestId("pay-choice-unpaid").click();
  await expect(dialog).toHaveCount(0);
  const achu = card(page, "Achu");
  await expect(col(page, "waiting")).toContainText("Achu Kevin");
  await expect(achu.getByTestId("pay-chip")).toHaveText("Non payé");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "none" });
  // The bill is a debt in Finance at once.
  expect(state.invoices.find((i) => i.visit_id === "v-1")!.status).toBe("issued");

  // Seen and sent on while unpaid: the patient goes to the cashier, and Finish waits for the bill.
  const v = state.visits.find((x) => x.id === "v-1")!;
  Object.assign(v, { status: "clinically_closed", outcome: "home", closed_at: ago(1), next_stop: "cashier" });
  await page.reload();
  const after = col(page, "after").getByTestId("queue-card");
  await expect(after).toContainText("Achu Kevin");
  await expect(after.getByTestId("queue-number")).toHaveText("C-001");
  await expect(after.getByTestId("stop-cashier")).toHaveText("Caisse");
  await expect(after.getByTestId("after-done")).toBeDisabled();

  // Waive needs a reason and someone else to approve it; the chip says so until then.
  await menu(after, page, "waive");
  const waive = page.getByTestId("waive-form");
  await waive.getByTestId("waive-reason").fill("ab");
  await waive.getByTestId("waive-send").click();
  await expect(waive.getByRole("alert")).toBeVisible();
  expect(state.rpcCalls.some((c) => c.name === "request_visit_waiver")).toBe(false);
  await waive.getByTestId("waive-reason").fill("Patient sans ressources");
  await expect(waive.getByTestId("waive-approver")).toHaveValue("44444444-4444-4444-8444-444444444444");
  await waive.getByTestId("waive-send").click();
  await expect(page.getByRole("status")).toContainText("Exonération demandée pour Achu Kevin : en attente d'approbation.");
  await expect(after.getByTestId("pay-chip")).toHaveText("Exonération en attente");
  await expect(after.getByTestId("after-done")).toBeDisabled();
  expect(state.rpcCalls.find((c) => c.name === "request_visit_waiver")!.body).toMatchObject({ p_visit_id: "v-1",
    p_reason: "Patient sans ressources", p_approver: "44444444-4444-4444-8444-444444444444" });

  // Approved in Finance → Approvals (another person): the bill is cleared and Finish takes the card to Done.
  v.waiver = "approved";
  Object.assign(state.invoices.find((i) => i.visit_id === "v-1")!, { status: "void" });
  await page.reload();
  await expect(after.getByTestId("pay-chip")).toHaveText("Exonéré");
  await after.getByTestId("after-done").click();
  await expect(col(page, "after").getByTestId("queue-card")).toHaveCount(0);
  await expect(page.getByTestId("board-count-done")).toHaveText("1");
  expect(v.left_reason).toBe("finished");
});

test("a walk-in from Today's Check a patient in goes on Checked in; Invoice to the insurer, then Check in", async ({ page }) => {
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
  await expect(page.getByRole("status")).toContainText("Fictif est dans");
  const walkIn = col(page, "booked").getByTestId("booked-card").filter({ hasText: "Bello" });
  await expect(walkIn.getByTestId("walk-in-chip")).toHaveText("Sans rendez-vous");

  await menu(walkIn, page, "pay");
  const pay = page.getByTestId("pay-dialog");
  await pay.getByTestId("pay-choice-invoiced").click();
  await pay.getByLabel("Qui paie").selectOption("insurer");
  await pay.getByLabel("Nom de l'assureur").fill("Assureur Fictif");
  await pay.getByRole("button", { name: /^Mettre sur facture/ }).click();
  await expect(pay).toHaveCount(0);
  await expect(walkIn.getByTestId("booked-choice")).toHaveText("Facture");
  await walkIn.getByTestId("booked-next").click();
  await expect(col(page, "waiting")).toContainText("Bello Fictif");
  await expect(card(page, "Bello").getByTestId("pay-chip")).toHaveText("Facturé");
  expect(state.rpcCalls.find((c) => c.name === "add_walk_in_card")!.body).toMatchObject({ p_patient_id: "p-3" });
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: null, p_walk_in_id: "wi-1", p_settle: "bill", p_payer_kind: "insurer", p_payer_name: "Assureur Fictif" });
});

test("a new walk-in is quick-registered; vitals on the card are saved at Check in, Waive waits for approval, positions per doctor", async ({ page }) => {
  const state = freshState();
  seed(state, [...CASHIER, "triage.record"]);
  state.appointments = [];
  visit(state, 2, { line_number: 1, service_label: "C-001" });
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
  await expect(walkIn).toContainText("Ewane");
  // Vitals never block: "Vitals due" opens the quick form, and nothing is saved before Check in.
  await expect(walkIn.getByTestId("tag-vitals")).toHaveText("Constantes à prendre");
  await walkIn.getByTestId("tag-vitals").click();
  const vitals = page.getByTestId("vitals-dialog");
  await vitals.getByLabel(/^Température/).fill("37,8");
  await vitals.getByRole("button", { name: "Enregistrer" }).click();
  await expect(walkIn.getByTestId("tag-vitals")).toHaveText("Constantes prises");
  expect(state.rpcCalls.some((c) => c.name === "record_vital_signs")).toBe(false);

  await menu(walkIn, page, "pay");
  await page.getByTestId("pay-dialog").getByTestId("pay-choice-waived").click();
  const waive = page.getByTestId("waive-form");
  await waive.getByTestId("waive-reason").fill("Cas social");
  await waive.getByTestId("waive-send").click();
  await expect(walkIn.getByTestId("booked-choice")).toHaveText("Exonérer");
  // Nothing sent until Check in.
  expect(state.rpcCalls.some((c) => c.name === "arrive_visit")).toBe(false);
  await walkIn.getByTestId("booked-next").click();
  const ewane = card(page, "Ewane");
  await expect(ewane.getByTestId("queue-number")).toHaveText("C-002");
  await expect(ewane.getByTestId("pay-chip")).toHaveText("Exonération en attente");
  await expect(ewane.getByTestId("tag-vitals")).toHaveText("Constantes prises");
  // No doctor chosen for a walk-in: its own line; MBALLA is 1st with Dr Daniel.
  await expect(ewane.getByTestId("queue-position")).toHaveText("1er dans la file");
  await expect(card(page, "Mballa").getByTestId("queue-position")).toHaveText("1er dans la file");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "waive", p_waive_reason: "Cas social",
    p_waive_approver: "44444444-4444-4444-8444-444444444444" });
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
  await expect(col(page, "booked").getByTestId("booked-card").getByTestId("card-name")).toHaveText("Ewane Fictive");
  expect(state.rpcCalls.find((c) => c.name === "register_patient")!.body)
    .toMatchObject({ p_family_name: "EWANE", p_estimated_age_years: 34, p_date_of_birth: null });
});

test("a walk-in who left before Check in is removed from Checked in", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.appointments = [];
  state.walkIns = [{ id: "wi-1", patient_id: "p-3", created_at: ago(5), visit_id: null, removed: false }];
  await signIn(page, state);
  await page.goto("/visits");
  await menu(col(page, "booked").getByTestId("booked-card"), page, "remove");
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

test("the doctor calls in (one patient at a time), sends on to the lab, and Finish once the lab is complete", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.appointments = [];
  visit(state, 2, { line_number: 1, pay_choice: "paid", service_label: "C-001" });
  visit(state, 3, { line_number: 2, service_label: "C-002", checked_in_at: ago(10) });
  state.invoices = [{ id: "inv-2", visit_id: "v-2", invoice_number: "ESP-INV-2026-000001", status: "paid", total_minor: 5000,
    paid_minor: 5000, created_at: ago(20), issued_at: ago(20), row_version: 2, items: [] }];
  state.labOrders = [{ id: "lo-2", order_number: "KIN-LAB-2026-000001", visit_id: "v-2", source: "consultation", urgent: false,
    clinical_info: null, prescriber: "Dr Daniel", requested_by_me: true, created_at: ago(5), row_version: 1,
    items: [{ id: "li-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "requested", price_minor: null, billing: "paid",
      cancel_reason: null, row_version: 1 }] }];
  await signIn(page, state);
  await page.goto("/visits");
  // No check-in for a doctor; the queue position is per doctor.
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await expect(card(page, "Mballa").getByTestId("queue-position")).toHaveText("1er dans la file");
  await expect(card(page, "Bello").getByTestId("queue-position")).toHaveText("2e dans la file");
  // No vital signs yet: no question, never a block.
  await expect(card(page, "Mballa").getByTestId("tag-vitals")).toHaveText("Constantes à prendre");
  await card(page, "Mballa").getByTestId("call-in").click();
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  await expect(card(page, "Mballa").getByTestId("in-room")).toHaveText(/^En salle depuis \d+ min$/);
  expect(state.rpcCalls.find((c) => c.name === "start_visit")!.body).toMatchObject({ p_visit_id: "v-2", p_doctor_membership_id: "m-doctor" });
  // Dr Daniel has a patient: the next one cannot be called in, and moves up to 1st.
  const bello = card(page, "Bello");
  await expect(bello.getByTestId("call-in")).toBeDisabled();
  await expect(bello.getByTestId("call-in")).toHaveText(/est avec C-001$/);
  await expect(bello.getByTestId("queue-position")).toHaveText("1er dans la file");

  await card(page, "Mballa").getByTestId("send-on").click();
  const form = page.getByTestId("end-dialog");
  await expect(form.getByTestId("stop-lab")).toBeChecked();
  await form.getByTestId("end-confirm").click();
  // The ticket never changes: the lab shows C-001.
  const after = col(page, "after").getByTestId("queue-card");
  await expect(after.getByTestId("queue-number")).toHaveText("C-001");
  await expect(after.getByTestId("stop-lab")).toHaveText("Laboratoire");
  expect(state.rpcCalls.find((c) => c.name === "send_visit_on")!.body).toMatchObject({ p_next_stop: "lab",
    p_follow_up_on: null, p_follow_up_at: null });
  // The doctor is free again.
  await expect(bello.getByTestId("call-in")).toBeEnabled();
  // The tests are not done: Finish is refused.
  await after.getByTestId("after-done").click();
  await expect(after.getByRole("alert")).toBeVisible();
  expect(state.visits.find((x) => x.id === "v-2")!.left_queue_at ?? null).toBeNull();

  // The lab finishes: Finish takes the card to Done.
  state.permissions = LAB;
  state.visits.find((x) => x.id === "v-2")!.lab_finished = true;
  await page.reload();
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await col(page, "after").getByTestId("after-done").click();
  await expect(col(page, "after").getByTestId("queue-card")).toHaveCount(0);
  await expect(page.getByTestId("board-count-done")).toHaveText("1");
  expect(state.rpcCalls.filter((c) => c.name === "complete_after_visit")).toHaveLength(2);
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
  await expect(tabs).toHaveText([/^Checked in/, /^Waiting for doctor/, /^With doctor/, /^After consultation/, /^Done/]);
  await expect(page.getByTestId("booked-card").getByTestId("booked-next")).toHaveText("Check in");
  await page.getByRole("tab", { name: /^Waiting for doctor/ }).click();
  await expect(col(page, "waiting")).toBeVisible();
  await expect(col(page, "waiting")).toContainText("Mballa Fictive");
  await expect(col(page, "waiting").getByTestId("call-in")).toHaveText("Call in");
  await expect(col(page, "booked")).toBeHidden();
});
