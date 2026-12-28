import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 10: chronic disease monitoring (05.15). Synthetic patients only.
const DAY = 86_400_000;
const ago = (days: number) => new Date(CLINIC_MORNING_MS - days * DAY).toISOString();

function vitals(id: string, days: number, systolic: number, diastolic: number, glucose: number | null, weight: number) {
  return { id, visit_id: "v-old", ticket_number: 3, ticket_date: ago(days).slice(0, 10), facility_name: "Kintsugi", recorded_at: ago(days),
    recorded_by_name: "Nadia Nurse", temperature: null, pulse: null, respiratory_rate: null, systolic, diastolic, spo2: null, weight,
    height: null, glucose, pain: null, note: null, struck_at: null, struck_reason: null, can_strike: false };
}

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [
    { id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female", date_of_birth: "1970-03-01",
      dob_is_estimated: false, phone_primary: "+237 699 00 00 01", created_at: ago(400), status: "active", ids: [] },
    { id: "p-2", patient_number: "ESP-000002", family_name: "Fotso", given_names: "Jean", sex: "male", date_of_birth: "1962-06-10",
      dob_is_estimated: false, phone_primary: "+237 677 00 00 02", created_at: ago(400), status: "active", ids: [] },
  ];
  state.visits.push({ id: "v-old", patient_id: "p-1", ticket_number: 3, visit_type: "consultation", priority: "normal", status: "closed",
    waiting_for: "doctor", checked_in_at: ago(60), called_at: ago(60), row_version: 5, with_name: "Dr Paul Essomba", department_id: null,
    assigned_membership_id: null, ticket_date: ago(60).slice(0, 10) });
  state.notes.push({ id: "n-old", visit_id: "v-old", kind: "consultation", author_name: "Dr Paul Essomba", mine: false, status: "signed",
    late_entry: false, started_at: ago(60), current_version: 1, row_version: 2, draft: null, amend_reason: null,
    versions: [{ version: 1, signed_at: ago(60), signed_by_name: "Dr Paul Essomba", amendment_reason: null, content: {
      complaint: "Céphalées", history: "", examination: "", assessment: "", plan: "",
      diagnoses: [{ code: "I10", label: "Hypertension essentielle (primitive)", certainty: "confirmed" },
                  { code: null, label: "Surpoids", certainty: "provisional" }],
      prescriptions: [], advice: "", review_in_days: null, requests: [], referral: null, certificates: [] } }] });
  state.clinical["p-1"] = { no_known_allergies: null, items: [],
    vitals: [vitals("vs-3", 1, 156, 98, 6.8, 81.5), vitals("vs-2", 30, 148, 92, 7.4, 82), vitals("vs-1", 60, 162, 100, 8.1, 83.2)] };
  // Jean Fotso: enrolled 50 days ago, review every 30 days, no visit since: overdue.
  state.clinical["p-2"] = { no_known_allergies: null, items: [], vitals: [], chronic: [{ id: "ce-2", programme: "diabetes", other_name: null,
    systolic_max: null, diastolic_max: null, glucose_max: 7, review_every_days: 30, enrolled_at: ago(50), ended_at: null, end_reason: null,
    row_version: 1 }] };
}
const NURSE = ["patient.read", "queue.manage", "visit.assign", "triage.record", "clinical.read", "clinical.write", "clinical.sign"];
const DOCTOR = [...NURSE, "visit.close_clinical", "prescription.create"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the doctor follows a patient for high blood pressure; the card shows targets, due date, trends and past diagnoses", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=medical");
  const card = page.getByTestId("clinical-card");
  const chronic = card.getByTestId("chronic");
  await expect(chronic).toContainText("Pas suivi pour une maladie chronique.");

  // Past diagnoses from the signed consultation (main one first).
  const dx = card.getByTestId("past-diagnoses");
  await expect(dx.getByRole("listitem").first()).toContainText("I10 Hypertension essentielle (primitive)");
  await expect(dx.getByRole("listitem").nth(1)).toContainText("Surpoids · provisoire");

  // Trends: three charts, no target yet.
  const trends = card.getByTestId("trends");
  await expect(trends.getByTestId("trend-bp")).toBeVisible();
  await expect(trends.getByTestId("trend-glucose")).toBeVisible();
  await expect(trends.getByTestId("trend-weight")).toBeVisible();
  await expect(trends.getByTestId("target-systolic")).toHaveCount(0);

  await chronic.getByRole("button", { name: "Suivre une maladie chronique" }).click();
  await expect(chronic.getByLabel("Cible : systolique au plus (mmHg)")).toHaveValue("140");
  await chronic.getByLabel("Cible : diastolique au plus (mmHg)").fill("");
  await chronic.getByRole("button", { name: "Commencer le suivi" }).click();
  await expect(chronic.getByRole("alert")).toContainText("Vérifiez les cibles");
  await chronic.getByLabel("Cible : diastolique au plus (mmHg)").fill("90");
  await chronic.getByRole("button", { name: "Commencer le suivi" }).click();

  const row = chronic.getByTestId("chronic-followup");
  await expect(row).toContainText("Hypertension artérielle · cible 140/90 · à revoir tous les 30 jours");
  await expect(row).toContainText("Aucune visite depuis l'inscription · prochaine visite le");
  await expect(row.getByTestId("chronic-latest-bp")).toHaveText("Dernière tension 156/98 · au-dessus de la cible");
  expect(state.rpcCalls.filter((c) => c.name === "enrol_chronic").at(-1)!.body).toMatchObject({ p_programme: "hypertension",
    p_other_name: null, p_targets: { systolic_max: 140, diastolic_max: 90 }, p_review_every_days: 30 });
  await expect(trends.getByTestId("target-systolic")).toBeVisible();
  await expect(trends.getByTestId("target-diastolic")).toBeVisible();

  // The same values as a table.
  await trends.getByRole("button", { name: "Voir en tableau" }).click();
  await expect(trends.getByTestId("trend-table-bp").getByRole("row")).toHaveCount(4);
  await expect(trends.getByTestId("trend-table-glucose")).toContainText("6,8");

  // Change, then end with a reason.
  await row.getByRole("button", { name: "Modifier" }).click();
  await row.getByLabel("Revoir tous les (jours)").fill("400");
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(row.getByRole("alert")).toContainText("de 7 à 365 jours");
  await row.getByLabel("Revoir tous les (jours)").fill("60");
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(chronic.getByTestId("chronic-followup")).toContainText("à revoir tous les 60 jours");
  await chronic.getByRole("button", { name: "Arrêter le suivi" }).click();
  await chronic.getByLabel("Pourquoi le suivi s'arrête-t-il ?").fill("Suivi au CHU");
  await chronic.getByRole("button", { name: "Arrêter", exact: true }).click();
  await expect(chronic).toContainText("Pas suivi pour une maladie chronique.");
  await chronic.getByRole("button", { name: "Voir les suivis arrêtés (1)" }).click();
  await expect(chronic.getByTestId("chronic-ended")).toContainText("Hypertension artérielle · arrêté le");
  await expect(chronic.getByTestId("chronic-ended")).toContainText("Suivi au CHU");
});

