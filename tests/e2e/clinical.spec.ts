import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { ticketAction } from "./today";

// Group 6: vital signs, allergies, medicines and medical history. Synthetic patients only.
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{
    id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female", date_of_birth: "1980-03-01",
    dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [],
  }];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "triage", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 2,
    with_name: "Aline Mbarga", department_id: null, assigned_membership_id: null });
}
const NURSE = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "triage.record",
  "clinical.read", "clinical.write", "clinical.sign"];
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the nurse records vital signs from the waiting room and sees high marks and BMI", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  Object.assign(state.visits[0]!, { status: "checked_in", called_at: null, with_name: null });
  await signIn(page, state);
  await page.goto("/today");
  // Taking vital signs is on the ticket's page; it never blocks the doctor (03.08-queue-fixes.md).
  await ticketAction(page, page.getByTestId("queue-card"), "vitals");
  const form = page.getByRole("form", { name: "Saisir les signes vitaux" });
  await expect(form).toContainText("ticket 7");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(form.getByRole("alert")).toHaveText("Saisissez au moins une mesure.");
  await form.getByLabel("Température (°C)").fill("38,4");
  await form.getByLabel("Pouls (/min)").fill("104");
  await form.getByLabel("Tension, chiffre du haut (mmHg)").fill("135");
  await form.getByLabel("Tension, chiffre du bas (mmHg)").fill("85");
  await form.getByLabel("Poids (kg)").fill("64,5");
  await form.getByLabel("Taille (cm)").fill("165");
  await form.getByLabel("Note (facultatif)").fill("Fièvre depuis hier");
  await form.getByRole("button", { name: "Enregistrer les mesures" }).click();
  // Saving does not move the patient; the measures are in their record.
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId("ticket-step")).toContainText("En attente");
  await page.goto("/patients/p-1?tab=medical");

  const set = page.getByTestId("vitals-set");
  await expect(set.getByTestId("vital-temperature")).toContainText("38,4");
  await expect(set.getByTestId("vital-temperature")).toContainText("Élevé");
  await expect(set.getByTestId("vital-pulse")).toContainText("Élevé");
  await expect(set.getByTestId("vital-bp")).toContainText("135/85");
  await expect(set.getByTestId("vital-bp")).not.toContainText("Élevé");
  await expect(set.getByTestId("vital-bmi")).toContainText("23,7");
  expect(state.rpcCalls.find((c) => c.name === "record_vital_signs")!.body).toMatchObject({
    p_visit_id: "v-1", p_measures: { temperature: 38.4, pulse: 104, systolic: 135, diastolic: 85, weight: 64.5, height: 165 },
    p_note: "Fièvre depuis hier",
  });

  await set.getByRole("button", { name: "Saisie erronée" }).click();
  await set.getByLabel("Quelle était l'erreur ?").fill("Thermomètre mal placé");
  await set.getByRole("button", { name: "Marquer comme erronée" }).click();
  await expect(set).toContainText("Saisie erronée : Thermomètre mal placé");
  await expect(set.getByText("Élevé")).toHaveCount(0);
});

test("allergies, medicines and history are kept up to date", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=medical");
  const card = page.getByTestId("clinical-card");
  await expect(card).toContainText("Pas encore demandé");
  await card.getByRole("button", { name: "Aucune allergie connue" }).click();
  await expect(card.getByTestId("no-known-allergies")).toContainText("confirmé par Aline Mbarga");

  await card.getByRole("button", { name: "Ajouter une allergie" }).click();
  const allergy = card.getByRole("form", { name: "Ajouter une allergie" });
  await allergy.getByLabel("Allergique à").fill("Pénicilline");
  await allergy.getByLabel("Réaction (facultatif)").fill("Urticaire");
  await allergy.getByLabel("Gravité").selectOption("severe");
  await allergy.getByRole("button", { name: "Ajouter" }).click();
  await expect(card.getByTestId("item-allergy")).toContainText("Pénicilline · Médicament · Urticaire");
  await expect(card.getByTestId("item-allergy")).toContainText("Grave");
  await expect(card.getByTestId("no-known-allergies")).toHaveCount(0);

  await card.getByRole("button", { name: "Ajouter un médicament" }).click();
  const med = card.getByRole("form", { name: "Ajouter un médicament" });
  await med.getByLabel("Médicament").fill("Metformine 500 mg");
  await med.getByLabel("Comment il est pris (facultatif)").fill("2 fois par jour");
  await med.getByRole("button", { name: "Ajouter" }).click();
  await expect(card.getByTestId("item-medication")).toContainText("En cours");
  await card.getByTestId("item-medication").getByRole("button", { name: "Modifier" }).click();
  await card.getByTestId("item-medication").getByLabel("Statut").selectOption("stopped");
  await card.getByTestId("item-medication").getByRole("button", { name: "Enregistrer" }).click();
  await expect(card.getByTestId("item-medication")).toContainText("Arrêté");

  await card.getByRole("button", { name: "Ajouter une maladie" }).click();
  const illness = card.getByRole("form", { name: "Ajouter une maladie" });
  await illness.getByLabel("Maladie").fill("Diabète de type 2");
  await illness.getByLabel("Année (facultatif)").fill("2019");
  await illness.getByRole("button", { name: "Ajouter" }).click();
  await expect(card.getByTestId("item-condition")).toContainText("Diabète de type 2 · maladie · 2019");

  await card.getByTestId("item-condition").getByRole("button", { name: "Retirer" }).click();
  await card.getByLabel("Pourquoi le retirer ?").fill("Mauvais patient");
  await card.getByTestId("item-condition").getByRole("button", { name: "Retirer" }).click();
  await expect(card.getByTestId("item-condition")).toHaveCount(0);
  await expect(card).toContainText("Aucun antécédent enregistré.");
  expect(state.rpcCalls.find((c) => c.name === "remove_background_item")!.body).toMatchObject({ p_reason: "Mauvais patient" });
  expect(state.rpcCalls.filter((c) => c.name === "get_patient_clinical")).toHaveLength(1);
});

test("reception does not see the clinical information or the vital signs button", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByText("NGO TESTA Hélène")).toBeVisible();
  await expect(page.getByRole("link", { name: "Signes vitaux" })).toHaveCount(0);
  await page.goto("/patients/p-1");
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByTestId("clinical-card")).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "get_patient_clinical")).toBe(false);
});
