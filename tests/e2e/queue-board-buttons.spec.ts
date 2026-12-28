import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { openTicket, ticketAction } from "./today";

// Queue board buttons (docs/feature-specs/queue-board-buttons.md, 03.08c-queue-simplify.md, 03.08d-payment-gate-and-boards.md):
// one button per ticket (Start, Finish), the rest on its page; missing vital signs never block; the desk, the nurse
// or the doctor start a patient; Reschedule, Cancel (with a reason) and Did not come from an expected patient. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const NURSE = ["patient.read", "queue.manage", "triage.record"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];

const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
// TD-297: a fixed clinic morning for the browser and the mock alike, so that an appointment "in 30 minutes" is still
// today whatever time the tests run.
const NOW_MS = CLINIC_MORNING_MS;
const ago = (minutes: number) => new Date(NOW_MS - minutes * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(NOW_MS + minutes * 60_000).toISOString();
/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(NOW_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

/** ACHU is booked in 30 minutes with Dr Daniel; BELLO was booked 40 minutes ago and has not come; MBALLA is waiting. */
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  // The clinic bills here (a price list is in use): the cards show their payment tag.
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.patients = [["ACHU", "Kevin"], ["MBALLA", "Fictive"], ["BELLO", "Fictif"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  const booked = (id: string, patient: string, startsAt: string) => ({ id, patient_id: patient, membership_id: "m-doctor",
    starts_at: startsAt, ends_at: new Date(new Date(startsAt).getTime() + 20 * 60_000).toISOString(), appointment_type: "consultation",
    note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
  state.appointments = [booked("a-1", "p-1", inMinutes(30)), booked("a-3", "p-3", ago(40))];
  state.visits.push({ id: "v-2", patient_id: "p-2", ticket_number: 2, visit_type: "consultation", priority: "normal",
    status: "checked_in", waiting_for: "doctor", checked_in_at: ago(20), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: siteDay(NOW_MS), pay_choice: "waived", waiver: "approved", service_label: "C-001" });
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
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
const booked = (page: Page, name: string) => page.getByTestId("booked-card").filter({ hasText: name });

test("reception starts a patient without vital signs: they never block", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/today");
  const mballa = card(page, "Mballa");
  await expect(mballa.getByTestId("queue-number")).toHaveText("C-001");
  // A visit from before the payment gate shows no gate badge.
  await expect(mballa.getByTestId("gate-badge")).toHaveCount(0);
  // Reception may not record vital signs: the ticket's page says they are due, and has no button for them.
  await openTicket(page, mballa);
  await expect(page.getByTestId("ticket-sheet")).toContainText("Constantes à prendre");
  await expect(page.getByTestId("ticket-vitals")).toHaveCount(0);
  await expect(page.getByTestId("ticket-assign")).toHaveText("Envoyer vers un service");
  await page.goBack();

  // The one button: Start.
  await expect(card(page, "Mballa").getByTestId("card-main")).toHaveText("Commencer");
  await card(page, "Mballa").getByTestId("card-main").click();
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  // The ticket stays C-001 with the doctor, and the doctor's name shows.
  await expect(col(page, "with_doctor").getByTestId("queue-number")).toHaveText("C-001");
  await expect(card(page, "Mballa")).toContainText("Dr Daniel");
  expect(state.rpcCalls.filter((c) => c.name === "move_visit_to").at(-1)!.body)
    .toMatchObject({ p_visit_id: "v-2", p_to: "with_doctor", p_doctor_membership_id: "m-doctor" });
});

test("the nurse takes the vital signs from the ticket's page, then starts; only the doctor finishes the consultation", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/today");
  const mballa = card(page, "Mballa");
  await ticketAction(page, mballa, "vitals");
  const form = page.getByTestId("vitals-dialog");
  await form.getByLabel("Température (°C)").fill("37");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  // Still on the ticket's page: its main button starts the consultation.
  await expect(page.getByTestId("ticket-sheet")).toContainText("Constantes ✓");
  await page.getByTestId("card-main").click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  // No Finish for a nurse.
  await expect(card(page, "Mballa").getByTestId("card-main")).toHaveCount(0);
  // Back one step is on the ticket's page; consultation notes are not, for a nurse.
  await openTicket(page, card(page, "Mballa"));
  await expect(page.getByTestId("ticket-back")).toBeVisible();
  await expect(page.getByTestId("ticket-notes")).toHaveCount(0);
});

test("the doctor: Start, then the consultation notes on the ticket's page, and Finish", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/today");
  await card(page, "Mballa").getByTestId("card-main").click();
  const mballa = card(page, "Mballa");
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  await ticketAction(page, mballa, "notes");
  await expect(page).toHaveURL(/\/visits\/v-2\/notes\?start=consultation$/);
  await page.goto("/today");
  await expect(card(page, "Mballa").getByTestId("card-main")).toHaveText("Terminer");
  await card(page, "Mballa").getByTestId("card-main").click();
  await expect(page.getByTestId("close-dialog")).toBeVisible();
  await expect(page.getByTestId("close-dialog").getByTestId("close-outcome")).toBeVisible();
});

test("an expected ticket's page: Reschedule moves it to another day", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/today");
  const achu = booked(page, "Achu");
  // Not yet its time: no "Did not come".
  await openTicket(page, achu);
  await expect(page.getByTestId("ticket-actions").getByRole("button")).toHaveText(["Enregistrement d'urgence", "Reporter", "Annuler le rendez-vous"]);
  await page.getByRole("button", { name: "Reporter" }).click();
  const dialog = page.getByTestId("booked-appointment-dialog");
  const move = dialog.getByRole("form", { name: "Déplacer à un autre moment" });
  await move.getByLabel("Jour").fill(day(2));
  await move.getByRole("button", { name: "10:00" }).click();
  await move.getByRole("button", { name: "Déplacer à 10:00 avec Dr Daniel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/today$/);
  await expect(booked(page, "Achu")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "reschedule_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_starts_at: at(day(2), "10:00"), p_row_version: 1 });
  expect(state.appointments.find((a) => a.id === "a-1")!.reschedule_count).toBe(1);
});

test("Cancel needs a reason, and Other needs a note; Did not come only once the time is past", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/today");
  await ticketAction(page, booked(page, "Achu"), "cancel-appointment");
  const dialog = page.getByTestId("booked-appointment-dialog");
  const form = dialog.getByRole("form", { name: "Annuler le rendez-vous" });
  await form.getByLabel("Motif").selectOption("other");
  const confirm = form.getByRole("button", { name: "Annuler le rendez-vous" });
  await expect(confirm).toBeDisabled();
  await expect(form).toContainText("Écrivez une courte note pour « Autre ».");
  await form.getByTestId("cancel-note").fill("Voyage imprévu");
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/today$/);
  await expect(booked(page, "Achu")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "cancel_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_reason: "other", p_note: "Voyage imprévu" });

  // BELLO's time is past: Did not come, after a confirmation.
  const bello = booked(page, "Bello");
  await ticketAction(page, bello, "no-show");
  const absent = page.getByTestId("no-show-confirm");
  await expect(absent).toContainText("Marquer Bello Fictif comme absent ?");
  await absent.getByTestId("no-show-yes").click();
  await expect(booked(page, "Bello")).toHaveCount(0);
  expect(state.appointments.find((a) => a.id === "a-3")!.status).toBe("no_show");
});

test("the board waits for its texts: no raw key while they download, Try again if the download failed", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  // The queue texts (03.08) are a file of their own; after the reload, its first download fails as if the connection
  // dropped.
  let blocked = 0;
  await page.route(/\/assets\/queue\.fr-[\w-]+\.js$/, (route) => (blocked++ === 0 ? route.abort("internetdisconnected") : route.continue()));
  await page.goto("/today");
  const failed = page.getByTestId("area-texts-failed");
  // Under a full parallel run the failed download can take longer than the default wait to show.
  await expect(failed).toContainText("Cet écran n'a pas pu être téléchargé", { timeout: 15_000 });
  await expect(page.getByTestId("queue-card")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("board.");
  await failed.getByRole("button", { name: "Réessayer" }).click();
  await expect(card(page, "Mballa").getByTestId("queue-number")).toHaveText("C-001");
  await expect(page.locator("main")).not.toContainText(/\b(board|waivers|error)\.[A-Za-z_]+/);
  expect(blocked).toBe(2);
});
