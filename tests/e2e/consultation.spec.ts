import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { ticketAction } from "./today";

// Group 7: consultation page, notes, signing and amendments. Synthetic patients only.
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
const DOCTOR = [...CLINICAL, "visit.close_clinical"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const signed = (complaint: string) => ({
  id: "note-x", visit_id: "v-1", kind: "consultation", author_name: "Dr Daniel", mine: false, status: "signed", late_entry: false,
  started_at: new Date(CLINIC_MORNING_MS).toISOString(), current_version: 1, row_version: 2, draft: null, amend_reason: null,
  versions: [{ version: 1, content: { complaint, history: null, examination: "Gorge rouge", assessment: null, plan: "Repos",
    diagnoses: [{ code: "J02.9", label: "Pharyngite aiguë", certainty: "provisional" }], prescriptions: [], advice: null, review_in_days: null,
    requests: [], referral: null, certificates: [] },
    signed_at: new Date(CLINIC_MORNING_MS).toISOString(), signed_by_name: "Dr Daniel", amendment_reason: null }],
});

test("the doctor opens the consultation from the waiting room, writes, saves and signs", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/today");
  // The consultation notes are on the ticket's page while the patient is with the doctor.
  await ticketAction(page, page.getByTestId("queue-card"), "notes");
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByTestId("clinical-card")).toContainText("Pénicilline");
  const form = page.getByRole("form", { name: "Consultation" });
  await expect(form).toContainText("Vous seul voyez cette note");
  expect(state.rpcCalls.filter((c) => c.name === "start_note")).toHaveLength(1);

  await form.getByLabel("Examen", { exact: true }).fill("Gorge rouge, pas de fièvre");
  await form.getByRole("button", { name: "Enregistrer le brouillon" }).click();
  await expect(form.getByRole("status")).toHaveText("Brouillon enregistré.");
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();
  await expect(form.getByRole("alert")).toHaveText("Saisissez le motif de la visite avant de signer.");

  await form.getByLabel("Motif de la visite").fill("Mal de gorge depuis 3 jours");
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();
  await expect(form.getByRole("alert")).toHaveText("Ajoutez au moins un diagnostic avant de signer.");
  await form.getByLabel("Chercher un diagnostic").fill("angine");
  await form.getByRole("option", { name: /J03\.9/ }).click();
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();
  const note = page.getByTestId("signed-note");
  await expect(note).toContainText("Signée · version 1");
  await expect(note).toContainText("Mal de gorge depuis 3 jours");
  await expect(note).toContainText("Gorge rouge, pas de fièvre");
  expect(state.rpcCalls.filter((c) => c.name === "sign_note").at(-1)!.body).toMatchObject({
    p_note_id: "note-1", p_content: { complaint: "Mal de gorge depuis 3 jours", examination: "Gorge rouge, pas de fièvre" },
  });
  await expect(page.getByRole("button", { name: "Rédiger la consultation" })).toHaveCount(0);
  expect(state.access.map((a) => a.action)).toEqual(expect.arrayContaining(["patient.notes_open", "patient.note_start", "patient.note_sign"]));
});

test("the doctor amends a signed note with a reason and earlier versions stay readable", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.notes.push({ ...signed("Toux"), id: "note-1", author_name: "Aline Mbarga", mine: true });
  await signIn(page, state);
  await page.goto("/visits/v-1/notes");
  const note = page.getByTestId("signed-note");
  await note.getByRole("button", { name: "Modifier" }).click();
  await note.getByLabel("Motif de la modification").fill("Erreur de saisie");
  await note.getByRole("button", { name: "Commencer la modification" }).click();

  const form = page.getByRole("form", { name: "Consultation" });
  await expect(form).toContainText("Motif : Erreur de saisie");
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();
  await expect(form.getByRole("alert")).toHaveText("Rien n'a changé. Modifiez la note ou annulez la modification.");
  await form.getByLabel("Motif de la visite").fill("Toux sèche");
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();

  await expect(note).toContainText("Signée · version 2");
  await expect(note).toContainText("Modifiée : Erreur de saisie");
  await expect(note).toContainText("Toux sèche");
  await note.getByRole("button", { name: "Voir les versions précédentes (1)" }).click();
  await expect(note.getByTestId("earlier-version")).toContainText("Version 1");
  await expect(note.getByTestId("earlier-version")).toContainText("Toux");
});

test("a nurse reads the doctor's signed note and writes a nursing note", async ({ page }) => {
  const state = freshState();
  seed(state, CLINICAL);
  state.notes.push(signed("Mal de tête"));
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByRole("link", { name: "Consultation" })).toHaveCount(0);
  await page.goto("/visits/v-1/notes");
  const note = page.getByTestId("signed-note");
  await expect(note).toContainText("Consultation · Dr Daniel");
  await expect(note).toContainText("Mal de tête");
  await expect(note.getByRole("button", { name: "Modifier" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Rédiger la consultation" })).toHaveCount(0);

  await page.getByRole("button", { name: "Rédiger une note infirmière" }).click();
  const form = page.getByRole("form", { name: "Note infirmière" });
  await form.getByLabel("Motif de la visite").fill("Pansement");
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();
  await expect(page.getByTestId("signed-note")).toHaveCount(2);
  await expect(page.getByText("Note infirmière · Aline Mbarga")).toBeVisible();
});

test("reception cannot open the consultation page", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "queue.manage", "visit.assign", "visit.checkin"]);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes");
  await expect(page).toHaveURL(/\/today$/);
  expect(state.rpcCalls.some((c) => c.name === "open_visit_notes")).toBe(false);
});
