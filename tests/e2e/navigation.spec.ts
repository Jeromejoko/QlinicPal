import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";
import { chooseLanguage } from "./menu";

// Screen standard, phase 5 (ADR 0015): two groups, small numbers, the person's name menu; the clinic at the top and a patient search in the header.
// Synthetic data only.
async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}

function as(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  return state;
}

test("the owner sees two groups, Patients and Clinic; Staff is a part of Settings", async ({ page }) => {
  await signIn(page, as(["clinic.settings.manage", "staff.manage", "patient.read", "patient.create", "queue.manage",
    "appointment.manage", "invoice.read", "invoice.void", "finance.reports.read", "stock.read", "pharmacy.dispense", "lab.catalog.manage",
    "lab.worklist.read", "reports.operational.read", "clinical.read", "clinical.write"]));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(page.getByTestId("shell-clinic")).toHaveText("Clinique Espoir");
  // No clinic logo yet: the QlinicPal mark is shown instead.
  await expect(menu.getByTestId("brand-mark")).toBeVisible();
  await expect(menu.getByRole("group", { name: "Patients" }).getByRole("link")).toHaveText(["Accueil", "Aujourd'hui", "Rendez-vous",
    "Patients", "Laboratoire", "Pharmacie"]);
  await expect(menu.getByRole("group", { name: "Clinique" }).getByRole("link")).toHaveText(["Stock", "Finances", "Rapports", "Paramètres"]);
  // The page you are on is marked.
  await expect(menu.getByRole("link", { name: "Accueil" })).toHaveAttribute("aria-current", "page");
  await expect(menu.locator("[aria-current=page]")).toHaveCount(1);

  await menu.getByRole("link", { name: "Paramètres" }).click();
  await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Personnel" }).click();
  await expect(page).toHaveURL(/\/staff$/);
  await expect(menu.getByRole("link", { name: "Paramètres" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Personnel" })).toHaveAttribute("aria-current", "page");
  await menu.getByRole("link", { name: "Patients", exact: true }).click();

  // UAT-24, 30, 31: no tabs on Patients; follow-up and segments are filters; the old addresses still work.
  await expect(page.getByRole("navigation", { name: "Patients" })).toHaveCount(0);
  await expect(page.getByLabel("Suivi à faire")).toBeVisible();
  await expect(page.getByRole("button", { name: "Plus de filtres" })).toBeVisible();
  await page.goto("/chronic");
  await expect(page).toHaveURL(/\/patients\?followup=14$/);
  await expect(page.getByLabel("Suivi à faire")).toHaveValue("14");

  await chooseLanguage(page, "en");
  await expect(menu.getByRole("link", { name: "Queue" })).toHaveCount(0);
  await expect(menu.getByRole("link", { name: "Today" })).toBeVisible();
  await expect(menu.getByRole("group", { name: "Clinic" })).toBeVisible();
});

test("each role sees only its items", async ({ page }) => {
  await signIn(page, as(["patient.read", "patient.create", "queue.manage", "appointment.manage", "invoice.read"]));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(menu.getByRole("link")).toHaveText(["Clinique Espoir", "Accueil", "Aujourd'hui", "Rendez-vous", "Patients"]);
  // A receptionist changes nothing in Settings: the price list and the staff list, read-only, are under their name.
  await page.getByTestId("name-menu").click();
  const mine = page.locator("#name-menu");
  await expect(mine.getByRole("link")).toHaveText(["Mon compte", "Services et tarifs", "Personnel"]);
  await mine.getByRole("link", { name: "Services et tarifs" }).click();
  await expect(page).toHaveURL(/\/settings\/services$/);
  await expect(mine).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Paramètres" }).getByRole("link")).toHaveText(["Services et tarifs", "Personnel"]);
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

const APPROVER = ["clinic.settings.manage", "queue.manage", "appointment.manage", "invoice.read", "discount.approve", "expense.approve", "expense.create",
  "cash_session.reconcile", "stock.read", "stock.adjust.approve", "pharmacy.dispense"];
const waiting = (state: MockState) => {
  state.dashboard = { management: { stock: { low: 3, expiring: 0 } }, approvals: { billing: 1, expenses: 2, stock_adjustments: 1 } };
  state.toGive = 4;
  return state;
};

test("the small numbers lead to the page where something waits; zero is not shown", async ({ page }) => {
  await signIn(page, waiting(as(APPROVER)));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  const count = (name: string) => menu.getByRole("link", { name: new RegExp(`^${name}`) }).getByTestId("count");
  await expect(count("Stock")).toHaveText("4 à traiter");
  await expect(count("Finances")).toHaveText("3 à traiter");
  await expect(count("Pharmacie")).toHaveText("4 à traiter");
  await expect(menu.getByTestId("count")).toHaveCount(3);
  await expect(page.getByRole("main").getByTestId("count")).toHaveCount(0);

  await menu.getByRole("link", { name: /^Finances/ }).click();
  const tabs = page.getByRole("navigation", { name: "Finances" });
  await expect(tabs.getByRole("link", { name: /^Factures/ }).getByTestId("count")).toHaveText("1 à traiter");
  await tabs.getByRole("link", { name: /^Dépenses/ }).click();
  await expect(page).toHaveURL(/\/finance\/expenses$/);
  await expect(page.getByTestId("count")).not.toHaveCount(3);

  await menu.getByRole("link", { name: /^Stock/ }).click();
  const more = page.getByRole("navigation", { name: "Stock" }).getByRole("button", { name: /^Plus/ });
  await expect(more.getByTestId("count")).toHaveText("4 à traiter");
  await more.click();
  await expect(page.getByRole("link", { name: /^Alertes/ }).getByTestId("count")).toHaveText("3 à traiter");
});

test("TD-321: with a database older than the app, the numbers come from the older commands", async ({ page }) => {
  const state = waiting(as(APPROVER));
  state.oldMenu = true;
  await signIn(page, state);
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(menu.getByTestId("count")).toHaveText(["4 à traiter", "3 à traiter"]);
});

test("the name menu closes with Escape or a click outside, and signs out", async ({ page }) => {
  await signIn(page, as(["queue.manage"]));
  const button = page.getByTestId("name-menu");
  const panel = page.locator("#name-menu");
  await button.click();
  await expect(panel.getByRole("combobox", { name: "Langue" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.getByRole("main").click({ position: { x: 5, y: 5 } });
  await expect(panel).toHaveCount(0);
  await button.click();
  await panel.getByRole("button", { name: "Se déconnecter" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
});

test("on a phone the menu is one row, and the name menu stays on the screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, waiting(as(APPROVER)));
  await page.getByTestId("name-menu").click();
  const box = (await page.locator("#name-menu").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
