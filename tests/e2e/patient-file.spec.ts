import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Screen standard, phase 4: the patient's page, per role: visits, what stands beside them, and the links to the rest. Synthetic patients and medicines only.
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
const links = (page: Page) => page.getByTestId("patient-links").getByRole("link");
const pastVisit = (state: MockState) => {
  state.visits.push({ id: "v-0", patient_id: "p-1", ticket_number: 4, visit_type: "consultation", priority: "normal", status: "clinically_closed",
    waiting_for: "doctor", checked_in_at: "2026-11-20T08:00:00.000Z", ticket_date: "2026-11-20", called_at: null, closed_at: "2026-11-20T10:00:00.000Z",
    outcome: "home", row_version: 5, with_name: "Dr Daniel", department_id: null, assigned_membership_id: "m-doctor" });
  state.notes.push({ id: "n-1", visit_id: "v-0", kind: "consultation", mine: true, author_name: "Dr Daniel", current_version: 1, row_version: 2, draft: null,
    amend_reason: null, versions: [{ version: 1, signed_at: "2026-11-20T09:30:00Z", signed_by_name: "Dr Daniel", reason: null,
      content: { complaint: "Fièvre", diagnoses: [{ code: null, label: "Paludisme simple", certainty: "confirmed" }],
        prescription: [{ medicine: "Artéméther" }] } }] } as unknown as MockState["notes"][number]);
};

test("a doctor: one line per visit, allergies and medicines beside, and Open visit as the main button", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR, true);
  pastVisit(state);
  state.clinical["p-1"] = { vitals: [], no_known_allergies: null, items: [
    { id: "i-1", kind: "allergy", label: "Pénicilline", detail: null, year: null, status: null, allergy_type: "drug", severity: null, row_version: 1 },
    { id: "i-2", kind: "medication", label: "Metformine 500 mg", detail: null, year: null, status: "active", allergy_type: null, severity: null, row_version: 1 }] };
  await open(page, state);
  await expect(page.getByTestId("patient-open-visit")).toHaveAttribute("href", "/visits/v-1/notes");
  await expect(page.getByRole("button", { name: "Enregistrer l'arrivée" })).toHaveCount(0);
  await expect(page.getByTestId("side-allergies")).toContainText("Pénicilline");
  await expect(page.getByTestId("side-medicines")).toContainText("Metformine 500 mg");
  await expect(links(page)).toHaveText(["Tous les résultats", "Toutes les ordonnances", "Antécédents médicaux", "Informations personnelles"]);

  const rows = page.getByTestId("past-visit");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Aujourd'hui");
  await expect(rows.first().getByTestId("visit-line")).toHaveCount(0);
  await expect(rows.nth(1)).toContainText("Consultation, Dr Daniel");
  await expect(rows.nth(1).getByTestId("visit-line")).toHaveText("Paludisme simple. 1 médicament prescrit.");
  await rows.nth(1).getByRole("button").first().click();
  await expect(rows.nth(1).getByTestId("visit-more")).toContainText("Retour à domicile");
  await expect(rows.nth(1).getByRole("link", { name: "Ordonnance" })).toHaveAttribute("href", "/visits/v-0/notes/n-1/prescription");

  // An allergy changed here keeps the visits' lines.
  await page.getByRole("button", { name: "Modifier · Allergies" }).click();
  const dialog = page.getByTestId("allergies-dialog");
  await dialog.getByRole("button", { name: "Ajouter une allergie" }).click();
  await dialog.getByLabel("Allergique à").fill("Arachide");
  await dialog.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByTestId("side-allergies")).toContainText("Arachide");
  await page.keyboard.press("Escape");
  await expect(rows.nth(1).getByTestId("visit-line")).toHaveText("Paludisme simple. 1 médicament prescrit.");

  // Prescriptions: read when opened (written to the access list), never before.
  expect(state.rpcCalls.some((c) => c.name === "list_patient_prescriptions")).toBe(false);
  await links(page).filter({ hasText: "Toutes les ordonnances" }).click();
  await expect(page).toHaveURL(/\/patients\/p-1\?tab=prescriptions$/);
  await expect(page.getByTestId("allergy-banner")).toContainText("Pénicilline");
  const rx = page.getByTestId("patient-prescription");
  await expect(rx).toHaveCount(1);
  await expect(rx).toContainText("Amoxicilline 500 mg, gélule");
  // 11.01: where the medicine stands at the pharmacy.
  await expect(rx).toContainText("Donné en partie");
  await expect(rx).toContainText("Modifiée");
  await expect(rx.getByRole("link", { name: "Imprimer" })).toHaveAttribute("href", "/visits/v-0/notes/n-1/prescription");
  await page.getByRole("link", { name: "← NGO TESTA Hélène" }).click();
  await expect(page.getByTestId("visit-history")).toBeVisible();
});

test("a database older than the app: the visits show without their line", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  pastVisit(state);
  state.oldPharmacy = true;
  await open(page, state);
  await expect(page.getByTestId("past-visit")).toContainText("Consultation, Dr Daniel");
  await expect(page.getByTestId("side-allergies")).toBeVisible();
  await expect(page.getByTestId("visit-line")).toHaveCount(0);
});

test("a cashier: nothing medical, Bills with New bill on the open visit", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER, true);
  pastVisit(state);
  await open(page, state);
  await expect(links(page)).toHaveText(["Informations personnelles", "Factures"]);
  await expect(page.getByTestId("past-visit").nth(1)).toContainText("Consultation, Dr Daniel");
  await expect(page.getByRole("main")).not.toContainText("Paludisme");
  await expect(page.getByTestId("side-allergies")).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "get_patient_clinical")).toBe(false);
  await links(page).filter({ hasText: "Factures" }).click();
  await expect(page.getByRole("link", { name: "Nouvelle facture" })).toHaveAttribute("href", "/finance/invoices/visits/v-1");
  await expect(page.getByTestId("patient-billing")).toContainText("Reste dû");
  expect(state.rpcCalls.some((c) => c.name === "list_patient_prescriptions")).toBe(false);
});

test("reception: Check in is the one main button, Book a link; no medical part, also by its address", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await open(page, state);
  await expect(links(page)).toHaveText(["Informations personnelles"]);
  await expect(page.getByTestId("patient-book")).toHaveText("Rendez-vous");
  await expect(page.getByTestId("side-appointment")).toContainText("Aucun prévu");
  await page.getByTestId("side-appointment").getByRole("link", { name: "Tous les rendez-vous" }).click();
  await expect(page.getByTestId("patient-appointments")).toBeVisible();
  // A part the person may not see gives the page itself.
  for (const tab of ["prescriptions", "medical", "lab", "billing"]) {
    await page.goto(`/patients/p-1?tab=${tab}`);
    await expect(page.getByTestId("visit-history")).toBeVisible();
  }
  await expect(page.getByTestId("patient-prescriptions")).toHaveCount(0);
  await page.getByTestId("page-action").getByRole("button", { name: "Enregistrer l'arrivée" }).click();
  await expect(page.getByRole("heading", { name: "Enregistrer l'arrivée du patient" })).toBeVisible();
});

test("on a phone, the allergies come before the visits and nothing is wider than the screen", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  pastVisit(state);
  await page.setViewportSize({ width: 375, height: 800 });
  await open(page, state);
  const y = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
  await expect(page.getByTestId("visit-line")).toBeVisible();
  expect(await y("side-allergies")).toBeLessThan(await y("visit-history"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
