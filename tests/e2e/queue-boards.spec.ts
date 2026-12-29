import { expect, test, type Locator, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { openTicket, ticketAction } from "./today";
import { chooseLanguage } from "./menu";

// Today and Laboratory (docs/feature-specs/screen-standard-phase-2.md, 03.08d-payment-gate-and-boards.md): one board for
// the day and a Backlog; one button per ticket, the rest on its page; nobody skips payment;
// the four outcomes of the gate; an emergency reaches the doctor without paying first; Close consultation sends the
// visit to Done and opens a lab request and a follow-up. Synthetic patients only.
const DESK = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage", "appointment.read"];
const CASHIER = [...DESK, "invoice.read", "payment.record"];
const ADMIN = [...DESK, "invoice.read", "invoice.bill_later"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record", "appointment.read",
  "lab.worklist.read", "lab.request"];
const LAB = ["patient.read", "lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.walk_in", "lab.payment.record"];

const NOW_MS = CLINIC_MORNING_MS;
const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(NOW_MS - minutes * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(NOW_MS + minutes * 60_000).toISOString();
const FCFA = (n: string) => new RegExp(n.replaceAll(" ", "\\s") + "\\sFCFA");

/** ACHU is booked in 30 minutes with Dr Daniel (5 000); MBALLA and BELLO are patients of the clinic. */
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.services = [
    { id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
      prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] },
    { id: "svc-nfs", name: "NFS", code: null, category: "laboratory", archived: false, row_version: 1,
      prices: [{ amount_minor: 3000, valid_from: "2026-01-01", set_by: "Aline" }] },
  ];
  state.checkInServices = { consultation: "svc-1" };
  state.labTests = [{ id: "lt-nfs", name: "NFS", code: null, section: "haematology", sample_type: "blood", turnaround_hours: 2,
    service_id: "svc-nfs", archived: false, row_version: 1,
    parameters: [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1, ranges: [] }] }];
  state.patients = [["ACHU", "Kevin"], ["MBALLA", "Fictive"], ["BELLO", "Fictif"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  state.appointments = [{ id: "a-1", patient_id: "p-1", membership_id: "m-doctor", starts_at: inMinutes(30), ends_at: inMinutes(50),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 }];
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
}

/** A visit already on today's board (a visit from before the gate unless gate_outcome is given). */
function visit(state: MockState, n: number, over: Partial<MockState["visits"][number]>) {
  state.visits.push({ id: `v-${n}`, patient_id: `p-${n}`, ticket_number: n, visit_type: "consultation", priority: "normal",
    status: "checked_in", waiting_for: "doctor", checked_in_at: ago(20), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: siteDay(NOW_MS), service_label: `C-00${n}`, ...over });
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}

const col = (page: Page, c: string) => page.getByTestId(`board-col-${c}`);
const card = (scope: Page | Locator, name: string) => scope.getByTestId("queue-card").filter({ hasText: name });
const toast = (page: Page) => page.getByTestId("board-toast");
/** Opens the cash register in the Paid form when it is closed. */
async function openRegister(dialog: Locator) {
  await expect(dialog.getByTestId("register-closed")).toBeVisible();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
}

test("one board for the day; Check in stops at To pay; Take payment with a receipt; Start; nothing skips payment", async ({ page }) => {
  const state = freshState();
  seed(state, [...CASHIER, "visit.close_clinical"]);
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByTestId("today-board").getByTestId("board-columns").locator("h2 > span:first-child"))
    .toHaveText(["Attendus", "À payer", "En attente", "Chez le médecin", "Terminé"]);
  await expect(page.getByRole("tab", { name: /Suivi|Laboratoire/ })).toHaveCount(0);
  // No drag anywhere.
  await expect(page.locator("[draggable=true]")).toHaveCount(0);

  const achu = col(page, "expected").getByTestId("booked-card").filter({ hasText: "Achu Kevin" });
  await expect(achu.getByTestId("booked-time")).toBeVisible();
  await achu.getByTestId("booked-next").click();
  await expect(toast(page)).toContainText("Achu Kevin a le ticket C-001.");
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_settle: "none", p_urgent: false });

  // At To pay the only way on is the gate: no Start.
  const atPayment = card(col(page, "payment"), "Achu");
  await expect(atPayment.getByTestId("queue-number")).toHaveText("C-001");
  await expect(page.getByTestId("board-count-payment")).toHaveText("1");
  await expect(atPayment.getByTestId("card-main")).toHaveText("Encaisser");
  await expect(atPayment.getByTestId("gate-badge")).toHaveCount(0);
  await expect(atPayment.getByTestId("card-meta")).toHaveText("Consultation · Dr Daniel");
  await openTicket(page, atPayment);
  await expect(page.getByTestId("ticket-sheet")).toContainText("RDV");
  await expect(page.getByTestId("ticket-sheet")).toContainText("Arrivé à");
  await expect(page.getByTestId("ticket-actions")).not.toContainText("Commencer");
  await page.goBack();

  await atPayment.getByTestId("card-main").click();
  const gate = page.getByTestId("gate-dialog");
  await expect(gate.getByTestId("gate-due")).toHaveText(/À payer : 5\s000\sFCFA/);
  await expect(gate.getByTestId("gate-paid")).toBeVisible();
  await expect(gate.getByTestId("gate-invoiced")).toHaveCount(0);
  await gate.getByTestId("gate-paid").click();
  await openRegister(gate);
  await gate.getByRole("button", { name: FCFA("Enregistrer 5 000") }).click();
  await expect(gate).toHaveCount(0);
  await expect(toast(page)).toContainText("Achu Kevin : paiement enregistré.");
  expect(state.rpcCalls.find((c) => c.name === "record_payment_decision")!.body).toMatchObject({
    p_visit_id: "v-1", p_lab_order_id: null, p_outcome: "paid", p_amount_minor: 5000, p_method: "cash" });

  const waiting = card(col(page, "waiting"), "Achu");
  await expect(waiting.getByTestId("gate-badge")).toHaveText("Payé");
  await waiting.getByTestId("card-main").click();
  const withDoctor = card(col(page, "with_doctor"), "Achu");
  await expect(withDoctor.getByTestId("card-main")).toHaveText("Terminer");
  // A visit's stage is never changed by a drag or a menu move: only these buttons, checked by the server.
  expect(state.rpcCalls.filter((c) => c.name === "move_visit_to").map((c) => c.body.p_to)).toEqual(["with_doctor"]);
});

