import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue board buttons (docs/feature-specs/queue-board-buttons.md): one main button per card plus "⋯"; the vitals tag;
// Send to doctor for the desk, the nurse or the doctor, asking once when vitals are missing; Reschedule, Cancel (with a
// reason) and Did not come from a booked card. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const NURSE = ["patient.read", "queue.manage", "triage.record"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];

const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(Date.now() + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

/** ACHU is booked in 30 minutes with Dr Daniel; BELLO was booked 40 minutes ago and has not come; MBALLA is waiting. */
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.payment_timing = "after_visit";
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
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: siteDay(Date.now()), pay_choice: "free" });
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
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
const booked = (page: Page, name: string) => page.getByTestId("booked-card").filter({ hasText: name });

test("reception sends a patient to the doctor without vitals after one question", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  const mballa = card(page, "MBALLA");
  await expect(mballa.getByTestId("tag-vitals")).toHaveText("Signes vitaux non pris");
  // Reception may not record vitals: no "Do vitals" button, and the dialog offers only Back and Send anyway.
  await expect(mballa.getByTestId("board-vitals")).toHaveCount(0);
  await mballa.getByTestId("flow-next").click();
  const ask = page.getByTestId("send-anyway-dialog");
  await expect(ask).toContainText("Signes vitaux non pris. Envoyer quand même ?");
  await expect(ask.getByTestId("send-vitals-first")).toHaveCount(0);
  await ask.getByRole("button", { name: "Retour" }).click();
  await expect(col(page, "waiting")).toContainText("MBALLA Fictive");
  expect(state.rpcCalls.some((c) => c.name === "start_visit")).toBe(false);

  await mballa.getByTestId("flow-next").click();
  await page.getByTestId("send-anyway").click();
  await expect(col(page, "with_doctor")).toContainText("MBALLA Fictive");
  expect(state.rpcCalls.filter((c) => c.name === "start_visit").at(-1)!.body).toMatchObject({ p_visit_id: "v-2", has_vitals: false });
  // "Assign" is now "Send to service", in the "⋯" menu.
  await card(page, "MBALLA").getByRole("button", { name: "Autres actions pour MBALLA Fictive" }).click();
  await expect(page.getByRole("menuitem", { name: "Envoyer vers un service" })).toBeVisible();
});

test("the nurse does the vitals from the question; the tag turns green with the time and Send asks nothing", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/visits");
  const mballa = card(page, "MBALLA");
  await expect(mballa.getByTestId("flow-next")).toHaveText("Envoyer au médecin");
  await mballa.getByTestId("flow-next").click();
  await page.getByTestId("send-vitals-first").click();
  const form = page.getByRole("form", { name: "Saisir les signes vitaux" });
  await form.getByLabel("Température (°C)").fill("37");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(mballa.getByTestId("tag-vitals")).toHaveText(/^Signes vitaux ✓ \d\d:\d\d$/);
  await mballa.getByTestId("flow-next").click();
  await expect(col(page, "with_doctor")).toContainText("MBALLA Fictive");
  await expect(page.getByTestId("send-anyway-dialog")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "start_visit").at(-1)!.body).toMatchObject({ has_vitals: true });
  // With the doctor, the nurse cannot finish a consultation.
  await expect(card(page, "MBALLA").getByTestId("flow-next")).toHaveCount(0);
});

test("the doctor: Send to doctor, then Finish visit and the consultation link on the card", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  await card(page, "MBALLA").getByTestId("flow-next").click();
  await page.getByTestId("send-anyway").click();
  const mballa = card(page, "MBALLA");
  await expect(mballa.getByTestId("flow-next")).toHaveText("Terminer la visite");
  await expect(mballa.getByRole("link", { name: "Consultation" })).toHaveAttribute("href", "/visits/v-2/notes?start=consultation");
  await mballa.getByTestId("flow-next").click();
  await expect(page.getByTestId("end-dialog")).toBeVisible();
});

test("a booked card's menu: Reschedule moves it to another day", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  const achu = booked(page, "ACHU");
  // Not yet its time: no "Did not come".
  await achu.getByRole("button", { name: "Autres actions pour ACHU Kevin" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Reporter", "Annuler le rendez-vous"]);
  await page.getByRole("menuitem", { name: "Reporter" }).click();
  const dialog = page.getByTestId("booked-appointment-dialog");
  const move = dialog.getByRole("form", { name: "Déplacer à un autre moment" });
  await move.getByLabel("Jour").fill(day(2));
  await move.getByRole("button", { name: "10:00" }).click();
  await move.getByRole("button", { name: "Déplacer à 10:00 avec Dr Daniel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(booked(page, "ACHU")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "reschedule_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_starts_at: at(day(2), "10:00"), p_row_version: 1 });
  expect(state.appointments.find((a) => a.id === "a-1")!.reschedule_count).toBe(1);
});

test("Cancel needs a reason, and Other needs a note; Did not come only once the time is past", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  await booked(page, "ACHU").getByRole("button", { name: "Autres actions pour ACHU Kevin" }).click();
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
  await expect(booked(page, "ACHU")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "cancel_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-1", p_reason: "other", p_note: "Voyage imprévu" });

  // BELLO's time is past: Did not come, after a confirmation.
  const bello = booked(page, "BELLO");
  await bello.getByRole("button", { name: "Autres actions pour BELLO Fictif" }).click();
  await page.getByRole("menuitem", { name: "N'est pas venu" }).click();
  await expect(bello.getByTestId("no-show-confirm")).toContainText("Marquer BELLO Fictif comme absent ?");
  await bello.getByTestId("no-show-yes").click();
  await expect(booked(page, "BELLO")).toHaveCount(0);
  expect(state.appointments.find((a) => a.id === "a-3")!.status).toBe("no_show");
});
