import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// 02.12 register import (docs/feature-specs/02.12-register-import.md): "Add from register", duplicates shown before
// saving, the old register number in search, register page photos and the imported history. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "patient.update", "patient.documents.upload", "visit.checkin", "queue.manage",
  "visit.assign", "appointment.manage"];
const DOCTOR = ["patient.read", "patient.update", "patient.documents.read", "patient.documents.upload", "queue.manage", "visit.assign",
  "triage.record", "clinical.read", "clinical.write", "clinical.sign", "visit.close_clinical", "prescription.create"];
const PHOTO = { name: "page-12.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]) };

function seed(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{
    id: "p-1", patient_number: "ESP-000001", family_name: "NGO TESTA", given_names: "Hélène", sex: "female", date_of_birth: "1990-01-01",
    dob_is_estimated: false, phone_primary: "+237699000001", created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [],
    legacy_register_number: "2019/045", register_book: "2019-A", register_page: "12",
  }];
  return state;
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

test("reception adds a patient from the register with a page photo; required fields are checked first", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  // UAT-29: "From the paper register" is an option of Register a patient.
  await page.goto("/patients");
  await expect(page.getByTestId("add-from-register")).toHaveCount(0);
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByRole("radio", { name: "Depuis le registre papier" }).click();
  await expect(page).toHaveURL(/\/patients\/new\?from=register$/);
  const form = page.getByTestId("imp-form");
  await expect(form.getByLabel("Nom de famille")).toBeFocused();

  // Nothing filled: the form says what is missing and saves nothing.
  await form.getByTestId("imp-save").click();
  await expect(form).toContainText("Choisissez le sexe.");
  await expect(form).toContainText("Saisissez un âge, une année ou une date de naissance.");
  await expect(form).toContainText("Saisissez un téléphone ou l'ancien numéro de registre.");
  expect(state.rpcCalls.filter((c) => c.name === "import_patient")).toHaveLength(0);

  await form.getByLabel("Nom de famille").fill("MBALLA");
  await form.getByLabel("Prénoms").fill("Fictif Paul");
  await form.getByLabel("Sexe").selectOption("male");
  await form.getByLabel("Âge, année ou date de naissance").fill("52");
  await expect(form).toContainText("Estimé à partir de l'âge");
  await form.getByTestId("imp-number").fill("2018/311");
  await form.getByLabel("Registre (cahier)").fill("2018-B");
  await form.getByLabel("Page", { exact: true }).fill("40");
  await form.getByLabel("Première visite").fill("2018");
  await form.getByLabel("Bref historique du registre (facultatif)").fill("Céphalées. TA élevée au suivi.");
  await form.getByLabel("Hypertension artérielle").check();
  await form.getByTestId("imp-photo-input").setInputFiles(PHOTO);
  await expect(form.getByTestId("imp-photos")).toContainText("page-12.jpg");
  // Enter from a one-line field saves.
  await form.getByLabel("Page", { exact: true }).press("Enter");

  await expect(page).toHaveURL(/\/patients\/p-2$/);
  await page.getByRole("navigation", { name: "Dossier du patient" }).getByRole("link", { name: "Détails" }).click();
  const section = page.getByTestId("register-section");
  await expect(section.getByTestId("imported-badge")).toHaveText("Importé du registre");
  await expect(section.getByTestId("register-number")).toHaveText("2018/311");
  // Reception adds photos and history but cannot read them back.
  await expect(section).toContainText("1 photo(s) de page. Seuls les infirmiers et médecins peuvent les ouvrir.");
  await expect(section.getByTestId("register-history")).toHaveCount(0);

  const call = state.rpcCalls.find((c) => c.name === "import_patient")!.body;
  expect(call).toMatchObject({ p_decision: "create", p_reason: null, p_record: {
    family_name: "MBALLA", given_names: "Fictif Paul", sex: "male", estimated_age_years: 52, date_of_birth: null, phone: null,
    legacy_register_number: "2018/311", register_book: "2018-B", register_page: "40", first_visit_on: "2018-01-01",
    first_visit_approximate: true, history_summary: "Céphalées. TA élevée au suivi.", key_diagnoses: ["hypertension"] } });
  expect(state.rpcCalls.find((c) => c.name === "add_register_page")!.body).toMatchObject({ p_patient_id: "p-2", p_book: "2018-B", p_page: "40" });
  expect(state.uploads.some((u) => /^org\/.+\/patients\/p-2\/[0-9a-f-]{36}\.jpg$/.test(u))).toBe(true);
  expect(state.access.some((a) => a.action === "patient.import")).toBe(true);
});