test("a doctor reads Waiting for payment; the ticket's page only lets them send an emergency on, with a reason", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.appointments = [];
  visit(state, 2, { gate_outcome: null });
  state.invoices.push({ id: "inv-1", visit_id: "v-2", invoice_number: null, status: "draft", total_minor: 5000, paid_minor: 0,
    created_at: ago(20), issued_at: null, row_version: 1, items: [{ id: "it-1", service_id: "svc-1", description: "Consultation",
      unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 }] });
  await signIn(page, state);
  await page.goto("/today");
  const mballa = card(col(page, "payment"), "Mballa");
  await expect(mballa.getByTestId("card-main")).toHaveCount(0);
  await expect(mballa.getByTestId("card-waiting")).toHaveText("En attente de paiement");
  // The ticket's page has no way past payment (no Start, no move), only the gate.
  await openTicket(page, mballa);
  await expect(page.getByTestId("ticket-back")).toHaveCount(0);
  await expect(page.getByTestId("ticket-actions")).not.toContainText(/Commencer|Déplacer/);
  await page.getByTestId("ticket-gate").click();
  const gate = page.getByTestId("gate-dialog");
  for (const o of ["paid", "free", "invoiced"]) await expect(gate.getByTestId(`gate-${o}`)).toHaveCount(0);
  await gate.getByTestId("gate-pay_later").click();
  await gate.getByTestId("gate-reason").fill("Crise d'asthme");
  await gate.getByTestId("gate-confirm").click();
  await expect(card(col(page, "waiting"), "Mballa").getByTestId("gate-badge")).toHaveText("Payer plus tard");
  expect(state.rpcCalls.filter((c) => ["start_visit", "move_visit_to"].includes(c.name))).toEqual([]);
});

