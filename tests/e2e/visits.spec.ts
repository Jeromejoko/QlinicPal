import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";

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
  // Two doctors can be booked here, so the card names the assigned one.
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
  const doctorColumn = page.getByRole("region", { name: /Attente médecin/ });
  await expect(doctorColumn).toContainText("NGO TESTA Hélène");
  await expect(doctorColumn).toContainText("Pédiatrie");
  await expect(doctorColumn.getByTestId("doctor-chip")).toHaveText("Dr Daniel");
  // A follow-up is not a consultation: its type shows.
  await expect(doctorColumn).toContainText("Contrôle / suivi");
  // Reception cannot take a patient to the doctor: the button is there, greyed out.
  await expect(doctorColumn.getByTestId("flow-next")).toHaveText("Appeler");
  await expect(doctorColumn.getByTestId("flow-next")).toBeDisabled();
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
  const nurseColumn = page.getByRole("region", { name: /Attente infirmier/ });
  await expect(nurseColumn.locator("a")).toHaveText(["ÉBODÉ Hélène", "MBALLA Paul"]);
});

test("the nurse calls, sends to the doctor; a patient who left is removed with a reason", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  const now = new Date().toISOString();
  state.visits = [
    { id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in", waiting_for: "triage",
      checked_in_at: now, called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: null },
    { id: "v-2", patient_id: "p-2", ticket_number: 2, visit_type: "consultation", priority: "normal", status: "checked_in", waiting_for: "triage",
      checked_in_at: now, called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: null },
  ];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "File d'attente", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Salle d'attente" })).toBeVisible();

  const nurseColumn = page.getByRole("region", { name: /Attente infirmier/ });
  const card = (name: string) => page.getByTestId("queue-card").filter({ hasText: name });
  // One doctor at the site: no doctor chip; a consultation: no visit type.
  await expect(page.getByTestId("doctor-chip")).toHaveCount(0);
  await expect(card("NGO TESTA Hélène")).not.toContainText("Consultation");
  // "Next: Doctor": no vital signs yet, so the check asks for them; saving them moves the patient on.
  await card("NGO TESTA Hélène").getByRole("button", { name: /^Suivant : Médecin/ }).click();
  const gate = page.getByTestId("gate-dialog");
  await expect(gate.getByTestId("gate-missing")).toHaveText("Aucun signe vital enregistré");
  await gate.getByRole("button", { name: "Prendre les signes vitaux" }).click();
  await gate.getByLabel("Température (°C)").fill("37");
  await gate.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(gate).toHaveCount(0);
  await expect(page.getByRole("region", { name: /Attente médecin/ })).toContainText("NGO TESTA Hélène");
  expect(state.rpcCalls.filter((c) => c.name === "advance_visit").map((c) => [c.body.p_visit_id, c.body.p_skip_vitals]))
    .toEqual([["v-1", false]]);

  // "Patient left" is in the card's "⋯" menu.
  await card("MBALLA Paul").getByRole("button", { name: "Autres actions pour MBALLA Paul" }).click();
  await page.getByRole("menuitem", { name: "Patient parti" }).click();
  await page.getByLabel("Motif").selectOption("left_without_being_seen");
  await page.getByRole("button", { name: "Retirer de la file" }).click();
  await expect(nurseColumn).toContainText("Personne en attente.");
  expect(state.rpcCalls.at(-1)!.body).toMatchObject({ p_action: "cancel", p_cancel_reason: "left_without_being_seen" });
});

test("if a colleague moved the patient first, the queue refreshes and says so", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  state.visits = [{ id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "triage", checked_in_at: new Date().toISOString(), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: null }];
  await signIn(page, state);
  await page.goto("/visits");
  await expect(page.getByRole("region", { name: /Attente infirmier/ })).toContainText("NGO TESTA Hélène");
  state.clinical["p-1"] = { vitals: [{ id: "vs-1", visit_id: "v-1", struck_at: null }], items: [], no_known_allergies: null } as unknown as
    MockState["clinical"][string];
  await page.reload();
  await expect(page.getByRole("button", { name: /^Suivant : Médecin/ })).toBeEnabled();
  state.visits[0]!.row_version = 5; // a colleague acted on another screen
  await page.getByRole("button", { name: /^Suivant : Médecin/ }).click();
  await expect(page.getByRole("status")).toContainText("Un collègue a mis à jour ce patient");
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
