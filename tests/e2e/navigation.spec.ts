import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UX restructure PR 5: eight menu items and a closed Admin group, the clinic at the top, and a patient search in the header.
// Synthetic data only.
async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

function as(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  return state;
}

test("the owner sees the items in the order of a patient's day, then Reports and a closed Admin group", async ({ page }) => {
  await signIn(page, as(["clinic.settings.manage", "staff.manage", "patient.read", "patient.create", "queue.manage",
    "appointment.manage", "invoice.read", "invoice.void", "finance.reports.read", "stock.read", "lab.catalog.manage",
    "lab.worklist.read", "reports.operational.read", "clinical.read", "clinical.write"]));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(page.getByTestId("shell-clinic")).toHaveText("Clinique Espoir");
  // No clinic logo yet: the QlinicPal mark is shown instead.
  await expect(menu.getByTestId("brand-mark")).toBeVisible();
  await expect(menu.getByRole("link")).toHaveText(["Clinique Espoir", "Aujourd'hui", "Rendez-vous", "File d'attente", "Patients",
    "Laboratoire", "Pharmacie", "Stock", "Finances", "Rapports"]);
  // The page you are on is marked.
  await expect(menu.getByRole("link", { name: "Aujourd'hui" })).toHaveAttribute("aria-current", "page");

  // Admin opens on a click and shows Staff and Settings; it stays open on its pages.
  const admin = menu.getByRole("button", { name: "Administration" });
  await expect(admin).toHaveAttribute("aria-expanded", "false");
  await admin.click();
  await expect(menu.getByRole("group", { name: "Administration" }).getByRole("link")).toHaveText(["Personnel", "Paramètres"]);
  await menu.getByRole("link", { name: "Paramètres" }).click();
  await expect(admin).toHaveAttribute("aria-expanded", "true");
  await menu.getByRole("link", { name: "Patients", exact: true }).click();
  await expect(admin).toHaveAttribute("aria-expanded", "false");

  // UAT-24, 30, 31: no tabs on Patients; follow-up and segments are filters; the old addresses still work.
  await expect(page.getByRole("navigation", { name: "Patients" })).toHaveCount(0);
  await expect(page.getByLabel("Suivi à faire")).toBeVisible();
  await expect(page.getByRole("button", { name: "Plus de filtres" })).toBeVisible();
  await page.goto("/chronic");
  await expect(page).toHaveURL(/\/patients\?followup=14$/);
  await expect(page.getByLabel("Suivi à faire")).toHaveValue("14");

  await page.getByRole("combobox", { name: "Langue" }).selectOption("en");
  await expect(menu.getByRole("link", { name: "Queue" })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Today" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Admin" })).toBeVisible();
});

test("each role sees only its items", async ({ page }) => {
  await signIn(page, as(["patient.read", "patient.create", "queue.manage", "appointment.manage", "invoice.read"]));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(menu.getByRole("link")).toHaveText(["Clinique Espoir", "Aujourd'hui", "Rendez-vous", "File d'attente", "Patients"]);
  // A receptionist has no finance work: no Finance; Settings opens on the service price list, read-only.
  await menu.getByRole("button", { name: "Administration" }).click();
  await menu.getByRole("link", { name: "Paramètres" }).click();
  await expect(page).toHaveURL(/\/settings\/services$/);
  await expect(page.getByRole("navigation", { name: "Paramètres" }).getByRole("link")).toHaveText(["Services et tarifs"]);
  // No chronic follow-up tab without clinical access.
  await menu.getByRole("link", { name: "Patients", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Patients" })).toHaveCount(0);
});

test("the header search opens the patient list with the search filled in, and is not repeated on that list", async ({ page }) => {
  await signIn(page, as(["patient.read", "patient.create", "queue.manage"]));
  const quick = page.getByRole("combobox", { name: "Recherche rapide de patient" });
  await quick.fill("ebode");
  await quick.press("Enter");
  await expect(page).toHaveURL(/\/patients\?q=ebode$/);
  await expect(page.getByRole("searchbox", { name: "Rechercher un patient" })).toHaveValue("ebode");
  await expect(quick).toHaveCount(0);
});

test("UAT-52: the header search shows matches while typing; nothing opens by itself; a click opens the record", async ({ page }) => {
  const state = as(["patient.read", "patient.create", "queue.manage"]);
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "EBODE", given_names: "Fictif", sex: "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  await signIn(page, state);
  const quick = page.getByRole("combobox", { name: "Recherche rapide de patient" });
  await quick.fill("ebo");
  const results = page.getByTestId("quick-results");
  await expect(results.getByRole("option").first()).toBeVisible();
  // Still on the same page: a match is never opened without a click or Enter on it.
  await expect(page).not.toHaveURL(/\/patients/);
  await quick.press("ArrowDown");
  await expect(results.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await quick.press("Enter");
  await expect(page).toHaveURL(/\/patients\/p-1$/);
  // Nothing found: says so.
  await page.goto("/today");
  await page.getByRole("combobox", { name: "Recherche rapide de patient" }).fill("zzqx");
  await expect(page.getByTestId("quick-no-match")).toContainText("Aucun patient ne correspond.");
});

test("people who may not read patients have no header search", async ({ page }) => {
  await signIn(page, as(["lab.worklist.read"]));
  await expect(page.getByRole("combobox", { name: "Recherche rapide de patient" })).toHaveCount(0);
});