test("Finance shows how a visit passed the gate: Pay later with its reason, who decided and when", async ({ page }) => {
  const state = freshState();
  seed(state, [...ADMIN, "payment.record"]);
  state.appointments = [];
  visit(state, 2, { gate_outcome: null });
  state.invoices.push({ id: "inv-1", visit_id: "v-2", invoice_number: "F-2026-0001", status: "issued", total_minor: 5000, paid_minor: 0,
    created_at: ago(20), issued_at: ago(20), row_version: 1, items: [{ id: "it-1", service_id: "svc-1", description: "Consultation",
      unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 }] });
  await signIn(page, state);
  await page.goto("/today");
  await card(col(page, "payment"), "Mballa").getByTestId("card-main").click();
  const gate = page.getByTestId("gate-dialog");
  await gate.getByTestId("gate-pay_later").click();
  await gate.getByTestId("gate-reason").fill("Crise d'asthme");
  await gate.getByTestId("gate-confirm").click();
  await expect(card(col(page, "waiting"), "Mballa").getByTestId("gate-badge")).toHaveText("Payer plus tard");

  // Finance → Unpaid: the bill is open, marked Pay later, with the reason.
  await page.goto("/finance/invoices?view=unpaid");
  const row = page.getByTestId("unpaid-invoice").filter({ hasText: "MBALLA" });
  await expect(row.getByTestId("unpaid-pay-later")).toHaveText("Payer plus tard Motif : Crise d'asthme");
  await expect(row.getByTestId("unpaid-payer")).toHaveCount(0);

  // The visit's bill page: the decision, who made it and when.
  await page.goto("/finance/invoices/visits/v-2");
  const decision = page.getByTestId("gate-decisions").getByTestId("gate-decision");
  await expect(page.getByRole("heading", { name: "Passage au paiement" })).toBeVisible();
  await expect(decision).toContainText("Visite");
  await expect(decision).toContainText("Urgence, payer plus tard");
  await expect(decision.getByTestId("gate-reason")).toHaveText("Motif : Crise d'asthme");
  await expect(decision).toContainText("Décidé par Aline Mbarga");
});

test("an emergency reaches the doctor at once, urgent first, to pay later", async ({ page }) => {
  const state = freshState();
  seed(state, DESK);
  visit(state, 2, { checked_in_at: ago(40) });
  await signIn(page, state);
  await page.goto("/today");
  const achu = col(page, "expected").getByTestId("booked-card").filter({ hasText: "Achu" });
  await ticketAction(page, achu, "emergency");
  const dialog = page.getByTestId("emergency-dialog");
  await dialog.getByTestId("reason-confirm").click();
  await expect(dialog).toBeVisible();
  expect(state.rpcCalls.some((c) => c.name === "arrive_visit")).toBe(false);
  await dialog.getByTestId("reason-text").fill("Douleur thoracique");
  await dialog.getByTestId("reason-confirm").click();
  await expect(dialog).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({
    p_settle: "emergency", p_urgent: true, p_waive_reason: "Douleur thoracique" });
  // Past Payment without paying: Pay later, urgent and first, ahead of a patient waiting longer.
  const cards = col(page, "waiting").getByTestId("queue-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Achu Kevin");
  await expect(cards.first().getByTestId("badge-urgent")).toHaveText("Urgent");
  await expect(cards.first().getByTestId("gate-badge")).toHaveText("Payer plus tard");
  await expect(page.getByTestId("board-count-payment")).toHaveText("0");
  // The bill waits under the patient's name in Finance.
  expect(state.invoices.find((i) => i.visit_id === "v-3")).toMatchObject({ payer_kind: "patient", status: "issued" });
});

