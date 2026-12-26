import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

/* TD-171: the whole record on paper, for doctors, with the reason recorded. Synthetic patient only. */
const DOCTOR = ["patient.read", "queue.manage", "triage.record", "clinical.read", "clinical.write", "clinical.sign", "clinical.amend",
  "visit.close_clinical", "lab.result.read", "patient.documents.read", "audit.read", "patient.record.export"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  const at = new Date(CLINIC_MORNING_MS).toISOString();
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1980-03-01", dob_is_estimated: false, phone_primary: "+237699000111", created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation", priority: "normal",
    status: "clinically_closed", waiting_for: "doctor", checked_in_at: at, called_at: at, row_version: 5, with_name: "Dr Daniel",
    department_id: null, assigned_membership_id: null, outcome: "home", closed_at: at });
  state.clinical["p-1"] = {
    no_known_allergies: null,
    items: [{ id: "bi-1", kind: "allergy", label: "Pénicilline", detail: "Urticaire", year: null, allergy_type: "drug", severity: "severe",
      status: "active", updated_at: at, updated_by_name: "Nadia Nurse", row_version: 1 }],
    vitals: [{ id: "vs-1", visit_id: "v-1", ticket_number: 7, ticket_date: at.slice(0, 10), facility_name: "Site", recorded_at: at,
      recorded_by_name: "Nadia Nurse", temperature: 38.5, pulse: 92, respiratory_rate: null, systolic: 120, diastolic: 80, spo2: null,
      weight: null, height: null, glucose: null, pain: null, note: null, struck_at: null, struck_reason: null, can_strike: false }],
  };
  const content = (complaint: string) => ({ complaint, history: null, examination: "Gorge rouge", assessment: null, plan: "Repos",
    diagnoses: [{ code: "J02.9", label: "Pharyngite aiguë", certainty: "confirmed" }], prescriptions: [], advice: null,
    review_in_days: null, requests: [], referral: null, certificates: [] });
  state.notes.push({ id: "note-1", visit_id: "v-1", kind: "consultation", author_name: "Dr Daniel", mine: true, status: "amending",
    late_entry: false, started_at: at, current_version: 2, row_version: 4,
    draft: { complaint: "TEXTE EN COURS NON SIGNÉ", history: null, examination: null, assessment: null, plan: null },
    amend_reason: "Nouvelle correction", versions: [
      { version: 2, content: content("Mal de gorge depuis 2 jours"), signed_at: at, signed_by_name: "Dr Daniel", amendment_reason: "Durée corrigée" },
      { version: 1, content: content("Mal de gorge"), signed_at: at, signed_by_name: "Dr Daniel", amendment_reason: null }] });
  state.documents.push({ id: "doc-1", patient_id: "p-1", category: "external_result", title: "Résultats extérieurs", mime_type: "application/pdf",
    size_bytes: 1000, uploaded_at: at, uploaded_by: "Aline Mbarga" });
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

test("a doctor prints the whole record: the reason is asked first, and only signed text is printed", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByTestId("menu-print").click();

  const prepare = page.getByRole("button", { name: "Préparer l'impression" });
  await expect(prepare).toBeDisabled();
  await page.getByRole("radio", { name: "Demande du patient lui-même" }).check();
  await prepare.click();

  const doc = page.getByTestId("record-print");
  await expect(doc.getByRole("heading", { name: "Dossier médical complet" })).toBeVisible();
  await expect(doc).toContainText("Confidentiel : secret médical");
  await expect(doc).toContainText("NGO TESTA Hélène");
  await expect(page.getByTestId("rp-background")).toContainText("Pénicilline");
  await expect(page.getByTestId("rp-vitals")).toContainText("38,5");
  await expect(page.getByTestId("rp-diagnoses")).toContainText("Pharyngite aiguë");
  const note = page.getByTestId("rp-note");
  await expect(note).toContainText("Mal de gorge depuis 2 jours");
  await expect(note).toContainText("Durée corrigée");
  await expect(doc).not.toContainText("TEXTE EN COURS NON SIGNÉ");
  await expect(page.getByTestId("rp-documents")).toContainText("Résultats extérieurs");
  await expect(page.getByTestId("rp-footer")).toContainText("Motif : Demande du patient lui-même");
  await expect(page.getByTestId("rp-footer")).toContainText("Reçu par (nom, signature, date)");
  expect(state.rpcCalls.find((c) => c.name === "export_patient_record")!.body).toMatchObject({ p_patient_id: "p-1", p_reason: "patient_request" });

  // The printout is in the record's access list.
  await page.getByRole("link", { name: "Retour au dossier" }).click();
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByTestId("menu-access").click();
  await expect(page.getByText("A imprimé le dossier complet")).toBeVisible();
});

test("people without the permission see no button and cannot open the page", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR.filter((k) => k !== "patient.record.export"));
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("profile-number")).toBeVisible();
  await expect(page.getByTestId("menu-print")).toHaveCount(0);
  await page.goto("/patients/p-1/print");
  await expect(page).toHaveURL(/\/patients\/p-1$/);
  expect(state.rpcCalls.some((c) => c.name === "export_patient_record")).toBe(false);
});
