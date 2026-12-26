import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";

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

  await page.getByRole("link", { name: "Ouvrir la salle d'attente" }).click();
  const doctorColumn = page.getByRole("region", { name: /^Arrivés/ });
  // The ticket's rows: code and position, name in Title Case, "F · 36 ans", tags, and Call in (UAT-21).
  await expect(doctorColumn.getByTestId("card-name")).toHaveText("Ngo Testa Hélène");
  await expect(doctorColumn.getByTestId("card-meta")).toHaveText(/^F · \d+ ans$/);
  await expect(doctorColumn.getByTestId("queue-position")).toHaveText("1");
  await expect(doctorColumn.getByTestId("queue-card").getByTestId("card-main")).toHaveText("Faire entrer");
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

  await page.goto("/visits");
  // Both checked in from the record wait in the same column: the urgent one is 1st in line.
  const cards = page.getByTestId("queue-card");
  await expect(cards).toHaveCount(2);
  const ebode = cards.filter({ hasText: "Ébodé Hélène" });
  const mballa = cards.filter({ hasText: "Mballa Paul" });
  await expect(ebode.getByTestId("queue-position")).toHaveText("1");
  await expect(mballa.getByTestId("queue-position")).toHaveText("2");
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
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "File d'attente", exact: true }).click();

  const waiting = page.getByRole("region", { name: /^Arrivés/ });
  const card = (name: string) => page.getByTestId("queue-card").filter({ hasText: name });
  // Waiting for the doctor: the meta has no doctor.
  await expect(card("Ngo Testa Hélène").getByTestId("card-meta")).toHaveText(/^F · \d+ ans$/);
  await expect(card("Ngo Testa Hélène").getByTestId("tag-vitals")).toHaveText("Constantes à prendre");
  // Vitals are optional and never move the patient.
  await card("Ngo Testa Hélène").getByTestId("tag-vitals").click();
  const form = page.getByTestId("vitals-dialog");
  await form.getByLabel("Température (°C)").fill("37");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(form).toHaveCount(0);
  await expect(waiting).toContainText("Ngo Testa Hélène");
  await expect(card("Ngo Testa Hélène").getByTestId("tag-vitals")).toHaveText("Constantes ✓");

  // "Patient left" is in the card's "⋯" menu; from Waiting the only reason is "left before being seen".
  await card("Mballa Paul").getByRole("button", { name: "Autres actions pour Mballa Paul" }).click();
  await page.getByRole("menuitem", { name: "Le patient est parti" }).click();
  const left = page.getByTestId("left-dialog");
  await expect(left.getByTestId("choice-finished")).toHaveCount(0);
  await left.getByTestId("choice-left_before_seen").click();
  await expect(waiting.getByTestId("queue-card").filter({ hasText: "Mballa" })).toHaveCount(0);
  await expect(page.getByTestId("done-toggle")).toContainText("(1)");
  expect(state.rpcCalls.at(-1)).toMatchObject({ name: "patient_left", body: { p_visit_id: "v-2", p_reason: "left_before_seen" } });
});

test("if a colleague moved the patient first, the board refreshes and says so", async ({ page }) => {
  const state = freshState();
  seed(state, [...NURSE, "visit.close_clinical"]);
  state.visits = [{ id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: null }];
  await signIn(page, state);
  await page.goto("/visits");
  // No doctor on the visit: Move to With doctor asks which doctor.
  const card = page.getByTestId("queue-card");
  await card.getByTestId("card-menu").click();
  await page.getByTestId("menu-move-to").click();
  await page.getByTestId("move-to-dialog").getByTestId("move-to-with_doctor").click();
  const doctor = page.getByTestId("call-in-dialog").getByTestId("call-in-doctor");
  await expect(doctor).toBeVisible();
  state.visits[0]!.row_version = 5; // a colleague acted on another screen
  await doctor.click();
  // The move fails: the card stays where it was and a toast says why.
  await expect(page.getByTestId("board-toast")).toContainText("Un collègue a mis à jour ce patient");
  await expect(page.getByTestId("board-col-checked_in").getByTestId("queue-card")).toHaveCount(1);
});

test("people without visit access do not see the waiting room", async ({ page }) => {
  const state = freshState();
  seed(state, ["staff.manage"]);
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "File d'attente", exact: true })).toHaveCount(0);
  await page.goto("/visits");
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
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