test("Free asks an approver and waits; Billed to invoice creates the unpaid invoice; back one step needs a reason", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  state.appointments.push({ id: "a-2", patient_id: "p-2", membership_id: "m-doctor", starts_at: inMinutes(60), ends_at: inMinutes(80),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
  visit(state, 3, { status: "in_care", called_at: ago(5), with_membership_id: "m-doctor", with_name: "Daniel Tchoua" });
  await signIn(page, state);
  await page.goto("/today");
  for (const name of ["Achu", "Mballa"]) {
    await col(page, "expected").getByTestId("booked-card").filter({ hasText: name }).getByTestId("booked-next").click();
    await expect(card(col(page, "payment"), name)).toBeVisible();
  }

  // Free, asked of an approver: stays at Payment, marked.
  await ticketAction(page, card(col(page, "payment"), "Achu"), "gate");
  let gate = page.getByTestId("gate-dialog");
  await expect(gate.getByTestId("gate-paid")).toHaveCount(0);
  await expect(gate).toContainText("Demandez au caissier d'encaisser le paiement.");
  await gate.getByTestId("gate-free").click();
  await gate.getByTestId("gate-reason").fill("Patient indigent");
  await gate.getByTestId("gate-confirm").click();
  await expect(gate.getByRole("alert")).toBeVisible();
  await gate.getByTestId("gate-approver").selectOption({ label: "Marie Ndongo" });
  await gate.getByTestId("gate-confirm").click();
  await expect(gate).toHaveCount(0);
  const achu = card(col(page, "payment"), "Achu");
  await expect(achu.getByTestId("gate-badge")).toHaveText("Gratuité demandée");
  await expect(achu.getByTestId("card-main")).toHaveCount(0);
  await expect(achu.getByTestId("card-waiting")).toHaveText("En attente de paiement");

  // Billed to invoice: the insurer pays; an unpaid invoice in Finance.
  await ticketAction(page, card(col(page, "payment"), "Mballa"), "gate");
  gate = page.getByTestId("gate-dialog");
  await gate.getByTestId("gate-invoiced").click();
  await gate.getByLabel("Qui paie").selectOption("insurer");
  await gate.getByLabel("Nom de l'assureur").fill("Assur Fictive");
  await gate.getByRole("button", { name: "Mettre sur facture" }).click();
  await expect(gate).toHaveCount(0);
  await expect(card(col(page, "waiting"), "Mballa").getByTestId("gate-badge")).toHaveText("Facturé");
  const bill = state.invoices.find((i) => i.visit_id === state.visits.find((v) => v.patient_id === "p-2")!.id)!;
  expect(bill).toMatchObject({ status: "issued", payer_kind: "insurer", payer_name: "Assur Fictive" });
  expect(bill.billed_later_at).toBeTruthy();

  // Back one step, with a reason.
  const bello = card(col(page, "with_doctor"), "Bello");
  await ticketAction(page, bello, "back");
  const back = page.getByTestId("reason-dialog");
  await back.getByTestId("reason-text").fill("Mauvais patient appelé");
  await back.getByTestId("reason-confirm").click();
  await expect(card(col(page, "waiting"), "Bello")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "step_back")!.body).toMatchObject({ p_visit_id: "v-3", p_reason: "Mauvais patient appelé" });
});

