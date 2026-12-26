import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Reception queue (docs/feature-specs/reception-queue.md, 03.08-queue-fixes.md, 03.08c-queue-simplify.md): one board of
// five columns. An Expected row (under Checked in) has Check in (and Payment, Vital signs in its "…" menu); Check in gives
// the ticket (C-001) that never changes and the patient joins Checked in; cards move by the "…" menu; a settled card
// leaves After consultation on its own. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const CASHIER = [...RECEPTION, "invoice.read", "payment.record"];
const ADMIN = [...RECEPTION, "invoice.read", "invoice.bill_later"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];
const LAB = ["patient.read", "lab.worklist.read"];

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
/** Opens a card's "…" menu and picks an item. */
async function menu(scope: ReturnType<Page["getByTestId"]>, page: Page, item: string) {
  await scope.getByTestId("card-menu").click();
  await page.getByTestId(`menu-${item}`).click();
}
/** Move to… from the card's menu. */
async function moveTo(scope: ReturnType<Page["getByTestId"]>, page: Page, column: string) {
  await menu(scope, page, "move-to");
  await page.getByTestId("move-to-dialog").getByTestId(`move-to-${column}`).click();
}

test("a booked patient: the cashier takes the payment from the card, then Check in gives ticket C-001, 1st in Checked in", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/visits");
  const booked = expected(page);
  await expect(booked).toHaveCount(1);
  await expect(booked.getByTestId("card-name")).toHaveText("Achu Kevin");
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
  // Held until Check in: nothing sent yet.
  expect(state.rpcCalls.some((c) => c.name === "arrive_visit")).toBe(false);

  await booked.getByTestId("booked-next").click();
  await expect(toast(page)).toContainText("Achu Kevin a le ticket C-001.");
  await expect(expected(page)).toHaveCount(0);
  const achu = col(page, "checked_in").getByTestId("queue-card").filter({ hasText: "Achu" });
  await expect(achu.getByTestId("queue-number")).toHaveText("C-001");
  await expect(achu.getByTestId("queue-position")).toHaveText("1");
  await expect(achu.getByTestId("pay-chip")).toHaveText("Payé");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: "a-1", p_appointment_row_version: 1, p_walk_in_id: null, p_settle: "pay", p_method: "cash", p_urgent: false });
  expect(state.appointments[0]!.status).toBe("checked_in");
});

test("Check in with no payment: Unpaid in red; after the doctor the card waits, Waive asks an approver, Done on its own once settled", async ({ page }) => {
  const state = freshState();
  seed(state, [...RECEPTION, "invoice.bill_later"]);
  await signIn(page, state);
  await page.goto("/visits");
  await expected(page).getByTestId("booked-next").click();
  const dialog = page.getByTestId("pay-dialog");
  await expect(dialog).toContainText("Avant que Achu Kevin aille chez le médecin");
  // Pay now is the cashier's; reception sees who to ask. No vital signs without the right.
  await expect(dialog.getByTestId("pay-choice-paid")).toBeDisabled();
  await expect(dialog.getByText("Demandez au caissier d'encaisser le paiement.")).toBeVisible();
  await expect(dialog.getByTestId("pay-vitals")).toHaveCount(0);
  await dialog.getByTestId("pay-choice-unpaid").click();
  await expect(dialog).toHaveCount(0);
  const achu = card(page, "Achu");
  await expect(col(page, "checked_in")).toContainText("Achu Kevin");
  await expect(achu.getByTestId("pay-chip")).toHaveText("Non payé");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "none" });
  // The bill is a debt in Finance at once.
  expect(state.invoices.find((i) => i.visit_id === "v-1")!.status).toBe("issued");

  // Seen and sent on while unpaid: the card stays in After consultation with its Unpaid tag.
  const v = state.visits.find((x) => x.id === "v-1")!;
  Object.assign(v, { status: "clinically_closed", outcome: "home", closed_at: ago(1), next_stop: "cashier" });
  await page.reload();
  const after = col(page, "after").getByTestId("queue-card");
  await expect(after).toContainText("Achu Kevin");
  await expect(after.getByTestId("queue-number")).toHaveText("C-001");
  await expect(after.getByTestId("pay-chip")).toHaveText("Non payé");

  // Waive needs a reason and someone else to approve it; the tag says so until then.
  await menu(after, page, "waive");
  const waive = page.getByTestId("waive-form");
  await waive.getByTestId("waive-reason").fill("ab");
  await waive.getByTestId("waive-send").click();
  await expect(waive.getByRole("alert")).toBeVisible();
  expect(state.rpcCalls.some((c) => c.name === "request_visit_waiver")).toBe(false);
  await waive.getByTestId("waive-reason").fill("Patient sans ressources");
  await expect(waive.getByTestId("waive-approver")).toHaveValue("44444444-4444-4444-8444-444444444444");
  await waive.getByTestId("waive-send").click();
  await expect(toast(page)).toContainText("Exonération demandée pour Achu Kevin : en attente d'approbation.");
  await expect(after.getByTestId("pay-chip")).toHaveText("Exonération en attente");
  expect(state.rpcCalls.find((c) => c.name === "request_visit_waiver")!.body).toMatchObject({ p_visit_id: "v-1",
    p_reason: "Patient sans ressources", p_approver: "44444444-4444-4444-8444-444444444444" });

  // Approved in Finance → Approvals (another person): the bill is cleared and the card goes to Done by itself.
  v.waiver = "approved";
  Object.assign(state.invoices.find((i) => i.visit_id === "v-1")!, { status: "void" });
  await page.reload();
  await expect(col(page, "after").getByTestId("queue-card")).toHaveCount(0);
  await expect(page.getByTestId("done-toggle")).toContainText("(1)");
  expect(v.left_reason).toBe("finished");
  expect(state.rpcCalls.some((c) => c.name === "complete_after_visit")).toBe(false);
});

