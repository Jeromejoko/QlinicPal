import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { openTicket, ticketAction } from "./today";

// Reception queue (docs/feature-specs/reception-queue.md, 03.08c-queue-simplify.md, 03.08d-payment-gate-and-boards.md):
// an Expected row has Check in (and Emergency check-in, Vital signs on its page); Check in gives the ticket (C-001)
// that never changes and the patient goes to To pay, where the gate decides (Paid, Free, Billed to invoice, Pay later).
// Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const CASHIER = [...RECEPTION, "invoice.read", "payment.record"];
const ADMIN = [...RECEPTION, "invoice.read", "invoice.bill_later"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];

const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
// TD-297: a fixed clinic morning for the browser and the mock alike, so that an appointment "in 30 minutes" is still
// today whatever time the tests run.
const NOW_MS = CLINIC_MORNING_MS;
const ago = (minutes: number) => new Date(NOW_MS - minutes * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(NOW_MS + minutes * 60_000).toISOString();
const FCFA = (n: string) => new RegExp(n.replaceAll(" ", "\\s") + "\\sFCFA");

/** ACHU Kevin is booked today with Dr Daniel (5 000 to pay first); MBALLA and BELLO are not in yet. */
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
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
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: siteDay(NOW_MS), ...over });
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const col = (page: Page, c: string) => page.getByTestId(`board-col-${c}`);
const card = (page: Page, name: string) => page.getByTestId("queue-card").filter({ hasText: name });
/** The Expected list under Checked in: appointments and walk-ins not yet arrived. */
const expected = (page: Page) => col(page, "expected").getByTestId("booked-card");
const toast = (page: Page) => page.getByTestId("board-toast");

test("a booked patient: Check in gives ticket C-001 at Payment, then the cashier takes the payment there", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/today");
  const booked = expected(page);
  await expect(booked).toHaveCount(1);
  await expect(booked.getByTestId("card-name")).toHaveText("Achu Kevin");
  await expect(booked).not.toContainText("Déjà dans la file");
  await booked.getByTestId("booked-next").click();
  await expect(toast(page)).toContainText("Achu Kevin a le ticket C-001.");
  await expect(expected(page)).toHaveCount(0);
  const achu = col(page, "payment").getByTestId("queue-card").filter({ hasText: "Achu" });
  await expect(achu.getByTestId("queue-number")).toHaveText("C-001");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: "a-1", p_appointment_row_version: 1, p_walk_in_id: null, p_settle: "none", p_urgent: false });
  expect(state.appointments[0]!.status).toBe("checked_in");

  await achu.getByTestId("card-main").click();
  const gate = page.getByTestId("gate-dialog");
  // The cashier has no right to invoice: not offered.
  await expect(gate.getByTestId("gate-invoiced")).toHaveCount(0);
  await expect(gate.getByTestId("gate-due")).toContainText(FCFA("5 000"));
  await gate.getByTestId("gate-paid").click();
  await expect(gate.getByTestId("register-closed")).toBeVisible();
  await gate.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await gate.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await gate.getByRole("button", { name: FCFA("Enregistrer 5 000") }).click();
  await expect(gate).toHaveCount(0);
  await expect(col(page, "waiting").getByTestId("queue-card").filter({ hasText: "Achu" }).getByTestId("gate-badge")).toHaveText("Payé");
  expect(state.invoices.find((i) => i.visit_id === "v-1")!.status).toBe("paid");
});

