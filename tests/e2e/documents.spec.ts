import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 9: exam requests, referrals, certificates and printed documents. Synthetic patients only.
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{
    id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female", date_of_birth: "1980-03-01",
    dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [],
  }];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3,
    with_name: "Aline Mbarga", department_id: null, assigned_membership_id: null });
  state.clinical["p-1"] = { vitals: [], no_known_allergies: null, items: [{ id: "bi-1", kind: "allergy", label: "Pénicilline",
    detail: "Urticaire", year: null, allergy_type: "drug", severity: "severe", status: "active", updated_at: new Date(CLINIC_MORNING_MS).toISOString(),
    updated_by_name: "Nadia Nurse", row_version: 1 }] };
}
const CLINICAL = ["patient.read", "queue.manage", "visit.assign", "triage.record", "clinical.read", "clinical.write", "clinical.sign",
  "clinical.amend"];
const DOCTOR = [...CLINICAL, "visit.close_clinical", "prescription.create", "lab.request", "referral.create", "certificate.issue"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the doctor requests exams, refers, issues a certificate, signs and prints each document", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.clinical["p-1"]!.vitals.push({ id: "vs-1", visit_id: "v-1", ticket_number: 7, recorded_at: new Date(CLINIC_MORNING_MS).toISOString(),
    recorded_by_name: "Nadia Nurse", temperature: 38.6, pulse: 96, respiratory_rate: null, systolic: 120, diastolic: 80, spo2: null,
    weight: null, height: null, glucose: null, pain: null, note: null, struck_at: null, struck_reason: null, can_strike: false });
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation");
  const form = page.getByRole("region", { name: "Consultation" });
  await form.getByLabel("Motif de la visite").fill("Fièvre depuis 4 jours");
  await form.getByLabel("Ce que vous constatez").fill("Rate palpable");
  await form.getByRole("combobox", { name: "Diagnostic", exact: true }).fill("palu");
  await form.getByRole("option", { name: /B54 · Paludisme/ }).click();

  // Exams: one from the list (urgent, with a note), one from the list in imaging, one typed.
  await form.getByRole("button", { name: "Ajouter un examen" }).click();
  await form.getByLabel("Chercher un examen").fill("goutte");
  await form.getByRole("option", { name: "Laboratoire · Goutte épaisse (paludisme)" }).click();
  const exams = form.getByTestId("test-line");
  await exams.first().getByRole("button", { name: /^Modifier/ }).click();
  await exams.first().getByLabel("Urgent").check();
  await exams.first().getByLabel("Note pour le laboratoire sur Goutte épaisse (paludisme)").fill("Avant tout traitement");
  await form.getByLabel("Chercher un examen").fill("thorax");
  await form.getByRole("option", { name: "Imagerie · Radiographie du thorax" }).click();
  await form.getByLabel("Chercher un examen").fill("Ferritine");
  await form.getByRole("option", { name: "Ajouter « Ferritine » comme examen de laboratoire" }).click();
  await expect(exams).toHaveCount(3);

  await form.getByRole("button", { name: "Ajouter autre chose" }).click();
  await form.getByRole("button", { name: "Référer le patient" }).click();
  await form.getByLabel("Référer à").fill("Hôpital Laquintinie");
  await form.getByLabel("Spécialité (facultatif)").fill("Hématologie");
  await form.getByLabel("Motif de la référence").fill("Anémie à explorer");
  await form.getByLabel("Référence urgente").check();

  await form.getByRole("button", { name: "Ajouter un certificat" }).click();
  const cert = form.getByRole("group", { name: "Ajouter un certificat" });
  await cert.getByLabel("Nombre de jours").fill("0");
  await cert.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(cert.getByRole("alert")).toContainText("Un arrêt de travail demande un premier jour");
  await cert.getByLabel("Nombre de jours").fill("3");
  await cert.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(form.getByTestId("cert-item")).toContainText("Arrêt de travail · 3 jours à partir du");

  await page.getByTestId("finish").click();
  // A referral: the outcome is Referred unless changed.
  await expect(page.getByTestId("next-outcome")).toHaveValue("referred");
  await page.getByTestId("next-confirm").click();
  // Papers to print: the page stays open.
  await expect(page.getByText("Imprimez les documents ici.")).toBeVisible();
  const note = page.getByTestId("signed-note");
  await expect(note.getByTestId("signed-exams")).toContainText("Goutte épaisse (paludisme) · Urgent · Avant tout traitement");
  await expect(note.getByTestId("signed-referral")).toContainText("Hôpital Laquintinie · Hématologie · Urgent");
  expect(state.rpcCalls.filter((c) => c.name === "finish_consultation").at(-1)!.body).toMatchObject({ p_note: { content: {
    requests: [{ category: "lab", test: "Goutte épaisse (paludisme)", urgent: true, note: "Avant tout traitement" },
               { category: "imaging", test: "Radiographie du thorax", urgent: false, note: null },
               { category: "lab", test: "Ferritine", urgent: false, note: null }],
    referral: { to: "Hôpital Laquintinie", specialty: "Hématologie", reason: "Anémie à explorer", urgent: true },
    certificates: [{ kind: "sick_leave", days: 3, purpose: null, remarks: null }] } } });

  // Lab request: only lab exams, with clinical information.
  await note.getByRole("link", { name: "Demande de laboratoire" }).click();
  const doc = page.getByTestId("document");
  await expect(doc.getByRole("heading", { level: 1 })).toHaveText("Demande d'examens de laboratoire");
  await expect(doc.getByTestId("doc-exams").getByRole("listitem")).toHaveCount(2);
  await expect(doc.getByTestId("doc-exams")).not.toContainText("thorax");
  await expect(doc.getByTestId("doc-diagnoses")).toContainText("B54");
  await expect(doc.getByTestId("doc-allergies")).toContainText("Pénicilline (Urticaire)");
  await page.getByRole("link", { name: "Retour aux notes" }).click();

  await note.getByRole("link", { name: "Lettre de référence" }).click();
  await expect(doc.getByTestId("doc-referral-to")).toContainText("Hôpital Laquintinie · Hématologie · Urgent");
  await expect(doc).toContainText("Je vous adresse NGO TESTA Hélène pour : Anémie à explorer");
  await expect(doc.getByTestId("doc-vitals")).toContainText("Température 38,6 °C · Pouls 96/min · Tension artérielle 120/80 mmHg");
  await page.getByRole("link", { name: "Retour aux notes" }).click();

  await note.getByRole("link", { name: /Certificat : Arrêt de travail/ }).click();
  await expect(doc.getByRole("heading", { level: 1 })).toHaveText("Certificat médical d'arrêt de travail");
  await expect(doc.getByTestId("doc-certificate")).toContainText("nécessite un arrêt de travail de 3 jours");
  await expect(doc).not.toContainText("Paludisme");
  await expect(doc).not.toContainText("Pénicilline");
  await page.getByRole("link", { name: "Retour aux notes" }).click();

  await note.getByRole("link", { name: "Compte rendu" }).click();
  await expect(doc.getByRole("heading", { level: 1 })).toHaveText("Compte rendu de consultation");
  await expect(doc).toContainText("Rate palpable");
  await expect(doc).toContainText("Radiographie du thorax");
  await expect(doc.getByTestId("doc-vitals")).toContainText("38,6");
  expect(state.access.filter((a) => a.action === "patient.document_print")).toHaveLength(4);
});

test("a consultation without exams or referral only offers the summary", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.notes.push({ id: "note-1", visit_id: "v-1", kind: "consultation", author_name: "Dr Daniel", mine: false, status: "signed",
    late_entry: false, started_at: new Date(CLINIC_MORNING_MS).toISOString(), current_version: 1, row_version: 2, draft: null, amend_reason: null,
    versions: [{ version: 1, content: { complaint: "Toux", history: null, examination: null, assessment: null, plan: null,
      diagnoses: [{ code: "R05", label: "Toux", certainty: "confirmed" }], prescriptions: [], advice: null, review_in_days: null,
      requests: [], referral: null, certificates: [] }, signed_at: new Date(CLINIC_MORNING_MS).toISOString(), signed_by_name: "Dr Daniel", amendment_reason: null }] });
  await signIn(page, state);
  await page.goto("/visits/v-1/notes");
  const links = page.getByRole("navigation", { name: "Documents à imprimer" }).getByRole("link");
  await expect(links).toHaveText(["Compte rendu"]);
  await page.goto("/visits/v-1/notes/note-1/print/referral");
  await expect(page.getByRole("alert")).toHaveText("Cette consultation ne contient rien pour ce document.");
});