test("a walk-in from Today's Check a patient in is Expected; Invoice to the insurer, then Check in", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  await page.getByRole("link", { name: "Enregistrer une arrivée" }).first().click();
  await expect(page).toHaveURL(/\/visits$/);
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Bello");
  await dialog.getByRole("option", { name: /BELLO Fictif/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page)).toContainText("Fictif est dans");
  const walkIn = expected(page).filter({ hasText: "Bello" });
  await expect(walkIn.getByTestId("walk-in-chip")).toHaveText("Sans rendez-vous");

  await menu(walkIn, page, "pay");
  const pay = page.getByTestId("pay-dialog");
  await pay.getByTestId("pay-choice-invoiced").click();
  await pay.getByLabel("Qui paie").selectOption("insurer");
  await pay.getByLabel("Nom de l'assureur").fill("Assureur Fictif");
  await pay.getByRole("button", { name: /^Mettre sur facture/ }).click();
  await expect(pay).toHaveCount(0);
  await walkIn.getByTestId("booked-next").click();
  await expect(col(page, "checked_in").getByTestId("queue-card")).toContainText("Bello Fictif");
  await expect(card(page, "Bello").getByTestId("pay-chip")).toHaveText("Facturé");
  expect(state.rpcCalls.find((c) => c.name === "add_walk_in_card")!.body).toMatchObject({ p_patient_id: "p-3" });
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_appointment_id: null, p_walk_in_id: "wi-1", p_settle: "bill", p_payer_kind: "insurer", p_payer_name: "Assureur Fictif" });
});

test("a new walk-in is quick-registered; vitals taken before Check in are saved then, Waive waits for approval, positions per column", async ({ page }) => {
  const state = freshState();
  seed(state, [...CASHIER, "triage.record"]);
  state.appointments = [];
  visit(state, 2, { line_number: 1, service_label: "C-001" });
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Ewane Fictive");
  await dialog.getByTestId("quick-register").click();
  await dialog.getByLabel("Téléphone").fill("677000111");
  await dialog.getByRole("button", { name: "Enregistrer et choisir" }).click();
  const walkIn = expected(page);
  await expect(walkIn).toContainText("Ewane");
  // Vitals never block: the menu opens the quick form, and nothing is saved before Check in.
  await menu(walkIn, page, "vitals");
  const vitals = page.getByTestId("vitals-dialog");
  await vitals.getByLabel(/^Température/).fill("37,8");
  await vitals.getByRole("button", { name: "Enregistrer" }).click();
  await expect(vitals).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "record_vital_signs")).toBe(false);

  await menu(walkIn, page, "pay");
  await page.getByTestId("pay-dialog").getByTestId("pay-choice-waived").click();
  const waive = page.getByTestId("waive-form");
  await waive.getByTestId("waive-reason").fill("Cas social");
  await waive.getByTestId("waive-send").click();
  await expect(waive).toHaveCount(0);
  // Nothing sent until Check in.
  expect(state.rpcCalls.some((c) => c.name === "arrive_visit")).toBe(false);
  await walkIn.getByTestId("booked-next").click();
  const ewane = card(page, "Ewane");
  await expect(ewane.getByTestId("queue-number")).toHaveText("C-002");
  await expect(ewane.getByTestId("pay-chip")).toHaveText("Exonération en attente");
  await expect(ewane.getByTestId("tag-vitals")).toHaveText("Constantes ✓");
  // UAT-20: one line per service in Checked in (waiting for triage or the doctor), by arrival.
  await expect(col(page, "checked_in").getByTestId("queue-card")).toContainText(["Mballa", "Ewane"]);
  await expect(card(page, "Mballa").getByTestId("queue-position")).toHaveText("1");
  await expect(ewane.getByTestId("queue-position")).toHaveText("2");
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
  await page.goto("/visits");
  await menu(expected(page), page, "remove");
  await expect(expected(page)).toHaveCount(0);
  expect(state.walkIns[0]!.removed).toBe(true);
});