test("Check in owes the bill at once; a Free asked of an approver waits at Payment, then passes once approved", async ({ page }) => {
  const state = freshState();
  seed(state, [...RECEPTION, "invoice.bill_later"]);
  await signIn(page, state);
  await page.goto("/today");
  await expected(page).getByTestId("booked-next").click();
  const achu = col(page, "payment").getByTestId("queue-card").filter({ hasText: "Achu" });
  await expect(achu).toBeVisible();
  // The bill is a debt in Finance at once.
  expect(state.invoices.find((i) => i.visit_id === "v-1")!.status).toBe("issued");

  await expect(achu.getByTestId("card-waiting")).toHaveText("En attente de paiement");
  await ticketAction(page, achu, "gate");
  const gate = page.getByTestId("gate-dialog");
  // Pay now is the cashier's; reception sees who to ask.
  await expect(gate.getByTestId("gate-paid")).toHaveCount(0);
  await expect(gate.getByText("Demandez au caissier d'encaisser le paiement.")).toBeVisible();
  await gate.getByTestId("gate-free").click();
  await gate.getByTestId("gate-reason").fill("ab");
  await gate.getByTestId("gate-confirm").click();
  await expect(gate.getByRole("alert")).toBeVisible();
  expect(state.rpcCalls.some((c) => c.name === "record_payment_decision")).toBe(false);
  await gate.getByTestId("gate-reason").fill("Patient sans ressources");
  await gate.getByTestId("gate-approver").selectOption("44444444-4444-4444-8444-444444444444");
  await gate.getByTestId("gate-confirm").click();
  await expect(toast(page)).toContainText("Achu Kevin : gratuité soumise à approbation.");
  await expect(achu.getByTestId("gate-badge")).toHaveText("Gratuité demandée");
  expect(state.rpcCalls.find((c) => c.name === "record_payment_decision")!.body).toMatchObject({ p_visit_id: "v-1",
    p_outcome: "free", p_reason: "Patient sans ressources", p_approver: "44444444-4444-4444-8444-444444444444" });

  // Approved in Finance → Approvals (another person): the gate passes as Free.
  const v = state.visits.find((x) => x.id === "v-1")!;
  Object.assign(v, { waiver: "approved", gate_outcome: "free" });
  Object.assign(state.invoices.find((i) => i.visit_id === "v-1")!, { status: "void" });
  await page.reload();
  await expect(col(page, "waiting").getByTestId("queue-card").filter({ hasText: "Achu" }).getByTestId("gate-badge")).toHaveText("Gratuit");
});

test("a walk-in is Expected; Check in, then Billed to the insurer at Payment", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  // An older link that opened the check-in still does.
  await page.goto("/visits?arrive=walk-in");
  await expect(page).toHaveURL(/\/today$/);
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Bello");
  await dialog.getByRole("option", { name: /BELLO Fictif/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page)).toContainText("Fictif est dans");
  const walkIn = expected(page).filter({ hasText: "Bello" });
  await expect(walkIn.getByTestId("walk-in-chip")).toHaveText("Sans rendez-vous");
  await walkIn.getByTestId("booked-next").click();
  const bello = col(page, "payment").getByTestId("queue-card").filter({ hasText: "Bello" });
  await ticketAction(page, bello, "gate");
  const gate = page.getByTestId("gate-dialog");
  await gate.getByTestId("gate-invoiced").click();
  await gate.getByLabel("Qui paie").selectOption("insurer");
  await gate.getByLabel("Nom de l'assureur").fill("Assureur Fictif");
  await gate.getByRole("button", { name: /^Mettre sur facture/ }).click();
  await expect(gate).toHaveCount(0);
  await expect(col(page, "waiting").getByTestId("queue-card").filter({ hasText: "Bello" }).getByTestId("gate-badge")).toHaveText("Facturé");
  expect(state.rpcCalls.find((c) => c.name === "add_walk_in_card")!.body).toMatchObject({ p_patient_id: "p-3" });
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_appointment_id: null, p_walk_in_id: "wi-1",
    p_settle: "none" });
  expect(state.rpcCalls.find((c) => c.name === "record_payment_decision")!.body).toMatchObject({ p_outcome: "invoiced",
    p_payer_kind: "insurer", p_payer_name: "Assureur Fictif" });
});

