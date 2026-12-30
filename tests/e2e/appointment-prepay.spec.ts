import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { continueUnpaid, ticketAction } from "./today";

// Paying a future appointment early (docs/feature-specs/appointment-prepay.md): Take payment on the calendar card,
// the Paid tag, Cancel with Refund or Keep as credit, and the Booked card preselected on the day. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const CASHIER = [...RECEPTION, "invoice.read", "payment.record"];
const ADMIN = [...RECEPTION, "invoice.read", "invoice.bill_later"];

/** A local date in Douala (UTC+1), n days from today. */
// TD-297: a fixed clinic morning for the browser and the mock alike, whatever time the tests run.
const NOW_MS = CLINIC_MORNING_MS;
const day = (n: number) => new Date(NOW_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

function seed(state: MockState, permissions: string[], startsAt = at(day(2), "10:00"), over: Partial<MockState["appointments"][number]> = {}) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.checkInServices = { consultation: "svc-1" };
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "00:00", end: "23:59" })) });
  state.patients = [["ACHU", "Kevin"], ["MBALLA", "Fictive"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  state.appointments = [{ id: "a-1", patient_id: "p-1", membership_id: "m-doctor", starts_at: startsAt,
    ends_at: new Date(new Date(startsAt).getTime() + 30 * 60_000).toISOString(), appointment_type: "consultation", note: null,
    status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1, ...over }];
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

async function openAppointment(page: Page, date: string) {
  await page.goto(`/appointments?date=${date}`);
  await page.getByTestId("grid-appointment").click();
  return page.getByTestId("appointment-panel");
}

test("the cashier takes the payment of a later appointment: a Paid tag on the calendar, no Take payment twice", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  const panel = await openAppointment(page, day(2));
  await expect(panel.getByTestId("appt-open-in-queue")).toHaveCount(0);
  await panel.getByTestId("appt-take-payment").click();
  const dialog = page.getByTestId("prepay-dialog");
  await expect(dialog.getByTestId("prepay-amount")).toContainText("5");
  // The cashier cannot invoice.
  await expect(dialog.getByTestId("prepay-choice-invoiced")).toBeDisabled();
  await dialog.getByTestId("prepay-choice-paid").click();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await dialog.getByRole("button", { name: /Enregistrer/ }).click();
  await expect(page.getByText("Paiement enregistré.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "set_appointment_payment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_choice: "paid", p_method: "cash" });
  await expect(page.getByTestId("grid-paid")).toHaveText("Payé");

  await page.getByTestId("grid-appointment").click();
  await expect(panel.getByTestId("appt-payment")).toContainText("Payé");
  await expect(panel.getByTestId("appt-take-payment")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Déplacer" })).toBeVisible();
});

test("reception stores Invoiced to an insurer; the receptionist alone cannot take money", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  const panel = await openAppointment(page, day(2));
  await panel.getByTestId("appt-take-payment").click();
  const dialog = page.getByTestId("prepay-dialog");
  await expect(dialog.getByTestId("prepay-choice-paid")).toBeDisabled();
  await expect(dialog.getByTestId("prepay-choice-paid")).toContainText("Demandez au caissier");
  await dialog.getByTestId("prepay-choice-invoiced").click();
  await dialog.getByLabel("Qui paie").selectOption("insurer");
  await dialog.getByLabel("Nom de l'assureur").fill("Assurance Fictive");
  await dialog.getByRole("button", { name: "Mettre sur facture" }).click();
  await expect(page.getByText("Paiement enregistré.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "set_appointment_payment")!.body)
    .toMatchObject({ p_choice: "invoiced", p_payer_kind: "insurer", p_payer_name: "Assurance Fictive" });
  await page.getByTestId("grid-appointment").click();
  await expect(panel.getByTestId("appt-payment")).toContainText("Facturé à Assurance Fictive");
  await expect(panel.getByTestId("appt-take-payment")).toHaveText("Modifier le paiement");
});

test("cancelling a paid appointment asks Refund or Keep as credit", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION, at(day(2), "10:00"), { pay_choice: "paid", paid_minor: 5000, money: "held" });
  await signIn(page, state);
  const panel = await openAppointment(page, day(2));
  await panel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
  const cancel = page.getByRole("form", { name: "Annuler le rendez-vous" });
  await expect(cancel).toContainText("Annuler ce rendez-vous ?");
  await expect(cancel.getByTestId("cancel-money")).toContainText("Rembourser ou garder en avoir ?");
  // No choice yet: the button waits.
  await expect(cancel.getByRole("button", { name: "Annuler le rendez-vous" })).toBeDisabled();
  await cancel.getByTestId("cancel-money-credit").check();
  await cancel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
  await expect(page.getByText("Rendez-vous annulé. L'argent est gardé en avoir pour le patient.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "cancel_appointment")!.body).toMatchObject({ p_money: "credit" });
  expect(state.appointments[0]).toMatchObject({ status: "cancelled", money: "credit" });
});

test("cancel with Refund sends a request to Finance", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION, at(day(3), "09:00"), { pay_choice: "paid", paid_minor: 5000, money: "held" });
  await signIn(page, state);
  const panel = await openAppointment(page, day(3));
  await panel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
  const cancel = page.getByRole("form", { name: "Annuler le rendez-vous" });
  await cancel.getByTestId("cancel-money-refund").check();
  await cancel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
  await expect(page.getByText("Une demande de remboursement a été envoyée en Finance.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "cancel_appointment")!.body).toMatchObject({ p_money: "refund" });
});

test("on the day, a paid appointment is checked in with one tap: never asked to pay, never charged twice", async ({ page }) => {
  const state = freshState();
  const soon = new Date(NOW_MS + 30 * 60_000).toISOString();
  seed(state, RECEPTION, soon, { pay_choice: "paid", paid_minor: 5000, money: "held" });
  await signIn(page, state);
  // The calendar card on the day: Open in queue, no Take payment.
  const panel = await openAppointment(page, day(0));
  await expect(panel.getByTestId("appt-open-in-queue")).toBeVisible();
  await expect(panel.getByTestId("appt-take-payment")).toHaveCount(0);

  await page.goto("/today");
  const booked = page.getByTestId("board-col-expected").getByTestId("booked-card");
  await booked.getByTestId("booked-next").click();
  // Already paid: straight to Waiting, and nothing is said about it (ADR 0019).
  const achu = page.getByTestId("board-col-waiting").getByTestId("queue-card").filter({ hasText: "Achu Kevin" });
  await expect(achu).toBeVisible();
  await expect(achu.getByTestId("badge-unpaid")).toHaveCount(0);
  await expect(page.getByTestId("check-in-sheet")).toHaveCount(0);
  // Nothing to pay was sent: the server uses the money paid in advance (a receptionist cannot take money).
  expect(state.rpcCalls.find((c) => c.name === "check_in_visit")!.body).toMatchObject({ p_target: { appointment_id: "a-1" }, p_settle: null });
  expect(state.rpcCalls.some((c) => c.name === "record_payment_decision")).toBe(false);
});

test("on the day, a stored Free is no decision: it is asked of an approver at check-in; a smaller credit is not used", async ({ page }) => {
  const state = freshState();
  const soon = new Date(NOW_MS + 30 * 60_000).toISOString();
  seed(state, RECEPTION, soon, { pay_choice: "free" });
  // MBALLA has a credit from a cancelled paid appointment and is booked today too.
  state.appointments.push(
    { id: "a-2", patient_id: "p-2", membership_id: "m-doctor", starts_at: at(day(-3), "10:00"), ends_at: at(day(-3), "10:30"),
      appointment_type: "consultation", note: null, status: "cancelled", cancel_reason: "patient_request", visit_id: null,
      reschedule_count: 0, row_version: 2, pay_choice: "paid", paid_minor: 3000, money: "credit" },
    { id: "a-3", patient_id: "p-2", membership_id: "m-doctor", starts_at: soon, ends_at: soon, appointment_type: "consultation",
      note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
  await signIn(page, state);
  await page.goto("/today");
  // A credit smaller than the fee is not used: the whole amount is asked for.
  await page.getByTestId("booked-card").filter({ hasText: "Mballa" }).getByTestId("booked-next").click();
  await expect(page.getByTestId("check-in-sheet").getByTestId("sheet-due")).toHaveText(/^5\s000\sFCFA/);
  await continueUnpaid(page, "Payer plus tard");
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card").filter({ hasText: "Mballa" }).getByTestId("badge-unpaid")).toBeVisible();
  // The stored Free is not a decision either: Free needs a reason and an approver, and checks the patient in.
  await ticketAction(page, page.getByTestId("booked-card").filter({ hasText: "Achu" }), "gate");
  const achu = page.getByTestId("board-col-waiting").getByTestId("queue-card").filter({ hasText: "Achu" });
  const gate = page.getByTestId("gate-dialog");
  await gate.getByTestId("gate-free").click();
  await gate.getByTestId("gate-reason").fill("Geste commercial");
  await gate.getByTestId("gate-approver").selectOption("44444444-4444-4444-8444-444444444444");
  await gate.getByTestId("gate-confirm").click();
  await expect(achu.getByTestId("gate-badge")).toHaveText("Gratuité demandée");
  expect(state.rpcCalls.find((c) => c.name === "check_in_visit" && c.body.p_settle)!.body).toMatchObject({ p_settle: { how: "unpaid" } });
  expect(state.rpcCalls.filter((c) => c.name === "check_in_visit").at(-1)!.body).toMatchObject({ p_settle: { how: "free",
    note: "Geste commercial" } });
});
