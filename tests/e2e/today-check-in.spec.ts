import { expect, test, type Page } from "@playwright/test";
import { chooseLanguage } from "./menu";
import { freshState, type MockState } from "./mock-supabase";
import { clinic, NOW, signIn } from "./many-patients";
import { continueUnpaid, openTicket, takePayment, ticketAction } from "./today";

// Check-in on Today (docs/feature-specs/03.08e-today-check-in.md, ADR 0019): four lists, payment as a status, the sheet, the
// reason, Undo. The rule itself is the server's: tests/db/today-check-in.test.ts. Synthetic data only.
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 834, height: 1112 }, desktop: { width: 1366, height: 900 } } as const;
const DESK = ["patient.read", "patient.read_basic", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.read", "appointment.manage"];
const CASHIER = [...DESK, "invoice.read", "payment.record"];
const DOCTOR = ["patient.read", "patient.read_basic", "queue.manage", "visit.close_clinical", "appointment.read"];
const col = (page: Page, key: string) => page.getByTestId(`board-col-${key}`);
const expected = (page: Page, name: string) => col(page, "expected").getByTestId("booked-card").filter({ hasText: name });
const ticket = (page: Page, key: string, name: string) => col(page, key).getByTestId("queue-card").filter({ hasText: name });
const sheet = (page: Page) => page.getByTestId("check-in-sheet");
const checkIns = (state: MockState) => state.rpcCalls.filter((c) => c.name === "check_in_visit");
// From NOW, the instant signIn of many-patients freezes the clock at, never the real day: Today shows only bookings of its own day.
const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
const PAY = /^Enregistrer 5\s000/;

/** Abena owes 5 000 for a consultation, Bella has a follow-up that costs nothing, Chia's fee was paid in advance. */
async function three(page: Page, permissions = CASHIER) {
  const state = freshState();
  clinic(state, 4);
  state.permissions = permissions;
  state.services.push({ id: "svc-c", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] },
  { id: "svc-0", name: "Contrôle", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 0, valid_from: "2026-01-01", set_by: "Aline" }] });
  state.checkInServices = { consultation: "svc-c", follow_up: "svc-0" };
  state.appointments = [1, 2, 3].map((n) => ({ id: `a-${n}`, patient_id: `p-${n}`, membership_id: "m-doctor", starts_at: at(n * 30), ends_at: at(n * 30 + 20),
    appointment_type: n === 2 ? "follow_up" : "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0,
    row_version: 1, ...(n === 3 ? { pay_choice: "paid", paid_minor: 5000, money: "held" } : {}) })) as MockState["appointments"];
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByTestId("booked-card")).toHaveCount(3);
  return state;
}
/** A visit in Waiting whose consultation (5 000) is not paid. */
function owing(state: MockState, n: number, over: Partial<MockState["visits"][number]> = {}) {
  state.visits.push({ id: `v-${n}`, patient_id: `p-${n}`, ticket_number: n, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "doctor", checked_in_at: at(-n), called_at: null, row_version: 1, with_name: null, department_id: null,
    assigned_membership_id: null, service_label: `C-00${n}`, gate_outcome: "pay_later", ...over } as MockState["visits"][number]);
  state.invoices.push({ id: `i-${n}`, visit_id: `v-${n}`, invoice_number: `ESP-INV-2026-00000${n}`, status: "issued", total_minor: 5000, paid_minor: 0,
    created_at: at(-n), issued_at: at(-n), row_version: 1, items: [{ id: `ii-${n}`, service_id: "svc-c", description: "Consultation",
      unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 }] });
}

test("nothing to pay, or paid in advance: one tap and no pop-up; a double tap is one check-in; Undo", async ({ page }) => {
  const state = await three(page);
  await expect(page.getByTestId("today-board").locator("h2 > span:first-child")).toHaveText(["Attendus", "En attente", "Chez le médecin", "Terminé"]);
  // Not arrived yet: no word on payment.
  await expect(page.getByTestId("badge-unpaid")).toHaveCount(0);
  await expected(page, "Bella").getByTestId("booked-next").dblclick();
  await expect(ticket(page, "waiting", "Bella").getByTestId("queue-number")).toHaveText("C-001");
  await expect(sheet(page)).toHaveCount(0);
  await expect(ticket(page, "waiting", "Bella").getByTestId("card-badges")).toHaveCount(0);
  expect(checkIns(state)).toHaveLength(1);
  await page.getByTestId("toast-undo").click();
  await expect(expected(page, "Bella")).toBeVisible();
  await expect(page.getByTestId("board-count-waiting")).toHaveText("0");
  expect(state.visitCheckIns!.map((x) => x.action)).toEqual(["check_in", "undo_check_in"]);
  // Paid in advance: checked in at once too; the payment is used, so it is not taken back from here.
  await expected(page, "Chia").getByTestId("booked-next").click();
  await expect(ticket(page, "waiting", "Chia")).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("toast-undo")).toHaveCount(0);
});