test("possible duplicates are shown before saving: create anyway needs a reason, or use the existing record", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/from-register");
  const form = page.getByTestId("imp-form");
  await form.getByLabel("Nom de famille").fill("NGO TESTA");
  await form.getByLabel("Prénoms").fill("Hélène");
  await form.getByLabel("Sexe").selectOption("female");
  await form.getByLabel("Âge, année ou date de naissance").fill("1990");
  await form.getByLabel("Téléphone").fill("699 00 00 01");
  await form.getByTestId("imp-number").fill("2019-045");
  await form.getByTestId("imp-save").click();

  const matches = form.getByTestId("imp-matches");
  await expect(matches).toContainText("NGO TESTA Hélène");
  await expect(matches).toContainText("registre n° 2019/045");
  await expect(matches).toContainText("Même nom et âge");
  await expect(matches).toContainText("Même téléphone");
  await expect(matches).toContainText("Même n° de registre");
  expect(state.rpcCalls.filter((c) => c.name === "import_patient")).toHaveLength(0);

  await matches.getByTestId("imp-create-anyway").click();
  await expect(matches).toContainText("Donnez une raison (3 à 300 caractères).");
  expect(state.rpcCalls.filter((c) => c.name === "import_patient")).toHaveLength(0);

  await matches.getByTestId("imp-use-existing").click();
  await expect(page).toHaveURL(/\/patients\/p-1$/);
  expect(state.rpcCalls.find((c) => c.name === "import_patient")!.body).toMatchObject({ p_decision: "use_existing", p_patient_id: "p-1" });
  expect(state.patients).toHaveLength(1);
});

test("create a new record anyway, with a reason", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/from-register");
  const form = page.getByTestId("imp-form");
  await form.getByLabel("Nom de famille").fill("Ngo Testa");
  await form.getByLabel("Prénoms").fill("Hélène");
  await form.getByLabel("Sexe").selectOption("female");
  await form.getByLabel("Âge, année ou date de naissance").fill("12/03/1988");
  await form.getByLabel("Téléphone").fill("677 12 34 56");
  await form.getByTestId("imp-save").click();
  const matches = form.getByTestId("imp-matches");
  await matches.getByLabel("Raison de créer un nouveau dossier").fill("Homonyme, autre mère");
  await matches.getByTestId("imp-create-anyway").click();
  await expect(page).toHaveURL(/\/patients\/p-2$/);
  expect(state.rpcCalls.find((c) => c.name === "import_patient")!.body).toMatchObject({
    p_decision: "create", p_reason: "Homonyme, autre mère", p_record: { date_of_birth: "1988-03-12", phone: "+237677123456" } });
  expect(state.registerImports![0]).toMatchObject({ decision: "created_anyway", override_reason: "Homonyme, autre mère" });
});

test("the old register number finds the patient, however it is written", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  await page.goto("/patients");
  await page.getByRole("searchbox", { name: "Rechercher un patient" }).fill("2019-045");
  await expect(page.getByRole("heading", { name: "1 patient" })).toBeVisible();
  await expect(page.getByRole("row", { name: /ESP-000001/ }).getByTestId("found-by-register")).toHaveText("ancien n° de registre");
});

test("check-in: not found, add from register, and the patient is chosen", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Trouver le patient").fill("Ewane Fictive");
  await dialog.getByTestId("import-from-register").click();
  const form = dialog.getByTestId("imp-form");
  await expect(form.getByLabel("Nom de famille")).toHaveValue("Ewane");
  await expect(form.getByLabel("Prénoms")).toHaveValue("Fictive");
  await form.getByLabel("Sexe").selectOption("female");
  await form.getByLabel("Âge, année ou date de naissance").fill("41");
  await form.getByTestId("imp-number").fill("R-77");
  await form.getByTestId("imp-save").click();
  await expect(dialog).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "import_patient")!.body).toMatchObject({ p_decision: "create",
    p_record: { family_name: "Ewane", legacy_register_number: "R-77" } });
});

