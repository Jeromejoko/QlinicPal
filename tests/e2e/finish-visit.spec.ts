import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Finish visit (docs/feature-specs/finish-visit.md, 03.08-queue-fixes.md): "Send on" picks Pharmacy from the signed
// note, the ticket stays C-001 after the doctor, the follow-up is booked at a free time with the doctor, and the card
// leaves the board on its own once the medicine is given (03.08c-queue-simplify.md). Synthetic patients only.
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];
const RECEPTION = ["patient.read", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const ago = (minutes: number) => new Date(CLINIC_MORNING_MS - minutes * 60_000).toISOString();
const day = (n: number) => new Date(CLINIC_MORNING_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.payment_timing = "after_visit";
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

/** The card's "…" → Move to… → a column (the new board has no main button: 03.08c-queue-simplify.md). */
async function moveTo(page: Page, column: string, to: string) {
  await page.getByTestId(`board-col-${column}`).getByTestId("queue-card").getByTestId("card-menu").click();
  await page.getByTestId("menu-move-to").click();
  await page.getByTestId("move-to-dialog").getByTestId(`move-to-${to}`).click();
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

test("the doctor sends on to the Pharmacy: the ticket stays C-001, and a follow-up is booked at a free time", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  await moveTo(page, "with_doctor", "after");
  const form = page.getByTestId("end-dialog");
  await expect(form).toContainText("Orienter · ATANGANA Fictive");
  // The signed note has a prescription: Pharmacy is picked; no tests asked: Lab is off.
  await expect(form.getByTestId("stop-pharmacy")).toBeChecked();
  await expect(form.getByTestId("stop-lab")).toBeDisabled();
  await expect(form).toContainText("Aucun examen demandé");
  await form.getByTestId("end-followup").check();
  await form.getByRole("button", { name: "Dans 2 semaines" }).click();
  const times = form.getByTestId("follow-up-times");
  await expect(times.getByRole("button", { name: "Sans heure : l'accueil réserve" })).toHaveAttribute("aria-pressed", "true");
  await times.getByRole("button", { name: "09:30" }).click();
  await form.getByLabel("Motif (pour l'accueil)").fill("Contrôle");
  await form.getByTestId("end-confirm").click();

  const at = new Date(`${day(14)}T09:30:00+01:00`).toISOString();
  expect(state.rpcCalls.find((c) => c.name === "send_visit_on")!.body).toMatchObject({ p_visit_id: "v-1", p_next_stop: "pharmacy",
    p_follow_up_on: day(14), p_follow_up_at: at, p_follow_up_note: "Contrôle" });
  expect(state.appointments).toMatchObject([{ appointment_type: "follow_up", membership_id: "m-doctor", starts_at: at,
    status: "booked" }]);

  const after = page.getByTestId("board-col-after").getByTestId("queue-card");
  await expect(after.getByTestId("queue-number")).toHaveText("C-001");
  await expect(after.getByTestId("tag-pharmacy")).toHaveText("Pharmacie");
  // The medicine is not given yet: moving the card to Done is refused, it snaps back with a toast.
  await moveTo(page, "after", "done");
  await expect(page.getByTestId("board-toast")).toContainText("Atangana Fictive non déplacé");
  await expect(page.getByTestId("board-col-after").getByTestId("queue-card")).toHaveCount(1);
  expect(state.visits[0]!.left_queue_at ?? null).toBeNull();
  // The Pharmacy tag opens the prescription at the pharmacy.
  await after.getByTestId("tag-pharmacy").click();
  await expect(page).toHaveURL(/\/pharmacy\?tab=queue&note=note-1$/);
});

test("without a time the follow-up waits for reception; the card leaves on its own once the medicine is given", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  await moveTo(page, "with_doctor", "after");
  const form = page.getByTestId("end-dialog");
  await form.getByTestId("end-followup").check();
  await form.getByLabel("Date du suivi").fill(day(30));
  await expect(form.getByTestId("follow-up-times")).toBeVisible();
  await form.getByTestId("end-confirm").click();
  await expect(page.getByTestId("board-col-after").getByTestId("tag-pharmacy")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "send_visit_on")!.body).toMatchObject({ p_follow_up_on: day(30), p_follow_up_at: null });
  expect(state.appointments).toEqual([]);
  expect(state.followUps).toMatchObject([{ due_on: day(30), appointment_id: null }]);

  // The pharmacy gives the medicine out and nothing is due: the card goes to Done by itself.
  state.visits[0]!.rx_given = true;
  state.permissions = RECEPTION;
  await page.reload();
  await expect(page.getByTestId("board-col-after").getByTestId("queue-card")).toHaveCount(0);
  await expect(page.getByTestId("done-toggle")).toContainText("(1)");
  expect(state.visits[0]!.left_reason).toBe("finished");
});
