import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { ticketAction } from "./today";

// Group 3: walk-in, check-in, queue, assignment, visit steps. Synthetic patients only.
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = ["Ngo Testa", "Mballa", "Ébodé"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: i === 1 ? "Paul" : "Hélène",
    sex: i === 1 ? "male" : "female", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null,
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
}
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign"];
const NURSE = [...RECEPTION, "triage.record"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("reception checks a patient in from the record and sees them in the waiting room", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.departments = [{ id: "d-1", facility_id: "f-1", name: "Pédiatrie", archived_at: null, row_version: 1 }];
  // Two doctors can be booked here; the ticket still names a doctor only once the patient is with them (03.08c).
  state.clinicians.push({ membership_id: "m-doctor-2", full_name: "Dr Eto Fictif", roles: ["doctor"] });
  const week = [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, start: "08:00", end: "17:00" }));
  state.schedules = ["m-doctor", "m-doctor-2"].map((m) => ({ membership_id: m, slot_minutes: 20, blocks: week, row_version: 1, time_off: [] }));
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await page.getByRole("button", { name: "Enregistrer l'arrivée" }).click();
  await page.getByLabel("Motif de venue").selectOption("follow_up");
  await page.getByRole("radio", { name: "Directement le médecin" }).check();
  await page.getByLabel("Service").selectOption("d-1");
  await page.getByLabel("Infirmier(ère) ou médecin").selectOption("m-doctor");
  await page.getByRole("button", { name: "Enregistrer et donner un ticket" }).click();

  await expect(page.getByRole("status")).toHaveText("Arrivée enregistrée. Donnez au patient son numéro de ticket.");
  await expect(page.getByTestId("active-visit")).toContainText("Ticket 1 · attend le médecin · Clinique Espoir");
  expect(state.rpcCalls.find((c) => c.name === "check_in_patient")!.body).toMatchObject({
    p_organization_id: ORG_ID, p_facility_id: "f-1", p_patient_id: "p-1", p_visit_type: "follow_up", p_priority: "normal",
    p_waiting_for: "doctor", p_department_id: "d-1", p_assigned_membership_id: "m-doctor",
  });
  await expect(page.getByRole("button", { name: "Enregistrer l'arrivée" })).toHaveCount(0);

  // The main button is now the visit's ticket.
  await expect(page.getByTestId("patient-open-visit")).toHaveAttribute("href", /^\/today\/tickets\//);
  await page.goto("/today");
  // Checked in, the patient stops at To pay; a follow-up is on the same board, its visit type on the ticket.
  const payment = page.getByRole("region", { name: /^À payer/ });
  await expect(payment.getByTestId("card-name")).toHaveText("Ngo Testa Hélène");
  await expect(payment.getByTestId("card-meta")).toHaveText("Suivi · Dr Daniel");
  // Reception here takes no money.
  await expect(payment.getByTestId("queue-card").getByTestId("card-waiting")).toHaveText("En attente de paiement");
});

test("an emergency is always urgent and goes to the top of the queue", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/p-2");
  await page.getByRole("button", { name: "Enregistrer l'arrivée" }).click();
  await page.getByRole("button", { name: "Enregistrer et donner un ticket" }).click();
  await expect(page.getByTestId("active-visit")).toBeVisible();
  await page.goto("/patients/p-3");
  await page.getByRole("button", { name: "Enregistrer l'arrivée" }).click();
  await page.getByLabel("Motif de venue").selectOption("emergency");
  await expect(page.getByRole("checkbox", { name: /Urgent/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Urgent/ })).toBeDisabled();
  await page.getByRole("button", { name: "Enregistrer et donner un ticket" }).click();
  await expect(page.getByTestId("active-visit")).toContainText("Urgent");
  expect(state.rpcCalls.filter((c) => c.name === "check_in_patient").at(-1)!.body).toMatchObject({ p_priority: "urgent", p_visit_type: "emergency" });

  await page.goto("/today");
  // Both checked in from the record wait at To pay: the urgent one is first, with its Urgent badge.
  const cards = page.getByTestId("board-col-payment").getByTestId("queue-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Ébodé Hélène");
  await expect(cards.first().getByTestId("badge-urgent")).toBeVisible();
  await expect(cards.last()).toContainText("Mballa Paul");
});