test("Finish: Done at once, a lab request to pay on Laboratory and a follow-up to schedule in Backlog", async ({ page }) => {
  const state = freshState();
  seed(state, [...DOCTOR, "clinical.read", "clinical.sign", "lab.specimen.manage", "appointment.manage", "visit.checkin", "invoice.bill_later"]);
  state.appointments = [];
  visit(state, 2, { status: "in_care", called_at: ago(10), with_membership_id: "m-doctor", with_name: "Daniel Tchoua" });
  await signIn(page, state);
  await page.goto("/today");
  const mballa = card(col(page, "with_doctor"), "Mballa");
  await mballa.getByTestId("card-main").click();
  // Finish opens the consultation page with "What happens next?".
  const dialog = page.getByTestId("next-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await page.getByLabel("Motif de la visite").fill("Fatigue");
  await page.getByRole("combobox", { name: "Diagnostic", exact: true }).fill("Asthénie fictive");
  await page.getByRole("button", { name: "Ajouter un examen" }).click();
  await page.getByLabel("Chercher un examen").fill("nfs");
  await page.getByRole("option", { name: /NFS/ }).first().click();
  await page.getByTestId("finish").click();
  await dialog.getByTestId("next-come_back").check();
  await expect(dialog.getByTestId("next-no-day")).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("next-needs-lab")).toBeChecked();
  await dialog.getByTestId("next-confirm").click();
  await expect(dialog).toHaveCount(0);
  // The request can be printed: the page stays open.
  await expect(page.getByText("Imprimez les documents ici.")).toBeVisible();
  // What was typed as a diagnosis and not picked is kept.
  expect(state.rpcCalls.find((c) => c.name === "finish_consultation")!.body).toMatchObject({
    p_visit_id: "v-2", p_next: "come_back", p_note: { sign: true, content: { diagnoses: [{ code: null, label: "Asthénie fictive" }],
      requests: [{ test_id: "lt-nfs" }] } }, p_follow_up: { on: null, at: null, lab_results_needed: true } });
  await page.goto("/today");
  await expect(card(col(page, "done"), "Mballa")).toBeVisible();

  // The lab request starts at Requested, unpaid, with the patient's own number.
  await page.goto("/lab");
  const request = page.getByTestId("lab-board").getByTestId("board-col-requested").getByTestId("lab-order");
  await expect(request).toContainText("Mballa Fictive");
  await expect(request).toContainText("NFS");
  await expect(request.getByTestId("queue-number")).toHaveText("C-002");
  await expect(request.getByTestId("badge-unpaid")).toHaveText("Impayé");
  expect(state.rpcCalls.some((c) => c.name === "send_lab_to_payment")).toBe(false);

  // The follow-up waits in Backlog, To schedule, its results not ready.
  await page.goto("/today");
  await page.getByTestId("today-backlog").click();
  const toSchedule = page.getByTestId("backlog-follow_up").getByTestId("backlog-group-no_date");
  await toSchedule.getByRole("button", { name: /^Pas encore de date/ }).click();
  const item = toSchedule.getByTestId("backlog-item").filter({ hasText: "Mballa" });
  await expect(item.getByTestId("row-detail")).toContainText("Résultats pas prêts");
  await item.getByTestId("backlog-schedule").click();
  const schedule = page.getByTestId("schedule-dialog");
  await schedule.getByTestId("schedule-day").fill(new Date(NOW_MS + 3_600_000 + 7 * 86_400_000).toISOString().slice(0, 10));
  await schedule.getByTestId("schedule-confirm").click();
  await expect(schedule).toHaveCount(0);
  await expect(toSchedule.getByTestId("backlog-item")).toHaveCount(0);
  expect(state.followUps[0]!.due_on).toBe(new Date(NOW_MS + 3_600_000 + 7 * 86_400_000).toISOString().slice(0, 10));
});

test("a follow-up due today is Expected on the same board; free of charge it passes To pay as covered", async ({ page }) => {
  const state = freshState();
  seed(state, DESK);
  state.appointments = [];
  visit(state, 2, { status: "clinically_closed", outcome: "home", closed_at: ago(60 * 24 * 7), left_queue_at: ago(60 * 24 * 7),
    ticket_date: siteDay(NOW_MS - 7 * 86_400_000) });
  // Follow-ups cost nothing here: a price of 0 (no price at all would ask for one, as for a consultation).
  state.services.push({ id: "svc-fu", name: "Suivi", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 0, valid_from: "2026-01-01", set_by: "Aline" }] });
  state.checkInServices = { consultation: "svc-1", follow_up: "svc-fu" };
  state.followUps.push({ id: "fu-1", visit_id: "v-2", patient_id: "p-2", membership_id: "m-doctor", due_on: siteDay(NOW_MS),
    note: "Contrôle tension", appointment_id: null, close_reason: null, row_version: 1 });
  await signIn(page, state);
  // An older link to the Follow-up tab opens the one board.
  await page.goto("/visits?tab=follow_up");
  await expect(page).toHaveURL(/\/today$/);
  const due = col(page, "expected").getByTestId("due-follow-up").filter({ hasText: "Mballa" });
  await expect(due.getByTestId("card-meta")).toContainText("Suivi");
  await openTicket(page, due);
  await expect(page.getByTestId("ticket-sheet")).toContainText("Contrôle tension");
  await page.goBack();
  await due.getByTestId("booked-next").click();
  // No fee for a follow-up here: the gate passes by itself (Already covered). Nothing was received, so it is not Paid (ADR 0016).
  const mballa = card(col(page, "waiting"), "Mballa");
  await expect(mballa.getByTestId("gate-badge")).toHaveText("Rien à payer");
  await expect(page.getByTestId("board-count-payment")).toHaveText("0");
  expect(state.rpcCalls.map((c) => c.name).filter((n) => ["add_follow_up_card", "arrive_visit", "record_payment_decision"].includes(n)))
    .toEqual(["add_follow_up_card", "arrive_visit"]);
  // Still a follow-up, written as the visit type on the ticket.
  await expect(mballa.getByTestId("card-meta")).toContainText("Suivi");
});