test("a nurse sees the follow-up but cannot change it, and calls back overdue patients from the list", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/patients/p-2?tab=medical");
  const chronic = page.getByTestId("chronic");
  await expect(chronic.getByTestId("chronic-followup")).toContainText("Diabète · cible glycémie 7,0");
  await expect(chronic.getByTestId("chronic-followup")).toContainText("En retard");
  await expect(chronic.getByRole("button", { name: "Suivre une maladie chronique" })).toHaveCount(0);
  await expect(chronic.getByRole("button", { name: "Modifier" })).toHaveCount(0);
  await expect(page.getByTestId("trends")).toContainText("Aucune tension, glycémie ou poids enregistré");

  // UAT-30: Follow-up due is a filter of the patient list (no tab).
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Patients" })).toHaveCount(0);
  await page.getByLabel("Suivi à faire").selectOption({ label: "Attendus dans les 14 jours" });
  await expect(page).toHaveURL(/followup=14/);
  const list = page.getByTestId("chronic-due");
  await expect(list.getByRole("row")).toHaveCount(2);
  const jean = list.getByRole("row").nth(1);
  await expect(jean).toContainText("FOTSO Jean");
  await expect(jean).toContainText("Diabète");
  await expect(jean).toContainText("En retard");
  await expect(jean.getByRole("link", { name: "+237 677 00 00 02" })).toHaveAttribute("href", "tel:+237 677 00 00 02");
  // Today asked first for the count due today (0 days); the list asks for 14.
  expect(state.rpcCalls.filter((c) => c.name === "list_chronic_due").at(-1)!.body).toMatchObject({ p_within_days: 14 });

  await page.getByLabel("Suivi à faire").selectOption({ label: "En retard et attendus aujourd'hui" });
  await expect(list.getByRole("row")).toHaveCount(2);
  await jean.getByRole("link", { name: "FOTSO Jean" }).click();
  await expect(page.getByRole("heading", { name: "FOTSO Jean" })).toBeVisible();
});

test("roles without clinical access do not see the chronic follow-up list", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "patient.create", "queue.manage"]);
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Suivi chronique", exact: true })).toHaveCount(0);
  // An old link opens the plain patient list: no Follow-up due filter, no follow-up list.
  await page.goto("/chronic");
  await expect(page).toHaveURL(/\/patients\?followup=14$/);
  await expect(page.getByRole("heading", { name: "Patients", level: 1 })).toBeVisible();
  await expect(page.getByLabel("Suivi à faire")).toHaveCount(0);
  await expect(page.getByTestId("chronic-due")).toHaveCount(0);
});