test("a new walk-in is quick-registered; vitals taken before Check in are saved then; urgent and others in order of arrival", async ({ page }) => {
  const state = freshState();
  seed(state, [...CASHIER, "triage.record"]);
  state.appointments = [];
  visit(state, 2, { line_number: 1, service_label: "C-001" });
  await signIn(page, state);
  await page.goto("/today");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Ewane Fictive");
  await dialog.getByTestId("quick-register").click();
  await dialog.getByLabel("Téléphone").fill("677000111");
  await dialog.getByRole("button", { name: "Enregistrer et choisir" }).click();
  const walkIn = expected(page);
  await expect(walkIn).toContainText("Ewane");
  // Vitals never block: the menu opens the quick form, and nothing is saved before Check in.
  await ticketAction(page, walkIn, "vitals");
  const vitals = page.getByTestId("vitals-dialog");
  await vitals.getByLabel(/^Température/).fill("37,8");
  await vitals.getByRole("button", { name: "Enregistrer" }).click();
  await expect(vitals).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "record_vital_signs")).toBe(false);
  await expect(page.getByTestId("ticket-sheet")).toContainText("Signes vitaux prêts");
  // Kept until Check in, also when that is pressed back on the board.
  await page.getByRole("link", { name: "← Aujourd'hui" }).click();
  await walkIn.getByTestId("booked-next").click();
  const ewane = card(page, "Ewane");
  await expect(ewane.getByTestId("queue-number")).toHaveText("C-002");
  await openTicket(page, ewane);
  await expect(page.getByTestId("ticket-sheet")).toContainText("Constantes ✓");
  expect(state.rpcCalls.find((c) => c.name === "record_vital_signs")!.body).toMatchObject({ p_measures: { temperature: 37.8 } });
});

test("+ New patient in Check-in: registered without a search, with an age, and checked in", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.appointments = [];
  await signIn(page, state);
  await page.goto("/today");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByTestId("new-patient").click();
  await dialog.getByLabel("Nom complet").fill("EWANE Fictive");
  await dialog.getByLabel("Téléphone").fill("677000222");
  await dialog.getByLabel("Âge ou date de naissance").fill("34");
  await dialog.getByRole("button", { name: "Enregistrer et choisir" }).click();
  await expect(expected(page).getByTestId("card-name")).toHaveText("Ewane Fictive");
  expect(state.rpcCalls.find((c) => c.name === "register_patient")!.body)
    .toMatchObject({ p_family_name: "EWANE", p_estimated_age_years: 34, p_date_of_birth: null });
});

test("a walk-in who left before Check in is removed from Expected", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.appointments = [];
  state.walkIns = [{ id: "wi-1", patient_id: "p-3", created_at: ago(5), visit_id: null, removed: false }];
  await signIn(page, state);
  await page.goto("/today");
  await ticketAction(page, expected(page), "remove");
  await expect(expected(page)).toHaveCount(0);
  expect(state.walkIns[0]!.removed).toBe(true);
});

test("Open Today from an appointment shows the patient's card", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/today?focus=a-1");
  await expect(page).toHaveURL(/\/today$/);
  await expect(expected(page)).toHaveClass(/ring-brand/);
});

test("a doctor has no Check in; the vital signs still to take are on the ticket's page, and Start is the button", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.appointments = [];
  visit(state, 2, { line_number: 1, service_label: "C-001" });
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await expect(col(page, "waiting").getByTestId("card-main")).toHaveText("Commencer");
  await openTicket(page, card(page, "Mballa"));
  await expect(page.getByTestId("ticket-sheet")).toContainText("Constantes à prendre");
});

test("in English, and on a phone the stages are tabs", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  visit(state, 2, {});
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, state);
  await page.goto("/today");
  await page.getByRole("combobox", { name: "Langue" }).selectOption("en");
  const tabs = page.getByTestId("today-board").getByRole("tab");
  await expect(tabs).toHaveText([/^Expected/, /^To pay/, /^Waiting/, /^With doctor/, /^Done/]);
  await expect(page.getByTestId("board-count-expected")).toHaveText("1");
  await expect(page.getByTestId("booked-card").getByTestId("booked-next")).toHaveText("Check in");
  await page.getByTestId("board-tab-waiting").click();
  await expect(col(page, "waiting")).toBeVisible();
  await expect(col(page, "waiting")).toContainText("Mballa Fictive");
  await expect(col(page, "waiting").getByTestId("card-main")).toHaveText("Start");
  await expect(col(page, "expected")).toBeHidden();
});
