import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 8: diagnoses, treatment plans and prescriptions. Synthetic patients only.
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
const DOCTOR = [...CLINICAL, "visit.close_clinical", "prescription.create"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the doctor records diagnoses, prescribes with an allergy warning, signs and prints the prescription", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation");
  const form = page.getByRole("region", { name: "Consultation" });
  await form.getByLabel("Motif de la visite").fill("Fièvre et maux de tête");

  // Diagnoses: from the starter list by a French word, and one typed without a code; the second is made main.
  await form.getByRole("combobox", { name: "Diagnostic", exact: true }).fill("palu");
  await form.getByRole("option", { name: /B54 · Paludisme/ }).click();
  await form.getByRole("combobox", { name: "Diagnostic", exact: true }).fill("Céphalée de tension");
  await form.getByRole("option", { name: "Ajouter « Céphalée de tension » sans code" }).click();
  await form.getByRole("button", { name: "Mettre en principal" }).click();
  const dx = form.getByTestId("dx-item");
  await expect(dx.first()).toContainText("Principal");
  await expect(dx.first()).toContainText("Céphalée de tension");
  await form.getByLabel("Certitude pour Paludisme, sans précision").selectOption("confirmed");

  // Prescription: an incomplete line is refused; a medicine matching the allergy is shown in red.
  await form.getByRole("button", { name: "Ajouter un médicament" }).click();
  const add = form.getByRole("group", { name: "Ajouter un médicament" });
  await add.getByLabel("Médicament").fill("Artéméther-luméfantrine");
  await add.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(add.getByRole("alert")).toHaveText("Indiquez le médicament, la dose et la fréquence. Jours : de 1 à 365.");
  await add.getByLabel("Dosage (facultatif)").fill("20/120 mg");
  await add.getByLabel("Forme (facultatif)").selectOption("tablet");
  await add.getByLabel("Voie (facultatif)").selectOption("oral");
  await add.getByLabel("Dose").fill("4 comprimés");
  await add.getByLabel("Fréquence").fill("2 fois par jour");
  await add.getByLabel("Nombre de jours (facultatif)").fill("3");
  await add.getByLabel("Quantité (facultatif)").fill("24");
  await add.getByRole("button", { name: "Ajouter", exact: true }).click();
  await form.getByRole("button", { name: "Ajouter un médicament" }).click();
  // TD-083: same drug family as the allergy, not the same name.
  await add.getByLabel("Médicament").fill("Amoxicilline 500 mg");
  await expect(add).toContainText("Allergie connue : Pénicilline");
  await add.getByLabel("Dose").fill("1 comprimé");
  await add.getByLabel("Fréquence").fill("3 fois par jour");
  await add.getByRole("button", { name: "Ajouter", exact: true }).click();
  const items = form.getByTestId("rx-item");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText("Artéméther-luméfantrine 20/120 mg, comprimé");
  await expect(items.first()).toContainText("4 comprimés, par voie orale, 2 fois par jour, pendant 3 jours");
  await expect(form.getByTestId("rx-allergy")).toHaveText("Allergie connue : Pénicilline");
  await form.getByRole("button", { name: "Ajouter autre chose" }).click();
  await form.getByLabel("Conseils au patient (imprimés sur l'ordonnance)").fill("Dormir sous moustiquaire.");
  await form.getByLabel("À revoir dans (jours, facultatif)").fill("3");

  // Signing asks to confirm the allergy was checked.
  await page.getByTestId("finish").click();
  const next = page.getByTestId("next-dialog");
  const signNow = next.getByTestId("next-confirm");
  await signNow.click();
  await expect(next.getByRole("alert")).toContainText("Un médicament correspond à une allergie connue");
  await next.getByLabel("Un médicament correspond à une allergie connue. J'ai vérifié et je le prescris quand même.").check();
  await signNow.click();

  const note = page.getByTestId("signed-note");
  await expect(note.getByTestId("signed-dx")).toContainText("Céphalée de tension · Provisoire · Principal");
  await expect(note.getByTestId("signed-dx")).toContainText("B54 · Paludisme, sans précision · Confirmé");
  await expect(note.getByTestId("signed-rx")).toContainText("Amoxicilline 500 mg");
  await expect(note).toContainText("À revoir dans 3 jours");
  expect(state.rpcCalls.filter((c) => c.name === "finish_consultation").at(-1)!.body).toMatchObject({ p_note: { content: {
    diagnoses: [{ code: null, label: "Céphalée de tension", certainty: "provisional" },
                { code: "B54", label: "Paludisme, sans précision", certainty: "confirmed" }],
    prescriptions: [{ medicine: "Artéméther-luméfantrine", strength: "20/120 mg", form: "tablet", dose: "4 comprimés", route: "oral",
      frequency: "2 fois par jour", duration_days: 3, quantity: "24", instructions: null }, expect.objectContaining({ medicine: "Amoxicilline 500 mg" })],
    advice: "Dormir sous moustiquaire.", review_in_days: 3 } } });

  await note.getByRole("link", { name: "Imprimer l'ordonnance" }).click();
  const rx = page.getByTestId("prescription");
  await expect(rx.getByTestId("doc-doctor")).toContainText("Aline Mbarga");
  await expect(rx.getByTestId("doc-doctor")).toContainText("N° d'inscription ONMC-0042");
  await expect(rx.getByTestId("doc-patient")).toContainText("NGO TESTA Hélène");
  await expect(rx.getByTestId("rx-line")).toHaveCount(2);
  await expect(rx).toContainText("Dormir sous moustiquaire.");
  await expect(rx).toContainText("Revenir dans 3 jours");
  await expect(rx).not.toContainText("Paludisme");
  expect(state.access[0]!.action).toBe("patient.prescription_print");
});

test("without prescribing rights there is no medicine form, and a nursing note has no diagnoses", async ({ page }) => {
  const state = freshState();
  seed(state, [...CLINICAL, "visit.close_clinical"]);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation");
  const form = page.getByRole("region", { name: "Consultation" });
  await expect(form).toContainText("Seuls les médecins prescrivent des médicaments.");
  await expect(form.getByRole("button", { name: "Ajouter un médicament" })).toHaveCount(0);
  await form.getByRole("button", { name: "Ajouter autre chose" }).click();
  await page.getByRole("button", { name: "Rédiger une note infirmière" }).click();
  const nursing = page.getByRole("region", { name: "Note infirmière" });
  await expect(nursing.getByRole("combobox", { name: "Diagnostic", exact: true })).toHaveCount(0);
  await expect(nursing.getByText("Médicaments")).toHaveCount(0);
});