test("the nurse takes vitals without moving anyone; a patient who left is removed with a reason", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  const now = new Date(CLINIC_MORNING_MS).toISOString();
  state.visits = [
    { id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in", waiting_for: "doctor",
      checked_in_at: now, called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: null },
    { id: "v-2", patient_id: "p-2", ticket_number: 2, visit_type: "consultation", priority: "normal", status: "checked_in", waiting_for: "doctor",
      checked_in_at: now, called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: null },
  ];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Aujourd'hui", exact: true }).click();

  const waiting = page.getByRole("region", { name: /^En attente/ });
  const card = (name: string) => page.getByTestId("queue-card").filter({ hasText: name });
  // No doctor chosen yet: only the visit type.
  await expect(card("Ngo Testa Hélène").getByTestId("card-meta")).toHaveText("Consultation");
  // Vital signs are optional and never move the patient; they are taken from the ticket's page.
  await ticketAction(page, card("Ngo Testa Hélène"), "vitals");
  const form = page.getByTestId("vitals-dialog");
  await form.getByLabel("Température (°C)").fill("37");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId("ticket-sheet")).toContainText("Constantes ✓");
  await page.getByRole("link", { name: "← Aujourd'hui" }).click();
  await expect(waiting).toContainText("Ngo Testa Hélène");

  // "Left before being seen" is on the ticket's page.
  await ticketAction(page, card("Mballa Paul"), "left");
  const left = page.getByTestId("left-dialog");
  await left.getByTestId("choice-left_before_seen").click();
  await expect(waiting.getByTestId("queue-card").filter({ hasText: "Mballa" })).toHaveCount(0);
  await expect(page.getByTestId("board-count-done")).toHaveText("1");
  expect(state.rpcCalls.find((c) => c.name === "patient_left")!.body).toMatchObject({ p_visit_id: "v-2", p_reason: "left_before_seen" });
});

test("if a colleague moved the patient first, the board refreshes and says so", async ({ page }) => {
  const state = freshState();
  seed(state, [...NURSE, "visit.close_clinical"]);
  state.visits = [{ id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: null }];
  await signIn(page, state);
  await page.goto("/today");
  // No doctor on the visit: Start asks which doctor.
  const card = page.getByTestId("queue-card");
  await card.getByTestId("card-main").click();
  const doctor = page.getByTestId("call-in-dialog").getByTestId("call-in-doctor");
  await expect(doctor).toBeVisible();
  state.visits[0]!.row_version = 5; // a colleague acted on another screen
  await doctor.click();
  // The move fails: the card stays where it was and a toast says why.
  await expect(page.getByTestId("board-toast")).toContainText("Un collègue a mis à jour ce patient");
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card")).toHaveCount(1);
});

test("people without visit access see Today without the board", async ({ page }) => {
  const state = freshState();
  seed(state, ["staff.manage"]);
  await signIn(page, state);
  await expect(page.getByTestId("today-no-board")).toBeVisible();
  await expect(page.getByTestId("today-board")).toHaveCount(0);
  await expect(page.getByTestId("today-backlog")).toHaveCount(0);
});

test("after registering, reception can check the new patient in straight away", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = RECEPTION;
  await signIn(page, state);
  await page.goto("/patients/new");
  await page.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await page.getByLabel("Prénoms").fill("Hélène");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await page.getByRole("link", { name: "Enregistrer l'arrivée maintenant" }).click();
  await expect(page.getByRole("heading", { name: "Enregistrer l'arrivée du patient" })).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer et donner un ticket" }).click();
  await expect(page.getByTestId("active-visit")).toContainText("Ticket 1");
  await expect(page).toHaveURL(/\/patients\/p-1$/);
});