test("Laboratory: a request starts at Requested; Continue unpaid with a reason, then Take sample", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  state.appointments = [];
  visit(state, 2, { status: "clinically_closed", outcome: "home", closed_at: ago(30), left_queue_at: ago(30) });
  state.labOrders.push({ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-2", source: "consultation", urgent: false,
    clinical_info: null, prescriber: null, requested_by_me: false, created_at: ago(30), row_version: 1, gate_outcome: null,
    sent_to_payment_at: null, items: [{ id: "li-1-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "requested",
      price_minor: 3000, billing: "draft", cancel_reason: null, row_version: 1 }] });
  await signIn(page, state);
  await page.goto("/lab");
  const board = page.getByTestId("lab-board");
  await expect(board.getByTestId("board-columns").locator("h2 > span:first-child"))
    .toHaveText(["Demandé", "Au labo", "Prêt"]);
  await expect(board.getByTestId("board-count-requested")).toHaveText("1");
  await expect(board.locator("[draggable=true]")).toHaveCount(0);
  const requested = board.getByTestId("board-col-requested").getByTestId("lab-order");
  await expect(requested.getByTestId("card-main")).toHaveText("Enregistrer l'arrivée");
  await requested.getByTestId("card-main").click();
  const sheet = page.getByTestId("check-in-sheet");
  await expect(sheet.getByTestId("sheet-due")).toHaveText(/^3\s000\sFCFA/);
  await sheet.getByTestId("sheet-unpaid").click();
  await sheet.getByLabel("Payer plus tard").check();
  await sheet.getByTestId("reason-confirm").click();
  await expect(sheet).toHaveCount(0);
  const sample = board.getByTestId("board-col-in_lab").getByTestId("lab-order");
  await expect(sample.getByTestId("badge-unpaid")).toHaveText("Impayé");
  expect(state.rpcCalls.find((c) => c.name === "check_in_lab_order")!.body).toMatchObject({
    p_order_id: "lo-1", p_payment: null, p_reason_code: "pay_later" });
  // Finished requests are in History, a small link; the board has no Done column.
  await expect(page.getByRole("link", { name: "Historique" })).toBeVisible();
});

test("on a phone one stage at a time, with a count on each; in English", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = freshState();
  seed(state, DESK);
  visit(state, 2, {});
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByTestId("board-tab-waiting")).toHaveText("En attente · 1");
  // The first stage with a card in it: Expected (Achu).
  await expect(page.getByTestId("board-tab-expected")).toHaveAttribute("aria-selected", "true");
  await expect(col(page, "waiting")).toBeHidden();
  await page.getByTestId("board-tab-waiting").click();
  await expect(col(page, "waiting")).toBeVisible();
  await expect(col(page, "expected")).toBeHidden();
  await chooseLanguage(page, "en");
  await expect(page.getByTestId("board-tab-waiting")).toHaveText("Waiting · 1");
});

