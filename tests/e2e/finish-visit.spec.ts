import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Finish visit (docs/feature-specs/finish-visit.md): Medication is ticked from the signed note, Lab and Medication get
// their numbers, the follow-up is booked at a free time with the doctor, and "Lab & meds" Done waits until both are
// complete. Synthetic patients only.
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical", "clinical.write", "triage.record"];
const RECEPTION = ["patient.read", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const day = (n: number) => new Date(Date.now() + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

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
    department_id: null, assigned_membership_id: "m-doctor", ticket_date: day(0), pay_choice: "free", rx_note_id: "note-1",
    service: "consultation", service_label: "C-001" });
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "12:00" })) });
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the doctor finishes a visit: Lab and Medication numbers, and a follow-up booked at a free time", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-col-with_doctor").getByRole("button", { name: /^Terminer la visite/ }).click();
  const form = page.getByRole("form", { name: "Terminer la visite" });
  // The signed note has a prescription: Medication is ticked; no tests asked: Lab is not.
  await expect(form.getByTestId("end-pharmacy")).toBeChecked();
  await expect(form).toContainText("D'après la note signée");
  await expect(form.getByTestId("end-lab")).not.toBeChecked();
  await form.getByTestId("end-lab").check();
  await form.getByTestId("end-followup").check();
  await form.getByRole("button", { name: "Dans 2 semaines" }).click();
  const times = form.getByTestId("follow-up-times");
  await expect(times.getByRole("button", { name: "Sans heure : l'accueil réserve" })).toHaveAttribute("aria-pressed", "true");
  await times.getByRole("button", { name: "09:30" }).click();
  await form.getByLabel("Motif (pour l'accueil)").fill("Contrôle");
  await form.getByTestId("end-confirm").click();

  const at = new Date(`${day(14)}T09:30:00+01:00`).toISOString();
  expect(state.rpcCalls.find((c) => c.name === "finish_visit")!.body).toMatchObject({ p_visit_id: "v-1", p_lab: true,
    p_pharmacy: true, p_follow_up_on: day(14), p_follow_up_at: at, p_follow_up_note: "Contrôle" });
  expect(state.appointments).toMatchObject([{ appointment_type: "follow_up", membership_id: "m-doctor", starts_at: at,
    status: "booked" }]);

  const after = page.getByRole("region", { name: /Labo & médicaments/ });
  await expect(after.getByTestId("tag-lab")).toHaveText(/Labo L-001 : en cours/);
  await expect(after.getByTestId("tag-pharmacy")).toHaveText(/Médicaments P-001 : à donner/);
  await expect(after.getByTestId("after-done")).toBeDisabled();
  await expect(after).toContainText("Terminé dès que le laboratoire et les médicaments sont complets.");
});

test("without a time the follow-up waits for reception; reception presses Done once all is complete", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-col-with_doctor").getByRole("button", { name: /^Terminer la visite/ }).click();
  const form = page.getByRole("form", { name: "Terminer la visite" });
  await form.getByTestId("end-followup").check();
  await form.getByLabel("Date du suivi").fill(day(30));
  await expect(form.getByTestId("follow-up-times")).toBeVisible();
  await form.getByTestId("end-confirm").click();
  await expect(page.getByTestId("board-col-after").getByTestId("tag-pharmacy")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "finish_visit")!.body).toMatchObject({ p_follow_up_on: day(30), p_follow_up_at: null });
  expect(state.appointments).toEqual([]);
  expect(state.followUps).toMatchObject([{ due_on: day(30), appointment_id: null }]);

  // The pharmacy gives the medicine out; reception presses Done and the card leaves the board.
  state.visits[0]!.rx_given = true;
  state.permissions = RECEPTION;
  await page.reload();
  await expect(page.getByTestId("tag-pharmacy")).toHaveText(/Médicaments P-001 : donnés/);
  await page.getByRole("button", { name: "Terminé : ATANGANA Fictive" }).click();
  await expect(page.getByTestId("queue-card")).toHaveCount(0);
});