test("money owed opens the sheet; the payment, once, checks the patient in", async ({ page }) => {
  const state = await three(page);
  await expected(page, "Abena").getByTestId("booked-next").click();
  await expect(sheet(page)).toHaveAccessibleName("Paiement non reçu");
  await expect(sheet(page).getByTestId("sheet-patient")).toHaveText("Abena Fictive");
  await expect(sheet(page).getByTestId("sheet-what")).toHaveText("Consultation");
  await expect(sheet(page).getByTestId("sheet-due")).toHaveText(/^5\s000\sFCFA/);
  await expect(sheet(page).getByRole("button").filter({ hasText: /Encaisser|Continuer|Annuler/ })).toHaveText(["Encaisser", "Continuer sans paiement", "Annuler"]);
  await sheet(page).getByTestId("sheet-pay").click();
  await sheet(page).getByLabel("Fonds de caisse (XAF)").fill("10000");
  await sheet(page).getByRole("button", { name: "Ouvrir la caisse" }).click();
  await sheet(page).getByRole("button", { name: PAY }).dblclick();
  await expect(sheet(page)).toHaveCount(0);
  await expect(ticket(page, "waiting", "Abena")).toBeVisible();
  await expect(page.getByTestId("badge-unpaid")).toHaveCount(0);
  await expect(page.getByTestId("board-toast")).toContainText("C-001");
  expect(state.receipts).toHaveLength(1);
  expect(state.visits).toHaveLength(1);
});

test("a cancelled or failed payment leaves the patient in Expected", async ({ page }) => {
  const state = await three(page);
  const next = expected(page, "Abena").getByTestId("booked-next");
  await next.click();
  await sheet(page).getByTestId("sheet-cancel").click();
  await expect(sheet(page)).toHaveCount(0);
  await next.click();
  await expect(sheet(page)).toBeVisible();
  await page.route("**/rpc/check_in_visit", (route) => route.fulfill({ status: 400, contentType: "application/json",
    body: JSON.stringify({ code: "P0001", message: "AMOUNT_CHANGED", details: null, hint: null }) }));
  await takePayment(page, PAY);
  await expect(sheet(page).getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("board-count-expected")).toHaveText("3");
  await expect(page.getByTestId("board-count-waiting")).toHaveText("0");
  expect(state.receipts).toHaveLength(0);
  expect(state.visits).toHaveLength(0);
});

test("Continue unpaid needs a reason; Unpaid stays at every step and never stops the doctor; paid later from the ticket's page", async ({ page }) => {
  const state = await three(page, [...CASHIER, "visit.close_clinical"]);
  await expected(page, "Abena").getByTestId("booked-next").click();
  await sheet(page).getByTestId("sheet-unpaid").click();
  await expect(sheet(page).getByRole("radio")).toHaveCount(4);
  await sheet(page).getByTestId("reason-confirm").click();
  await expect(sheet(page).getByRole("alert")).toHaveText("Choisissez un motif.");
  await sheet(page).getByLabel("Autre").check();
  await sheet(page).getByTestId("reason-confirm").click();
  await expect(sheet(page).getByRole("alert")).toContainText("Précisez le motif");
  await sheet(page).getByLabel(/^Précisez en quelques mots/).fill("Un parent apporte l'argent");
  await sheet(page).getByTestId("reason-confirm").click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.visitCheckIns![0]).toMatchObject({ reason_code: "other", note: "Un parent apporte l'argent", unpaid_minor: 5000 });
  await expect(ticket(page, "waiting", "Abena").getByTestId("badge-unpaid")).toHaveText("Impayé");

  await ticket(page, "waiting", "Abena").getByTestId("card-main").click();
  const abena = ticket(page, "with_doctor", "Abena");
  await expect(abena.getByTestId("badge-unpaid")).toHaveText("Impayé");
  await expect(sheet(page)).toHaveCount(0);

  await ticketAction(page, abena, "pay");
  await takePayment(page, PAY, "ticket");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("badge-unpaid")).toHaveCount(0);
  await page.goto("/today");
  await expect(abena).toBeVisible();
  await expect(abena.getByTestId("badge-unpaid")).toHaveCount(0);
  expect(state.receipts).toHaveLength(1);
});

