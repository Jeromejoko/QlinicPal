import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Finish visit (docs/feature-specs/finish-visit.md, 03.08d-payment-gate-and-boards.md): Close consultation sends the
// visit to Done at once, the ticket stays C-001, and a follow-up is booked at a free time with the doctor, or waits in
// the Follow-up backlog with only a day. Synthetic patients only.
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];
const RECEPTION = ["patient.read", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const ago = (minutes: number) => new Date(CLINIC_MORNING_MS - minutes * 60_000).toISOString();
const day = (n: number) => new Date(CLINIC_MORNING_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.appointments = [];
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "ATANGANA", given_names: "Fictive", sex: "female",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal",
    status: "in_care", waiting_for: "doctor", checked_in_at: ago(30), called_at: ago(10), row_version: 2, with_name: "Daniel Owona",
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: day(0), rx_note_id: "note-1",
    service: "consultation", service_label: "C-001" });
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "12:00" })) });
}

/** The doctor's main button on the With doctor card: Close consultation. */
async function closeConsultation(page: Page) {
  await page.getByTestId("board-col-with_doctor").getByTestId("queue-card").getByTestId("card-main").click();
  return page.getByTestId("close-dialog");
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

test("Close consultation with a follow-up at a free time: Done at once, the ticket stays C-001, the appointment is booked", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  const form = await closeConsultation(page);
  await expect(form).toContainText("Clôturer la consultation de Atangana Fictive");
  await form.getByTestId("close-follow-up").check();
  await form.getByRole("button", { name: "Dans 2 semaines" }).click();
  const times = form.getByTestId("follow-up-times");
  await expect(times.getByRole("button", { name: "Sans heure : l'accueil réserve" })).toHaveAttribute("aria-pressed", "true");
  await times.getByRole("button", { name: "09:30" }).click();
  await form.getByLabel("Motif (pour l'accueil)").fill("Contrôle");
  await form.getByTestId("close-confirm").click();
  await expect(form).toHaveCount(0);

  const at = new Date(`${day(14)}T09:30:00+01:00`).toISOString();
  expect(state.rpcCalls.find((c) => c.name === "close_consultation")!.body).toMatchObject({ p_visit_id: "v-1", p_lab: null,
    p_follow_up: { on: day(14), at, note: "Contrôle" } });
  expect(state.appointments).toMatchObject([{ appointment_type: "follow_up", membership_id: "m-doctor", starts_at: at,
    status: "booked" }]);
  const done = page.getByTestId("board-col-done").getByTestId("queue-card");
  await expect(done.getByTestId("queue-number")).toHaveText("C-001");
  expect(state.visits[0]!.left_queue_at).toBeTruthy();
});

test("a follow-up with a day but no time waits in the Follow-up backlog for reception", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  const form = await closeConsultation(page);
  await form.getByTestId("close-follow-up").check();
  await form.getByLabel("Date du suivi").fill(day(30));
  await expect(form.getByTestId("follow-up-times")).toBeVisible();
  await form.getByTestId("close-confirm").click();
  await expect(form).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "close_consultation")!.body).toMatchObject({ p_follow_up: { on: day(30), at: null } });
  expect(state.appointments).toEqual([]);
  expect(state.followUps).toMatchObject([{ due_on: day(30), appointment_id: null }]);

  state.permissions = RECEPTION;
  await page.reload();
  await page.getByTestId("queue-tab-follow_up").click();
  await page.getByTestId("queue-view-backlog").click();
  await expect(page.getByTestId("backlog-follow_up").getByTestId("backlog-item")).toContainText("Atangana Fictive");
});