test("Start: a busy doctor refuses a second patient, with who is in the room; each step is in the history", async ({ page }) => {
  const state = freshState();
  seed(state, DESK);
  state.appointments = [];
  state.patients.push({ id: "p-4", patient_number: "ESP-000004", family_name: "CHIA", given_names: "Awa", sex: "female",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 4).toISOString(),
    status: "active", ids: [] });
  visit(state, 1, { assigned_membership_id: "m-doctor" });
  visit(state, 2, { status: "in_care", with_membership_id: "m-doctor", called_at: ago(10) });
  visit(state, 4, { assigned_membership_id: null });
  await signIn(page, state);
  await page.goto("/today");
  // Achu is for Dr Daniel, who already has C-002: refused at once, the card stays.
  await card(col(page, "waiting"), "Achu").getByTestId("card-main").click();
  await expect(toast(page)).toHaveText("Achu Kevin non déplacé : Dr Daniel voit déjà C-002");
  await expect(card(col(page, "waiting"), "Achu")).toBeVisible();
  // Chia has no doctor: Start asks which; Dr Daniel is shown busy.
  await card(col(page, "waiting"), "Chia").getByTestId("card-main").click();
  await expect(page.getByTestId("call-in-dialog").getByTestId("call-in-doctor").filter({ hasText: "Dr Daniel" })).toBeDisabled();
  await page.getByTestId("call-in-dialog").getByRole("button", { name: "Annuler" }).click();
  expect(state.rpcCalls.filter((c) => c.name === "move_visit_to")).toHaveLength(0);
  // Back one step for Bello, then the history lists the step with who did it.
  await ticketAction(page, card(col(page, "with_doctor"), "Mballa"), "back");
  await page.getByTestId("reason-text").fill("Appelé par erreur");
  await page.getByTestId("reason-confirm").click();
  await expect(card(col(page, "waiting"), "Mballa")).toBeVisible();
  await ticketAction(page, card(col(page, "waiting"), "Mballa"), "history");
  await expect(page.getByTestId("history-dialog").getByTestId("history-move")).toHaveCount(1);
  await expect(page.getByTestId("history-dialog").getByTestId("history-move").first()).toContainText("par Aline Mbarga");
});

/** A lab request asked for in the consultation of patient 2, with a result entered. */
const resulted = (state: MockState) => state.labOrders.push({ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-2",
  source: "consultation", urgent: false, clinical_info: null, prescriber: null, requested_by_me: false, created_at: ago(30), row_version: 1,
  items: [{ id: "li-1-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "resulted", result_flag: "critical", result_version: 1,
    price_minor: 3000, billing: "paid", cancel_reason: null, row_version: 1 }] });

test("Laboratory lists every request, also those a doctor asked for, with a critical result marked", async ({ page }) => {
  const state = freshState();
  seed(state, [...DESK, "lab.worklist.read"]);
  visit(state, 2, { status: "clinically_closed", outcome: "home", closed_at: ago(30), left_queue_at: ago(30) });
  resulted(state);
  await signIn(page, state);
  await page.goto("/lab");
  await expect(page.getByTestId("lab-order")).toHaveCount(1);
  await expect(page.getByTestId("lab-order").getByTestId("lab-flag")).toHaveText("Critique");
  await expect(page.getByTestId("board-col-in_lab").getByTestId("lab-order")).toHaveCount(1);
});

test("a database older than the app: no guessed lab step, no payment button, the request still opens", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  visit(state, 2, { status: "clinically_closed", outcome: "home", closed_at: ago(30), left_queue_at: ago(30) });
  resulted(state);
  await signIn(page, state);
  // As before 20270319000001: the worklist gives no board_stage.
  await page.route(/\/rpc\/list_lab_worklist$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const strip = (o: Record<string, unknown>) => { const { board_stage: _b, ...rest } = o; void _b; return rest; };
    const patient = { patient_id: "p-2", patient_number: "ESP-000002", family_name: "MBALLA", given_names: "Fictive", sex: "female",
      date_of_birth: "1990-01-01", dob_is_estimated: false };
    return route.fulfill({ json: { waiting: [],
      orders: state.labOrders.map((o) => ({ ...strip({ ...o }), ...patient, stage: "to_validate" })) } });
  });
  await page.goto("/lab");
  const updating = page.getByTestId("lab-updating");
  await expect(updating).toContainText("QlinicPal est en cours de mise à jour");
  await expect(updating.getByTestId("lab-order")).toContainText("Mballa Fictive");
  await expect(page.getByTestId("board-count-requested")).toHaveText("0");
  await expect(page.getByRole("button", { name: /Envoyer au paiement/ })).toHaveCount(0);
  await updating.getByTestId("card-open").click();
  await expect(page).toHaveURL(/\/lab\/orders\/lo-1$/);
});