test("an emergency: Urgent is already selected, with the keyboard alone, by someone who takes no money", async ({ page }) => {
  const state = await three(page, DESK);
  await openTicket(page, expected(page, "Abena"));
  await page.getByTestId("ticket-emergency").focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toContainText("Demandez au caissier d'encaisser le paiement.");
  await expect(sheet(page).getByTestId("sheet-pay")).toHaveCount(0);
  await sheet(page).getByTestId("sheet-unpaid").focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByLabel("Urgent")).toBeChecked();
  await sheet(page).getByTestId("reason-confirm").focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toHaveCount(0);
  await page.goto("/today");
  await expect(ticket(page, "waiting", "Abena").getByTestId("badge-urgent")).toHaveText("Urgent");
  expect(state.visitCheckIns![0]).toMatchObject({ reason_code: "urgent" });
});

test("the Check in window and the patient's own page ask the same question", async ({ page }) => {
  const state = await three(page);
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Abena");
  await dialog.getByRole("option", { name: /ABENA/i }).first().click();
  await continueUnpaid(page, "Assurance");
  await expect(dialog).toHaveCount(0);
  await expect(ticket(page, "waiting", "Abena").getByTestId("badge-unpaid")).toBeVisible();
  // On their own appointment, not twice.
  expect(state.appointments[0]!.status).toBe("checked_in");

  await page.goto("/patients/p-4");
  await page.getByRole("button", { name: "Enregistrer l'arrivée" }).click();
  await page.getByRole("button", { name: "Enregistrer et donner un ticket" }).click();
  await expect(sheet(page).getByTestId("sheet-due")).toHaveText(/^5\s000\sFCFA/);
  expect(state.visits).toHaveLength(1);
  await takePayment(page, PAY);
  await expect(page.getByTestId("active-visit")).toContainText("Ticket");
  expect(state.receipts).toHaveLength(1);
});

test("a doctor starts an unpaid patient; someone who only takes money has Take payment on the ticket", async ({ page }) => {
  const state = freshState();
  clinic(state, 2);
  owing(state, 1);
  owing(state, 2, { status: "in_care", called_at: at(-1), with_membership_id: "m-doctor", with_name: "Daniel Tchoua" });
  state.permissions = DOCTOR;
  await signIn(page, state);
  await page.goto("/today");
  await expect(ticket(page, "waiting", "Abena").getByTestId("card-main")).toHaveText("Commencer");
  state.permissions = ["patient.read", "patient.read_basic", "invoice.read", "payment.record"];
  await page.reload();
  await expect(ticket(page, "with_doctor", "Bella").getByTestId("card-main")).toHaveText("Encaisser");
  await ticket(page, "waiting", "Abena").getByTestId("card-main").click();
  await takePayment(page, PAY, "ticket");
  // The patient does not move.
  await expect(ticket(page, "waiting", "Abena")).toBeVisible();
  await expect(ticket(page, "waiting", "Abena").getByTestId("badge-unpaid")).toHaveCount(0);
});

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`${size}: the lists, the Unpaid filter, touch targets, no side scroll; English`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const state = await three(page);
    owing(state, 4);
    state.visits.push({ ...state.visits[0]!, id: "v-9", patient_id: "p-2", ticket_number: 9, service_label: "C-009", gate_outcome: "covered" });
    await chooseLanguage(page, "en");
    await page.goto("/today");
    if (size !== "desktop") await expect(page.getByTestId("today-board").getByRole("tab")).toHaveText(["Expected · 2", "Waiting · 2", "With doctor · 0", "Done · 0"]);
    else await expect(page.getByTestId("today-board").locator("h2")).toHaveText([/^Expected\s*2$/, /^Waiting\s*2$/, /^With doctor\s*0$/, /^Done\s*0$/]);
    if (size !== "desktop") await page.getByTestId("board-tab-waiting").click();
    await expect(page.getByTestId("filter-waiting").getByRole("button")).toHaveText(["All 2", "Unpaid 1"]);
    await page.getByTestId("filter-waiting-unpaid").click();
    await expect(page.getByTestId("filter-waiting-unpaid")).toHaveAttribute("aria-pressed", "true");
    await expect(col(page, "waiting").getByTestId("queue-number")).toHaveText(["C-004"]);
    await expect(col(page, "waiting").getByTestId("badge-unpaid")).toHaveText("Unpaid");
    for (const b of await page.getByTestId("today-board").getByRole("button").all()) {
      if (await b.isVisible()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    if (size !== "desktop") await page.getByTestId("board-tab-expected").click();
    await expected(page, "Abena").getByTestId("booked-next").click();
    await expect(sheet(page)).toHaveAccessibleName("Payment not received");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}