test("Open in queue from Today shows the patient's card", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/visits?focus=a-1");
  await expect(page).toHaveURL(/\/visits$/);
  await expect(expected(page)).toHaveClass(/ring-brand/);
});

test("the doctor takes a patient in (one at a time), sends on to the lab, and Done once the lab is complete", async ({ page }) => {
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
  // No check-in for a doctor; the place in line counts the Waiting column.
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await expect(card(page, "Mballa").getByTestId("queue-position")).toHaveText("1");
  await expect(card(page, "Bello").getByTestId("queue-position")).toHaveText("2");
  // No vital signs yet: never a block.
  await expect(card(page, "Mballa").getByTestId("tag-vitals")).toHaveText("Constantes à prendre");
  await moveTo(card(page, "Mballa"), page, "with_doctor");
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  // The doctor's name only on the With doctor card; no position there.
  await expect(card(page, "Mballa").getByTestId("card-meta")).toContainText("Daniel");
  await expect(card(page, "Mballa").getByTestId("queue-position")).toHaveCount(0);
  await expect(card(page, "Bello").getByTestId("card-meta")).not.toContainText("Daniel");
  expect(state.rpcCalls.find((c) => c.name === "move_visit_to")!.body).toMatchObject({ p_visit_id: "v-2", p_to: "with_doctor",
    p_doctor_membership_id: "m-doctor", p_via: "menu" });
  // Dr Daniel has a patient: the next one is refused with a toast and stays in line, now 1st.
  const bello = card(page, "Bello");
  await expect(bello.getByTestId("queue-position")).toHaveText("1");
  await moveTo(bello, page, "with_doctor");
  await expect(toast(page)).toContainText("Bello Fictif non déplacé : Dr Daniel voit déjà C-001");
  await expect(col(page, "checked_in")).toContainText("Bello Fictif");

  await moveTo(card(page, "Mballa"), page, "after");
  const form = page.getByTestId("end-dialog");
  await expect(form.getByTestId("stop-lab")).toBeChecked();
  await form.getByTestId("end-confirm").click();
  // The ticket never changes; the Lab tag opens the lab request.
  const after = col(page, "after").getByTestId("queue-card");
  await expect(after.getByTestId("queue-number")).toHaveText("C-001");
  await expect(after.getByTestId("tag-lab")).toHaveText("Labo");
  await expect(after.getByTestId("tag-vitals")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "send_visit_on")!.body).toMatchObject({ p_next_stop: "lab",
    p_follow_up_on: null, p_follow_up_at: null });
  // The tests are not done: Done is refused, the card snaps back with the reason.
  await moveTo(after, page, "done");
  await expect(toast(page)).toContainText("Mballa Fictive non déplacé");
  await expect(col(page, "after").getByTestId("queue-card")).toHaveCount(1);
  expect(state.visits.find((x) => x.id === "v-2")!.left_queue_at ?? null).toBeNull();

  // The lab finishes: Done from the menu.
  state.permissions = LAB;
  state.visits.find((x) => x.id === "v-2")!.lab_finished = true;
  await page.reload();
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await moveTo(col(page, "after").getByTestId("queue-card"), page, "done");
  await expect(col(page, "after").getByTestId("queue-card")).toHaveCount(0);
  await expect(page.getByTestId("done-toggle")).toContainText("(1)");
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
  await expect(tabs).toHaveText([/^Expected/, /^Checked in/, /^With doctor/, /^After consultation/]);
  await expect(page.getByTestId("board-count-expected")).toHaveText("1");
  await expect(page.getByTestId("booked-card").getByTestId("booked-next")).toHaveText("Check in");
  await page.getByRole("tab", { name: /^Checked in/ }).click();
  await expect(col(page, "checked_in")).toBeVisible();
  await expect(col(page, "checked_in")).toContainText("Mballa Fictive");
  await expect(col(page, "checked_in").getByTestId("pay-chip")).toBeVisible();
  await expect(col(page, "expected")).toBeHidden();
});
