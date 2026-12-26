import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import writeXlsxFile from "write-excel-file/node";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// 02.12 phase 2 (docs/feature-specs/02.12-register-import-phase-2.md): import from a spreadsheet with preview, duplicates,
// an error report and undo; register photos read by the (fake) AI reader, every row checked by a person before import.
// Synthetic patients only.
const ADMIN = ["patient.import_bulk", "patient.create", "patient.read", "patient.update", "clinic.settings.manage", "staff.manage"];
const REVIEWER = [...ADMIN, "patient.import_review", "patient.documents.read", "patient.documents.upload", "clinical.read"];
// TD-242: the Register import add-on alone.
const CLERK = ["patient.import_bulk", "patient.import_review", "patient.create", "patient.read"];
const PHOTO = { name: "page-12.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]) };

function seed(permissions: string[], roleKey = "owner") {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.roleKey = roleKey;
  state.patients = [{
    id: "p-1", patient_number: "ESP-000001", family_name: "NGO TESTA", given_names: "Hélène", sex: "female", date_of_birth: "1990-01-01",
    dob_is_estimated: false, phone_primary: "+237699000001", created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [],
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

async function download(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  return { name: file.suggestedFilename(), text: readFileSync((await file.path())!, "utf8") };
}

test("a spreadsheet is previewed, duplicates are settled, ready lines imported, the rest reported, and the import undone", async ({ page }) => {
  const state = seed(ADMIN);
  await signIn(page, state);
  // UAT-28: bulk import is in Admin → Settings, not on the Patients page.
  await page.goto("/patients");
  await expect(page.getByTestId("import-bulk")).toHaveCount(0);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("button", { name: "Administration" }).click();
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres" }).click();
  await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Importer des patients" }).click();
  await expect(page).toHaveURL(/\/settings\/import$/);
  await expect(page.getByRole("link", { name: "Importer des patients" })).toBeVisible();

  const template = await download(page, () => page.getByTestId("template-csv").click());
  expect(template.name).toBe("modele-import-patients.csv");
  expect(template.text.replace("\uFEFF", "").split("\r\n")[0]).toMatch(/^Nom;Prénoms;Sexe/);

  const csv = [template.text.replace("\uFEFF", "").split("\r\n")[0],
    "MBALLA;Fictif Paul;M;52;690 11 22 33;2018/311;2018-B;40;2018;Céphalées;HTA",
    "NGO TESTA;Hélène;F;12/03/1990;699000001;;;;;;",
    "ESSAI;Sans Sexe;;30;690000002;;;;;;",
    "MBALLA;Fictif Paul;homme;52;690112233;;;;;;",
  ].join("\r\n");
  await page.getByTestId("spreadsheet-file").setInputFiles({ name: "registre-2018.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page).toHaveURL(/\/settings\/import\/batch-1$/);
  await expect(page.getByRole("heading", { name: "registre-2018.csv" })).toBeVisible();

  // Nothing is saved as a patient yet: the lines are only checked.
  expect(state.patients).toHaveLength(1);
  const staged = state.rpcCalls.find((c) => c.name === "stage_import_rows")!.body.p_rows as { line: number; record: Record<string, unknown> }[];
  expect(staged.map((r) => r.line)).toEqual([2, 3, 4, 5]);
  expect(staged[0]!.record).toMatchObject({ family_name: "MBALLA", sex: "male", estimated_age_years: 52, phone: "+237690112233",
    legacy_register_number: "2018/311", first_visit_on: "2018-01-01", first_visit_approximate: true, key_diagnoses: ["hypertension"] });

  // Problems first: a likely duplicate of a patient of the clinic, a line with no sex, a repeat of line 2.
  const preview = page.getByTestId("preview");
  await expect(preview.getByTestId("row-2")).toHaveCount(0);
  await expect(preview.getByTestId("row-3")).toHaveAttribute("data-state", "duplicate");
  await expect(preview.getByTestId("row-4")).toContainText("Choisissez le sexe.");
  await expect(page.getByTestId("import-ready")).toHaveText("Importer 1 ligne(s) prête(s)");

  await preview.getByTestId("open-3").click();
  await preview.getByTestId("row-choice").getByRole("button", { name: "Utiliser ce patient" }).click();
  await expect(preview.getByTestId("row-3")).toHaveCount(0);
  await preview.getByTestId("open-5").click();
  await expect(preview.getByTestId("in-file")).toContainText("ligne 2");
  await preview.getByTestId("skip-row").click();
  await page.getByRole("tab", { name: "Toutes" }).click();
  await expect(preview.getByTestId("row-5")).toHaveAttribute("data-state", "skipped");

  await page.getByTestId("import-ready").click();
  await expect(page.getByTestId("import-result")).toHaveText("2 patient(s) importé(s).");
  await expect(page.getByTestId("batch-status")).toHaveText("Importé");
  expect(state.patients.map((p) => p.family_name)).toEqual(["NGO TESTA", "MBALLA"]);

  // The lines not imported, with why, ready to fix and send again.
  const report = await download(page, () => page.getByTestId("error-report").click());
  expect(report.name).toBe("erreurs-import.csv");
  const lines = report.text.replace("\uFEFF", "").trim().split("\r\n");
  expect(lines[0]).toMatch(/^Ligne;Nom;Prénoms;.*;Pourquoi non importée$/);
  expect(lines.slice(1)).toEqual([expect.stringMatching(/^4;ESSAI;Sans Sexe;.*;Choisissez le sexe\.$/),
    expect.stringMatching(/^5;MBALLA;Fictif Paul;.*;Écartée$/)]);

  // Undo: the new record goes (hidden), the existing one only loses this import.
  const undo = page.getByTestId("undo-card");
  await undo.getByTestId("undo-reason").fill("Mauvais fichier");
  await undo.getByTestId("undo").click();
  await expect(page.getByTestId("undone")).toContainText("1 retiré(s), 0 gardé(s) car utilisé(s) depuis, 1 retiré(s) de dossiers existants.");
  await expect(page.getByTestId("batch-status")).toHaveText("Annulé");
  await expect(page.getByTestId("import-ready")).toHaveCount(0);
  expect(state.patients.find((p) => p.family_name === "MBALLA")!.status).toBe("removed");
  expect(state.patients.find((p) => p.id === "p-1")!.status).toBe("active");
});

test("an Excel file in English, columns in any order, is read in the browser", async ({ page }) => {
  const state = seed(ADMIN);
  await signIn(page, state);
  await page.goto("/settings/import");
  const template = await download(page, () => page.getByTestId("template-xlsx").click());
  expect(template.name).toBe("modele-import-patients.xlsx");

  const xlsx = await writeXlsxFile([
    ["Phone", "Given names", "Family name", "Sex (F/M)", "Age or date of birth", "Key diagnoses"],
    ["677 00 11 22", "Fictive Grace", "ESSAI", "female", new Date(Date.UTC(1985, 6, 4)), "Diabetes"],
  ].map((row) => row.map((value) => (value instanceof Date ? { value, type: Date, format: "dd/mm/yyyy" } : { value }))))
    .toBuffer();
  await page.getByTestId("spreadsheet-file").setInputFiles({ name: "old-book.xlsx", buffer: xlsx,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  await expect(page).toHaveURL(/\/settings\/import\/batch-1$/);
  await expect(page.getByTestId("row-2")).toHaveAttribute("data-state", "ready");
  const staged = state.rpcCalls.find((c) => c.name === "stage_import_rows")!.body.p_rows as { record: Record<string, unknown> }[];
  expect(staged[0]!.record).toMatchObject({ family_name: "ESSAI", given_names: "Fictive Grace", sex: "female",
    date_of_birth: "1985-07-04", phone: "+237677001122", key_diagnoses: ["diabetes"] });
});

test("register photos: the owner turns AI reading on, every row is checked beside the page, then imported with the page", async ({ page }) => {
  const state = seed(REVIEWER);
  await signIn(page, state);
  await page.goto("/settings/import");
  await expect(page.getByTestId("ai-state")).toHaveText("La lecture par IA est désactivée : les lignes sont saisies à côté de la photo.");
  await page.getByTestId("ai-setting").getByLabel("Surligner les champs en dessous de").selectOption("90");
  await page.getByTestId("ai-turn-on").click();
  await expect(page.getByTestId("ai-state")).toHaveText("La lecture par IA est activée pour cette clinique.");
  expect(state.rpcCalls.find((c) => c.name === "set_import_ai")!.body).toMatchObject({ p_enabled: true, p_threshold: 0.9 });

  await page.getByTestId("start-photos").click();
  await expect(page).toHaveURL(/\/settings\/import\/batch-1$/);
  const upload = page.getByTestId("upload-pages");
  // The notice comes before anything is sent.
  await expect(upload.getByTestId("must-check")).toHaveText("Chaque ligne doit être vérifiée avant l'import.");
  await upload.getByLabel("Registre (cahier)").first().fill("2019-A");
  await upload.getByTestId("page-files").setInputFiles(PHOTO);
  await upload.getByTestId("page-number-0").fill("12");
  await upload.getByTestId("send-pages").click();
  await expect(page.getByTestId("page-1")).toContainText("2019-A");
  expect(state.uploads.some((u) => /^org\/.+\/imports\/batch-1\/[0-9a-f-]{36}\.jpg$/.test(u))).toBe(true);

  await page.getByTestId("read-1").click();
  await expect(page.getByTestId("page-1")).toContainText("2 à vérifier");
  expect(state.functionCalls.filter((c) => c.name === "register-page-read")).toHaveLength(1);
  // Read but not checked: nothing can be imported.
  await expect(page.getByTestId("import-checked")).toBeDisabled();
  expect(state.rpcCalls.filter((c) => c.name === "confirm_import_batch")).toHaveLength(0);

  await page.getByTestId("review-1").click();
  const review = page.getByTestId("review");
  await review.getByTestId("show-page").click();
  await expect(review.getByTestId("page-image")).toBeVisible();
  expect(state.access.some((a) => a.action === "import.page_open")).toBe(true);

  // Row 1 was read clearly; row 2 has unsure fields and an illegible phone, highlighted.
  const first = review.getByTestId("check-1");
  const second = review.getByTestId("check-2");
  await expect(first.getByTestId("flagged")).toHaveCount(0);
  await expect(second.getByTestId("flagged").first()).toBeVisible();
  await expect(second.getByTestId("not-checked")).toBeVisible();
  await first.getByTestId("confirm-row").click();
  await expect(review.getByTestId("check-1")).toContainText("Vérifiée");

  await review.getByTestId("check-2").getByLabel("Prénoms").fill("Synthétique Deuxième");
  await expect(review.getByTestId("check-2").getByTestId("confirm-row")).toHaveText("Confirmer la ligne corrigée");
  await review.getByTestId("check-2").getByTestId("confirm-row").click();
  await expect(review.getByTestId("check-2")).toContainText("Corrigée");

  await page.getByTestId("import-checked").click();
  await expect(page.getByTestId("import-result")).toHaveText("2 patient(s) importé(s).");
  const created = state.patients.filter((p) => p.source === "register");
  expect(created.map((p) => p.given_names)).toEqual(["Synthétique Un", "Synthétique Deuxième"]);
  expect(created.every((p) => p.register_book === "2019-A" && p.register_page === "12")).toBe(true);
  expect(state.documents.filter((d) => d.category === "register_page").map((d) => d.patient_id)).toEqual(created.map((p) => p.id));
});

test("with AI reading off, rows are typed beside the photo and nothing is sent to a reader", async ({ page }) => {
  const state = seed(REVIEWER, "clinic_admin");
  await signIn(page, state);
  await page.goto("/settings/import");
  await expect(page.getByTestId("ai-setting")).toHaveCount(0);
  await page.getByTestId("start-photos").click();
  await page.getByTestId("page-files").setInputFiles(PHOTO);
  await page.getByTestId("page-number-0").fill("3");
  await page.getByTestId("send-pages").click();
  await expect(page.getByTestId("read-1")).toHaveCount(0);
  await page.getByTestId("review-1").click();

  await page.getByTestId("add-row").click();
  const row = page.getByTestId("new-row");
  await row.getByTestId("confirm-row").click();
  await expect(row).toContainText("Choisissez le sexe.");
  await row.getByLabel("Nom de famille").fill("ESSAI");
  await row.getByLabel("Prénoms").fill("Saisie Main");
  await row.getByLabel("Sexe").selectOption("female");
  await row.getByLabel("Âge, année ou date de naissance").fill("40");
  await row.getByLabel("Ancien numéro de registre").fill("M-3");
  await row.getByTestId("confirm-row").click();
  await expect(page.getByTestId("check-1")).toContainText("Saisie");
  await page.getByTestId("import-checked").click();
  await expect(page.getByTestId("import-result")).toHaveText("1 patient(s) importé(s).");
  expect(state.functionCalls.filter((c) => c.name === "register-page-read")).toHaveLength(0);
  expect(state.patients.at(-1)).toMatchObject({ family_name: "ESSAI", register_page: "3" });

});

test("an importer without the Register import role cannot start a photo import", async ({ page }) => {
  await signIn(page, seed(ADMIN, "clinic_admin"));
  await page.goto("/settings/import");
  await expect(page.getByTestId("photos-need-access")).toBeVisible();
  await expect(page.getByTestId("start-photos")).toBeDisabled();
  await expect(page.getByTestId("template-csv")).toBeEnabled();
});

test("a person with only the Register import role finds the import and may start a photo import", async ({ page }) => {
  await signIn(page, seed(CLERK, "register_import"));
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("button", { name: "Administration" }).click();
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres" }).click();
  await expect(page).toHaveURL(/\/settings\/import$/);
  await expect(page.getByTestId("start-photos")).toBeEnabled();
  await expect(page.getByTestId("photos-need-access")).toHaveCount(0);
});

function photoBatch(state: MockState, status: string) {
  state.bulk = { ai_enabled: true, threshold: 0.8, ai_enabled_at: new Date(CLINIC_MORNING_MS).toISOString(), batches: [{
    id: "batch-1", kind: "photos", file_name: null, facility_id: state.facility.id, created_at: new Date(CLINIC_MORNING_MS).toISOString(),
    first_imported_at: null, undo_until: null, undone_at: null, undo_reason: null, row_version: 1, rows: [],
    pages: [{ id: "pg-1", position: 1, register_book: "2019-A", register_page: "7", mime_type: "image/jpeg", status, error_code: null,
      read_at: null, model: null, input_tokens: null, output_tokens: null }],
  }] };
}

test("TD-244: a batch nothing was imported from is discarded, with its page photos, and leaves the list", async ({ page }) => {
  const state = seed(REVIEWER);
  photoBatch(state, "uploaded");
  await signIn(page, state);
  await page.goto("/settings/import/batch-1");
  const card = page.getByTestId("discard-card");
  await expect(card).toContainText("les photos des pages sont supprimées");
  await card.getByTestId("discard").click();
  await card.getByTestId("discard-confirm").click();
  await expect(page).toHaveURL(/\/settings\/import$/);
  await expect(page.getByTestId("discarded")).toHaveText("Lot abandonné.");
  expect(state.removed).toEqual(["org/o/imports/batch-1/pg-1.jpg"]);
  expect(state.access.some((a) => a.action === "import.batch_discard")).toBe(true);
  expect(state.rpcCalls.find((c) => c.name === "discard_import_batch")!.body).toMatchObject({ p_batch_id: "batch-1" });
  await page.goto("/settings/import/batch-1");
  await expect(page.getByText("Ce lot a été abandonné.")).toBeVisible();
});

test("TD-244: once something was imported, the batch can only be undone, not discarded", async ({ page }) => {
  const state = seed(REVIEWER);
  photoBatch(state, "read");
  state.bulk!.batches[0]!.first_imported_at = new Date(CLINIC_MORNING_MS).toISOString();
  state.bulk!.batches[0]!.undo_until = new Date(CLINIC_MORNING_MS + 3600_000).toISOString();
  await signIn(page, state);
  await page.goto("/settings/import/batch-1");
  await expect(page.getByTestId("page-1")).toBeVisible();
  await expect(page.getByTestId("discard-card")).toHaveCount(0);
});

test("TD-245: a reading that never came back is stopped and can be tried again", async ({ page }) => {
  const state = seed(REVIEWER);
  photoBatch(state, "reading");
  await signIn(page, state);
  await page.goto("/settings/import/batch-1");
  await expect(page.getByTestId("read-1")).toHaveCount(0);
  await page.getByTestId("stop-1").click();
  await expect(page.getByTestId("stop-1")).toHaveCount(0);
  await expect(page.getByTestId("page-1")).toContainText("Lecture arrêtée");
  await expect(page.getByTestId("read-1")).toBeVisible();
  expect(state.access.some((a) => a.action === "import.page_stop")).toBe(true);
  expect(state.rpcCalls.find((c) => c.name === "stop_import_page")!.body.p_idempotency_key).toBeTruthy();
});
