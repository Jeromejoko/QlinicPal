import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue board buttons (docs/feature-specs/queue-board-buttons.md, 03.08-queue-fixes.md, 03.08c-queue-simplify.md): no
// main button on a ticket, moves by "⋯" (or a drag); the vitals tag never blocks; the desk, the nurse or the doctor send a
// patient in; Send on with the doctor; Reschedule, Cancel (with a reason) and Did not come from an expected patient. Synthetic patients only.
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
  state.org.payment_timing = "after_visit";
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

/** Move to… from the card's menu (03.08c: cards have no main button; moves are by the menu or a drag). */
async function moveTo(page: Page, name: string, column: string) {
  await card(page, name).getByTestId("card-menu").click();
  await page.getByTestId("menu-move-to").click();
  await page.getByTestId("move-to-dialog").getByTestId(`move-to-${column}`).click();
}

test("reception sends a patient in to the doctor without vitals: the vitals tag never blocks", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  const mballa = card(page, "Mballa");
  await expect(mballa.getByTestId("queue-number")).toHaveText("C-001");
  await expect(mballa.getByTestId("pay-chip")).toHaveText("Exonéré");
  // No main button on the ticket any more.
  await expect(mballa.getByTestId("call-in")).toHaveCount(0);
  // Reception may not record vitals: the tag opens the patient's vital signs instead of the form.
  await expect(mballa.locator("button[data-testid=tag-vitals]")).toHaveText("Constantes à prendre");
  await mballa.getByTestId("tag-vitals").click();
  await expect(page).toHaveURL(/\/patients\/p-2#vitals$/);
  await page.goBack();
  // "Send to service" is in the "⋯" menu while waiting.
  await card(page, "Mballa").getByRole("button", { name: "Autres actions pour Mballa Fictive" }).click();
  await expect(page.getByRole("menuitem", { name: "Envoyer vers un service" })).toBeVisible();
  await page.keyboard.press("Escape");

  await moveTo(page, "Mballa", "with_doctor");
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  await expect(page.getByTestId("send-anyway-dialog")).toHaveCount(0);
  // The ticket stays C-001 with the doctor, and only there the doctor's name shows.
  await expect(col(page, "with_doctor").getByTestId("queue-number")).toHaveText("C-001");
  await expect(card(page, "Mballa").getByTestId("card-meta")).toContainText("Dr Daniel");
  expect(state.rpcCalls.filter((c) => c.name === "move_visit_to").at(-1)!.body)
    .toMatchObject({ p_visit_id: "v-2", p_to: "with_doctor", p_doctor_membership_id: "m-doctor", p_via: "menu" });
});

test("the nurse takes the vitals from the Vitals due tag, then sends in; with the doctor the nurse may send on", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/visits");
  const mballa = card(page, "Mballa");
  await expect(mballa.getByTestId("card-meta")).not.toContainText("Dr");
  await mballa.getByTestId("tag-vitals").click();
  const form = page.getByTestId("vitals-dialog");
  await form.getByLabel("Température (°C)").fill("37");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(mballa.getByTestId("tag-vitals")).toHaveText("Constantes ✓");
  await moveTo(page, "Mballa", "with_doctor");
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  // From With doctor on, no vitals tag.
  await expect(card(page, "Mballa").getByTestId("tag-vitals")).toHaveCount(0);
  // Every card has the menu (03.08b-queue-moves.md), but no consultation notes for a nurse.
  await card(page, "Mballa").getByTestId("card-menu").click();
  await expect(page.getByTestId("menu-move-back")).toBeVisible();
  await expect(page.getByTestId("menu-notes")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // With the doctor → After consultation: the nurse may send on.
  await moveTo(page, "Mballa", "after");
  await expect(page.getByTestId("end-dialog")).toBeVisible();
});

test("the doctor: Move to With doctor, then the consultation notes in the card menu and Send on", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  await moveTo(page, "Mballa", "with_doctor");
  const mballa = card(page, "Mballa");
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  await expect(mballa.getByTestId("send-on")).toHaveCount(0);
  await expect(mballa.getByTestId("in-room")).toHaveCount(0);
  await mballa.getByTestId("card-menu").click();
  await page.getByTestId("menu-notes").click();
  await expect(page).toHaveURL(/\/visits\/v-2\/notes\?start=consultation$/);
  await page.goBack();
  await moveTo(page, "Mballa", "after");
  await expect(page.getByTestId("end-dialog")).toBeVisible();
  await expect(page.getByTestId("end-dialog").getByTestId("stop-done")).toBeChecked();
});

test("a booked card's menu: Reschedule moves it to another day", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  const achu = booked(page, "Achu");
  // Not yet its time: no "Did not come".
  await achu.getByRole("button", { name: "Autres actions pour Achu Kevin" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Paiement", "Reporter", "Annuler le rendez-vous"]);
  await page.getByRole("menuitem", { name: "Reporter" }).click();
  const dialog = page.getByTestId("booked-appointment-dialog");
  const move = dialog.getByRole("form", { name: "Déplacer à un autre moment" });
  await move.getByLabel("Jour").fill(day(2));
  await move.getByRole("button", { name: "10:00" }).click();
  await move.getByRole("button", { name: "Déplacer à 10:00 avec Dr Daniel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(booked(page, "Achu")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "reschedule_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_starts_at: at(day(2), "10:00"), p_row_version: 1 });
  expect(state.appointments.find((a) => a.id === "a-1")!.reschedule_count).toBe(1);
});

test("Cancel needs a reason, and Other needs a note; Did not come only once the time is past", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  await booked(page, "Achu").getByRole("button", { name: "Autres actions pour Achu Kevin" }).click();
  await page.getByRole("menuitem", { name: "Annuler le rendez-vous" }).click();
  const dialog = page.getByTestId("booked-appointment-dialog");
  const form = dialog.getByRole("form", { name: "Annuler le rendez-vous" });
  await form.getByLabel("Motif").selectOption("other");
  const confirm = form.getByRole("button", { name: "Annuler le rendez-vous" });
  await expect(confirm).toBeDisabled();
  await expect(form).toContainText("Écrivez une courte note pour « Autre ».");
  await form.getByTestId("cancel-note").fill("Voyage imprévu");
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(booked(page, "Achu")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "cancel_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_reason: "other", p_note: "Voyage imprévu" });

  // BELLO's time is past: Did not come, after a confirmation.
  const bello = booked(page, "Bello");
  await bello.getByRole("button", { name: "Autres actions pour Bello Fictif" }).click();
  await page.getByRole("menuitem", { name: "N'est pas venu" }).click();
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
  await page.goto("/visits");
  const failed = page.getByTestId("area-texts-failed");
  await expect(failed).toContainText("Cet écran n'a pas pu être téléchargé");
  await expect(page.getByTestId("queue-card")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("board.");
  await failed.getByRole("button", { name: "Réessayer" }).click();
  await expect(card(page, "Mballa").getByTestId("queue-number")).toHaveText("C-001");
  await expect(page.locator("main")).not.toContainText(/\b(board|waivers|error)\.[A-Za-z_]+/);
  expect(blocked).toBe(2);
});