test("older links to the Queue open the right place", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  await signIn(page, state);
  await page.goto("/visits?tab=lab");
  await expect(page).toHaveURL(/\/lab$/);
  // Today's Backlog, for the people who have Today (ADR 0015).
  state.permissions = ["queue.manage", "patient.read"];
  await page.goto("/visits?earlier=mine");
  await expect(page).toHaveURL(/\/today\?view=backlog$/);
  await expect(page.getByTestId("today-backlog")).toHaveAttribute("aria-current", "page");
  // The Queue is no longer in the menu: it is the first tab of Today.
  await expect(page.getByRole("link", { name: "File d'attente" })).toHaveCount(1);
  await expect(page.getByRole("main").getByRole("link", { name: "File d'attente" })).toHaveAttribute("href", "/today");
});

test("a database not yet updated: a request at To pay shows at Requested, and is paid and checked in with the older commands", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  state.appointments = [];
  visit(state, 2, { status: "clinically_closed", outcome: "home", closed_at: ago(30), left_queue_at: ago(30) });
  state.labOrders.push({ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-2", source: "consultation", urgent: false,
    clinical_info: null, prescriber: null, requested_by_me: false, created_at: ago(30), row_version: 1, gate_outcome: null,
    sent_to_payment_at: null, before_adr_0012: true, items: [{ id: "li-1-1", test_id: "lt-nfs", test_name: "NFS", note: null,
      status: "requested", price_minor: 3000, billing: "draft", cancel_reason: null, row_version: 1 }] });
  await signIn(page, state);
  state.oldLabCheckIn = true;
  await page.goto("/lab");
  const card = page.getByTestId("board-col-requested").getByTestId("lab-order");
  await expect(card.getByTestId("badge-unpaid")).toHaveText("Impayé");
  await card.getByTestId("card-main").click();
  const sheet = page.getByTestId("check-in-sheet");
  await expect(sheet.getByTestId("sheet-due")).toHaveText(/^3\s000\sFCFA/);
  await sheet.getByTestId("sheet-unpaid").click();
  await sheet.getByLabel("Urgent").check();
  await sheet.getByTestId("reason-confirm").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("board-col-in_lab").getByTestId("lab-order")).toHaveCount(1);
  // There is no undo there.
  await expect(page.getByTestId("toast-undo")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "send_lab_to_payment")).toHaveLength(1);
  expect(state.rpcCalls.filter((c) => c.name === "record_payment_decision")).toHaveLength(1);
});

test("a result a doctor asked for leaves Ready when that doctor opens it, and is in History; a colleague opening it changes nothing", async ({ page }) => {
  const state = freshState();
  seed(state, [...DOCTOR, "lab.worklist.read", "lab.result.read", "clinical.read"]);
  state.appointments = [];
  visit(state, 2, { status: "clinically_closed", outcome: "home", closed_at: ago(30), left_queue_at: ago(30) });
  const order = { id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-2", source: "consultation" as const, urgent: false,
    clinical_info: null, prescriber: "Dr Daniel", requested_by_me: false, created_at: ago(30), row_version: 1,
    items: [{ id: "li-1-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "validated" as const, result_flag: "normal" as const,
      result_version: 1, price_minor: 3000, billing: "paid" as const, cancel_reason: null, row_version: 1 }] };
  state.labOrders.push(order as MockState["labOrders"][number]);
  await signIn(page, state);
  await page.goto("/lab");
  const ready = page.getByTestId("board-col-ready").getByTestId("lab-order");
  await expect(ready.getByTestId("card-main")).toHaveText("Ouvrir");
  await ready.getByTestId("card-main").click();
  await expect(page.getByTestId("lab-order-number")).toBeVisible();
  await page.goto("/lab");
  await expect(ready).toHaveCount(1);
  // The doctor who asked.
  state.labOrders[0]!.requested_by_me = true;
  await ready.getByTestId("card-main").click();
  await expect(page.getByTestId("lab-order-number")).toBeVisible();
  await page.goto("/lab");
  await expect(page.getByTestId("board-count-ready")).toHaveText("0");
  await page.goto("/lab/history");
  await expect(page.getByTestId("lab-order")).toHaveCount(1);
});
