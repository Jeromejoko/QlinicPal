import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

/* 11.12: the Ministry's monthly report. Set the site's DHIS2 id, start from the example form, prepare a month, correct a
   figure, the owner approves, the DHIS2 file holds the figures. Synthetic data only: counts, no patients. */
const REPORTER = ["report.government.manage", "reports.operational.read", "clinic.settings.manage"];

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

function seed(state: MockState, roleKey = "owner") {
  state.hasClinic = true;
  state.roleKey = roleKey;
  state.permissions = REPORTER;
  state.gov = { units: {}, forms: [], reports: [], exports: [], counts: { "Consultations — femmes 5 ans et plus": 37, "Paludisme confirmé": 9 } };
}

test("the owner sets up the form, prepares a month, corrects, approves and downloads the DHIS2 file", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);

  // Settings → Government reporting: the site's org unit id (a wrong one is refused), then the example form.
  await page.goto("/settings");
  await page.getByRole("link", { name: "Rapports au ministère" }).click();
  await expect(page.getByRole("heading", { name: "Rapports au ministère (DHIS2)", level: 2 })).toBeVisible();
  const unit = page.getByTestId("org-unit-ESP");
  await unit.getByLabel(/Identifiant d'unité DHIS2/).fill("123");
  await unit.getByRole("button", { name: "Enregistrer" }).click();
  await expect(unit).toContainText("Un identifiant DHIS2 a 11 lettres et chiffres");
  await unit.getByLabel(/Identifiant d'unité DHIS2/).fill("DiszpKrYNg8");
  await unit.getByRole("button", { name: "Enregistrer" }).click();
  await expect(unit.getByRole("status")).toHaveText("Enregistré.");
  expect(state.gov!.units["f-1"]).toBe("DiszpKrYNg8");

  await page.getByTestId("start-example").click();
  await expect(page.getByRole("heading", { name: "Formulaire de rapport", level: 2 })).toBeVisible();
  await expect(page.getByText("Ceci est un exemple, pas le formulaire officiel.")).toBeVisible();
  const lines = page.getByTestId("line");
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(0).getByTestId("rule-summary")).toHaveText("Visites · Consultation · Femme · 5 ans et plus");
  await expect(lines.nth(2).getByTestId("rule-summary")).toHaveText("Saisi à la main chaque mois");
  // A DHIS2 id on each counted line, and save.
  await lines.nth(0).getByLabel("Identifiant de l'élément de données").fill("FTRrcoaog83");
  await lines.nth(1).getByLabel("Identifiant de l'élément de données").fill("fbfJHSPpUQD");
  await lines.nth(2).getByLabel("Identifiant de l'élément de données").fill("x2RGb3hPmRk");
  await page.getByTestId("save-form").click();
  await expect(page.getByText("Formulaire enregistré.")).toBeVisible();

  // Reports → Government reports: prepare last month.
  await page.goto("/reports");
  await page.getByTestId("gov-reports-link").click();
  await expect(page.getByRole("heading", { name: "Rapports au ministère", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Préparer le rapport" }).click();
  await expect(page.getByTestId("report-status")).toHaveText("Brouillon");
  const rows = page.getByTestId("report-line");
  await expect(rows.nth(0).getByTestId("figure")).toHaveText("37");
  await expect(rows.nth(2).getByTestId("figure")).toHaveText("—");
  await expect(page.getByText("1 diagnostics ont été signés ce mois-ci sans code CIM-10")).toBeVisible();
  // TD-262: patients imported from the paper register were seen before, so they are not new.
  await expect(page.getByTestId("warn-imported")).toHaveText(
    "3 patients ont été importés du registre papier ce mois-ci : déjà vus avant, ils ne sont pas comptés comme nouveaux.");

  // The malaria tests are typed by hand; a correction needs a reason.
  await rows.nth(2).getByRole("button", { name: "Corriger" }).click();
  const correct = page.getByTestId("correct-form");
  await correct.getByLabel("Chiffre").fill("14");
  await correct.getByRole("button", { name: "Enregistrer le chiffre" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await correct.getByLabel("Motif").fill("Registre du laboratoire");
  await correct.getByRole("button", { name: "Enregistrer le chiffre" }).click();
  await expect(rows.nth(2).getByTestId("figure")).toHaveText("14");
  await expect(rows.nth(2)).toContainText("Corrigé par Aline Mbarga : Registre du laboratoire");

  // No file from a draft; the owner approves.
  await expect(page.getByTestId("download-json")).toHaveCount(0);
  page.once("dialog", (d) => void d.accept());
  await page.getByTestId("approve").click();
  await expect(page.getByTestId("report-status")).toHaveText("Approuvé");
  await expect(page.getByTestId("approved-by")).toContainText("Approuvé par Aline Mbarga");
  await expect(page.getByRole("button", { name: "Corriger", exact: true })).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-json").click()]);
  expect(download.suggestedFilename()).toMatch(/^ESP-\d{6}-v1\.json$/);
  const file = JSON.parse(await readFile((await download.path())!, "utf8")) as Record<string, unknown>;
  expect(file).toMatchObject({ orgUnit: "DiszpKrYNg8", dataValues: [
    { dataElement: "FTRrcoaog83", value: "37" }, { dataElement: "fbfJHSPpUQD", value: "9" }, { dataElement: "x2RGb3hPmRk", value: "14" }] });
  expect(String(file.period)).toMatch(/^\d{6}$/);
  expect(state.gov!.exports).toEqual([expect.objectContaining({ p_version: 1, p_format: "json" })]);

  // A later correction makes version 2; version 1 stays approved.
  await page.getByTestId("revise").click();
  await page.getByLabel("Pourquoi faut-il le corriger ?").fill("Consultations du samedi oubliées");
  await page.getByRole("button", { name: "Commencer la version 2" }).click();
  await expect(page.getByTestId("report-status")).toHaveText("Brouillon");
  await expect(rows.nth(2).getByTestId("figure")).toHaveText("14");
  await page.getByLabel("Versions").selectOption("1");
  await expect(page.getByTestId("report-status")).toHaveText("Approuvé");
});

test("a clinic admin prepares and corrects but cannot approve; others have no link", async ({ page }) => {
  const state = freshState();
  seed(state, "clinic_admin");
  await signIn(page, state);
  await page.goto("/settings/government");
  await page.getByTestId("start-example").click();
  await expect(page.getByTestId("line")).toHaveCount(3);
  await page.goto("/reports/government");
  await page.getByRole("button", { name: "Préparer le rapport" }).click();
  await expect(page.getByTestId("report-status")).toHaveText("Brouillon");
  await expect(page.getByTestId("approve")).toHaveCount(0);
  await expect(page.getByTestId("owner-only")).toHaveText("Seul le propriétaire peut approuver.");
  expect(state.rpcCalls.some((c) => c.name === "approve_health_report")).toBe(false);
});

test("without the right, no tab, no link, and the pages send people back", async ({ page }) => {
  const state = freshState();
  seed(state);
  state.permissions = ["reports.operational.read", "clinic.settings.manage"];
  await signIn(page, state);
  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: "Rapports", level: 1 })).toBeVisible();
  await expect(page.getByTestId("gov-reports-link")).toHaveCount(0);
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: "Rapports au ministère" })).toHaveCount(0);
  await page.goto("/reports/government");
  await expect(page).toHaveURL(/\/reports$/);
  await page.goto("/settings/government");
  await expect(page).toHaveURL(/\/settings$/);
});
