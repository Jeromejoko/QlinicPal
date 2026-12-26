import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// UX restructure PR 7: the patient file's tabs and actions, per role. Synthetic patients and medicines only.
const DOCTOR = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "visit.close_clinical",
  "appointment.manage", "triage.record", "clinical.read", "clinical.write", "clinical.sign", "prescription.create", "lab.request",
  "lab.result.read"];
const CASHIER = ["patient.read", "invoice.read", "invoice.create", "payment.record"];
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "appointment.manage"];

function seed(state: MockState, permissions: string[], open = false) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: "+237670000001", created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  if (open) {
    state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "in_care",
      waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3,
      with_name: "Dr Daniel", department_id: null, assigned_membership_id: null });
  }
  state.patientPrescriptions = { "p-1": [{ note_id: "n-1", visit_id: "v-0", version: 2, amended: true, signed_at: "2026-11-20T09:30:00Z",
    doctor_name: "Dr Daniel", facility_name: "Centre Espoir", timezone: "Africa/Douala", ticket_number: 4, ticket_date: "2026-11-20",
    medicines: [{ medicine: "Amoxicilline", strength: "500 mg", form: "capsule", dose: "1 gélule", route: "oral", frequency: "3 fois par jour",
      duration_days: 7, quantity: "21", instructions: null }], review_in_days: null,
    dispensing: [{ state: "partial", given: 10 }] }] };
}

async function open(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("profile-number")).toHaveText("ESP-000001");
}
const tabs = (page: Page) => page.getByRole("navigation", { name: "Dossier du patient" }).getByRole("link");

test("a doctor: five tabs, and the actions open the patient's current visit", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR, true);
  await open(page, state);
  await expect(tabs(page)).toHaveText(["Résumé", "Détails", "Visites", "Laboratoire", "Ordonnances"]);
  await expect(tabs(page).first()).toHaveAttribute("aria-current", "page");
  const actions = page.getByTestId("patient-actions").getByRole("link");
  await expect(actions).toHaveText(["Prendre rendez-vous", "Demander un examen", "Prescrire"]);
  await expect(actions.nth(1)).toHaveAttribute("href", "/visits/v-1/notes");

  // Prescriptions: loaded when the tab is opened (written to the access list), never before.
  expect(state.rpcCalls.some((c) => c.name === "list_patient_prescriptions")).toBe(false);
  await tabs(page).filter({ hasText: "Ordonnances" }).click();
  await expect(page).toHaveURL(/\/patients\/p-1\?tab=prescriptions$/);
  const rx = page.getByTestId("patient-prescription");
  await expect(rx).toHaveCount(1);
  await expect(rx).toContainText("Amoxicilline 500 mg, gélule");
  // 11.01: where the medicine stands at the pharmacy.
  await expect(rx).toContainText("Donné en partie");
  await expect(rx).toContainText("Dr Daniel · Centre Espoir");
  await expect(rx).toContainText("Modifiée");
  await expect(rx.getByRole("link", { name: "Imprimer" })).toHaveAttribute("href", "/visits/v-0/notes/n-1/prescription");
  // UAT-37: the identity cards are on the Details tab.
  await expect(page.getByRole("heading", { name: "Identité" })).toHaveCount(0);

  await page.getByTestId("patient-actions").getByRole("link", { name: "Prescrire" }).click();
  await expect(page).toHaveURL(/\/visits\/v-1\/notes$/);
});

test("without an open visit, Prescribe asks to check the patient in first", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await open(page, state);
  await page.getByTestId("patient-actions").getByRole("button", { name: "Prescrire" }).click();
  await expect(page.getByRole("status")).toHaveText("Ce patient n'a pas de visite en cours. Enregistrez d'abord son arrivée.");
  await expect(page.getByRole("heading", { name: "Enregistrer l'arrivée du patient" })).toBeVisible();
});

test("a cashier: Billing tab instead of the clinical ones; New bill goes on the open visit", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER, true);
  await open(page, state);
  await expect(tabs(page)).toHaveText(["Résumé", "Détails", "Visites", "Facturation"]);
  await expect(page.getByTestId("patient-actions").getByRole("link")).toHaveText(["Nouvelle facture"]);
  await expect(page.getByTestId("patient-actions").getByRole("link", { name: "Nouvelle facture" }))
    .toHaveAttribute("href", "/finance/invoices/visits/v-1");
  await tabs(page).filter({ hasText: "Facturation" }).click();
  await expect(page.getByTestId("patient-billing")).toContainText("Reste dû");
  expect(state.rpcCalls.some((c) => c.name === "list_patient_prescriptions")).toBe(false);
});

test("reception: Overview, Details and Visits only, and only Book appointment", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await open(page, state);
  await expect(tabs(page)).toHaveText(["Résumé", "Détails", "Visites"]);
  await expect(page.getByTestId("patient-actions").getByRole("link")).toHaveText(["Prendre rendez-vous"]);
  // A tab the person may not see falls back to the Overview.
  await page.goto("/patients/p-1?tab=prescriptions");
  await expect(tabs(page).first()).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("patient-prescriptions")).toHaveCount(0);
});