test("a doctor reads the imported history apart from notes, opens a page photo, and starts the follow-up to confirm", async ({ page }) => {
  const state = seed(DOCTOR);
  state.documents.push({ id: "d-reg", patient_id: "p-1", category: "register_page", title: "Register · 2019-A · 12", mime_type: "image/jpeg",
    size_bytes: 1000, uploaded_at: new Date(CLINIC_MORNING_MS).toISOString(), uploaded_by: "Aline Mbarga", register_book: "2019-A", register_page: "12" });
  state.registerImports = [{ id: "imp-1", patient_id: "p-1", decision: "linked", legacy_register_number: "2019/045", register_book: "2019-A",
    register_page: "12", first_visit_on: "2015-06-01", first_visit_approximate: true, history_summary: "Suivi HTA depuis 2015.",
    key_diagnoses: ["hypertension", "diabetes"], override_reason: null, imported_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 1 }];
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=details");
  const section = page.getByTestId("register-section");
  const history = section.getByTestId("register-history");
  await expect(history).toContainText("Historique du registre (importé)");
  await expect(history.getByTestId("register-history-text")).toHaveText("Suivi HTA depuis 2015.");
  await expect(history).toContainText("vers juin 2015");
  expect(state.access.some((a) => a.action === "patient.import_open")).toBe(true);
  // Register photos are listed under "Register pages", not with the other files.
  await expect(section.getByTestId("register-pages")).toContainText("Registre 2019-A · page 12");
  await expect(page.getByTestId("attachments")).not.toContainText("Register · 2019-A");
  // TD-241: the page opens in a preview inside the file, with a zoom, only on a click.
  await section.getByTestId("register-pages").getByRole("button", { name: "Voir" }).click();
  const preview = page.getByTestId("page-preview");
  await expect(preview.getByTestId("page-preview-image")).toBeVisible();
  await preview.getByTestId("page-zoom").click();
  await expect(preview.getByTestId("page-zoom")).toHaveText("Ajuster à l'écran");
  await preview.getByTestId("page-close").click();
  await expect(preview).toHaveCount(0);
  expect(state.access.some((a) => a.action === "patient.document_open" && a.section === "register_page")).toBe(true);

  // Edit the imported history: logged, never mixed with notes.
  await history.getByRole("button", { name: "Modifier l'historique importé" }).click();
  await history.getByLabel("Bref historique du registre (facultatif)").fill("Suivi HTA depuis 2015. Diabète 2017.");
  await history.getByRole("button", { name: "Enregistrer l'historique" }).click();
  await expect(history.getByTestId("register-history-text")).toHaveText("Suivi HTA depuis 2015. Diabète 2017.");
  expect(state.rpcCalls.find((c) => c.name === "update_register_import")!.body).toMatchObject({ p_import_id: "imp-1", p_row_version: 1,
    p_other_conditions: [] });

  // TD-241: other conditions, free text, shown "to confirm".
  await history.getByRole("button", { name: "Modifier l'historique importé" }).click();
  await history.getByTestId("edit-conditions").fill("Goitre ; goitre\nUlcère gastrique");
  await history.getByRole("button", { name: "Enregistrer l'historique" }).click();
  await expect(history.getByTestId("register-conditions")).toContainText("Goitre");
  await expect(history.getByTestId("register-conditions")).toContainText("Ulcère gastrique");
  expect(state.rpcCalls.filter((c) => c.name === "update_register_import").at(-1)!.body)
    .toMatchObject({ p_other_conditions: ["Goitre", "Ulcère gastrique"], p_row_version: 2 });

  // The follow-up to confirm is with the medical information, on the Overview.
  await page.getByRole("navigation", { name: "Dossier du patient" }).getByRole("link", { name: "Résumé" }).click();
  const toConfirm = page.getByTestId("chronic-to-confirm");
  await expect(toConfirm).toContainText("Du registre : à confirmer");
  await expect(toConfirm.getByRole("listitem")).toHaveCount(2);
  await toConfirm.getByRole("listitem").filter({ hasText: "Diabète" }).getByRole("button", { name: "Commencer le suivi" }).click();
  await expect(page.getByTestId("chronic").getByLabel("Maladie", { exact: true })).toHaveValue("diabetes");
});

test("in English", async ({ page }) => {
  const state = seed(RECEPTION);
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByRole("group", { name: "Langue" }).getByRole("button", { name: "English" }).click();
  await page.getByLabel("Email", { exact: true }).fill("aline@example.test");
  await page.getByLabel("Password", { exact: true }).fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible();
  await page.goto("/patients");
  await page.getByRole("link", { name: "Register a patient" }).click();
  await page.getByRole("radio", { name: "From the paper register" }).click();
  await expect(page.getByRole("heading", { name: "Add a patient from the paper register" })).toBeVisible();
  const form = page.getByTestId("imp-form");
  await form.getByTestId("imp-save").click();
  await expect(form).toContainText("Enter a phone number or the old register number.");
  await expect(form.getByRole("button", { name: "Take photo" })).toBeVisible();
});
