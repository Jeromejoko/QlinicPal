import { expect, test, type Locator, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 5 (docs/feature-specs/uat-batch5-patients-list.md): one patient list. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage"];
const ADMIN = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "patient.read", "patient.create", "patient.merge",
  "patient.import_bulk", "clinical.read", "clinical.write"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [["NKEMELU", "Grace", "+237677000001"], ["NKEMELU", "Gracia", "+237677000001"], ["BELLO", "Fictif", null]]
    .map(([family, given, phone], i) => ({
      id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i === 2 ? "male" : "female",
      date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: phone ?? null, created_at: new Date(2026, 0, i + 1).toISOString(),
      status: "active", ids: [],
    }));
}

async function signIn(page: Page, state: MockState, language: "fr" | "en" = "fr") {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  if (language === "en") {
    await page.getByRole("group", { name: "Langue" }).getByRole("button", { name: "English" }).click();
    await page.getByLabel("Email", { exact: true }).fill("aline@example.test");
    await page.getByLabel("Password", { exact: true }).fill("correct-horse");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible();
    return;
  }
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const box = async (l: Locator) => (await l.boundingBox())!;
const middle = async (l: Locator) => { const b = await box(l); return b.y + b.height / 2; };

test("UAT-24: Register a patient is the only button, top right beside the title; no tabs", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  await page.goto("/patients");
  const main = page.getByRole("main");
  const title = main.getByRole("heading", { name: "Patients", level: 1 });
  const register = main.getByRole("link", { name: "Enregistrer un patient" });
  await expect(register).toBeVisible();
  expect(Math.abs((await middle(register)) - (await middle(title)))).toBeLessThan(4);
  expect((await box(register)).x).toBeGreaterThan((await box(title)).x + 200);
  for (const gone of ["Doublons possibles", "Importer en masse", "Ajouter depuis le registre"]) {
    await expect(main.getByRole("link", { name: gone })).toHaveCount(0);
  }
  await expect(page.getByRole("navigation", { name: "Patients" })).toHaveCount(0);
});

test("UAT-25: search, then small Sex, Age and Order filters on one line, with no box; on a phone they fold under the search", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients");
  const filters = page.getByTestId("patient-filters");
  const search = page.getByRole("searchbox", { name: "Rechercher un patient" });
  const sex = page.getByLabel("Sexe", { exact: true });
  const age = page.getByLabel("Âge", { exact: true });
  const order = page.getByLabel("Ordre", { exact: true });
  const line = await middle(search);
  for (const f of [sex, age, order]) expect(Math.abs((await middle(f)) - line)).toBeLessThan(3);
  // No box around them, and the table right under.
  await expect(filters).not.toHaveClass(/border|shadow|bg-surface/);
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  expect((await box(table)).y - ((await box(filters)).y + (await box(filters)).height)).toBeLessThan(80);
  // Filtering still works from the small filters.
  await sex.selectOption("male");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(page).toHaveURL(/sex=male/);

  await page.setViewportSize({ width: 375, height: 760 });
  await expect(search).toBeVisible();
  for (const f of [sex, age, order]) {
    expect((await box(f)).y).toBeGreaterThan((await box(search)).y + 20);
    expect((await box(f)).height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("UAT-26: the duplicate tag is for staff who may merge; reception sees none and asks nothing", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients");
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(4);
  await expect(page.getByTestId("duplicate-tag")).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "possible_duplicate_patients")).toBe(false);
});

test("UAT-26: both records with the same phone carry the tag; on a phone too", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  await page.goto("/patients");
  const cards = page.getByRole("list").filter({ hasText: "NKEMELU" });
  await expect(cards.getByTestId("duplicate-tag")).toHaveCount(2);
  await expect(cards.getByRole("listitem").filter({ hasText: "BELLO" }).getByTestId("duplicate-tag")).toHaveCount(0);
  await cards.getByRole("link", { name: "Comparer NKEMELU Grace avec l'autre dossier" }).click();
  await expect(page).toHaveURL(/\/patients\/merge\?a=p-1&b=p-2&from=list$/);
});

test("UAT-27: registering someone already on file shows who, before saving; Use this patient opens their record", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/new");
  await page.getByLabel("Nom", { exact: true }).fill("Diallo");
  await page.getByLabel("Prénoms").fill("Fictive");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByLabel("Téléphone", { exact: true }).fill("677 00 00 01");
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  const same = page.getByTestId("same-patient");
  await expect(same.getByTestId("same-patient-row")).toHaveCount(2);
  await expect(same).toContainText("NKEMELU Grace");
  await expect(same).toContainText("+237 677 00 00 01");
  expect(state.rpcCalls.some((c) => c.name === "register_patient")).toBe(false);
  await same.getByTestId("same-patient-row").filter({ hasText: "Grace" }).getByRole("button", { name: "Utiliser ce patient" }).click();
  await expect(page).toHaveURL(/\/patients\/p-1$/);
  expect(state.rpcCalls.some((c) => c.name === "register_patient")).toBe(false);
});

test("UAT-28: reception has no bulk import and no Settings", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(menu.getByRole("link", { name: "Paramètres" })).toHaveCount(0);
  await page.goto("/settings/import");
  await expect(page.getByTestId("start-photos")).toHaveCount(0);
});

test("UAT-29: Add from register is an option of Register a patient; reception without patient reading has none", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.create"]);
  await signIn(page, state);
  await page.goto("/patients/new");
  await expect(page.getByRole("heading", { name: "Enregistrer un patient" })).toBeVisible();
  await expect(page.getByTestId("register-mode")).toHaveCount(0);
  await page.goto("/patients/from-register");
  await expect(page.getByTestId("imp-form")).toHaveCount(0);
});

test("UAT-24, 25 in English: one button and the small filters", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state, "en");
  await page.goto("/patients");
  await expect(page.getByRole("main").getByRole("link", { name: "Register a patient" })).toBeVisible();
  await expect(page.getByLabel("Follow-up due")).toBeVisible();
  await page.getByRole("button", { name: "More filters" }).click();
  await expect(page.getByTestId("more-filters")).toContainText("Save this filter");
  await page.getByLabel("Follow-up due").selectOption({ label: "Due within 30 days" });
  await expect(page).toHaveURL(/followup=30/);
  await expect(page.getByRole("button", { name: /More filters/ })).toHaveCount(0);
});
