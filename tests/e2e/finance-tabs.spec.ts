import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UX restructure PR 2: Finance holds Billing, Cashier, Finance and Expenses in four tabs. Synthetic data only.
const OWNER = ["clinic.settings.manage", "invoice.read", "invoice.void", "discount.approve", "cash_session.open",
  "cash_session.reconcile", "finance.reports.read", "expense.create", "expense.approve", "data.export"];

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("Finance shows Cashier, Invoices & balances, Expenses & bills and Revenue, each with its pages", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  await signIn(page, state);
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  // One Finance item in the menu, no separate Billing.
  await expect(menu.getByRole("link", { name: /^Finances|Facturation/ })).toHaveText(["Finances"]);
  await menu.getByRole("link", { name: "Finances", exact: true }).click();
  await expect(page).toHaveURL(/\/finance\/cash$/);
  const tabs = page.getByRole("navigation", { name: "Finances" }).getByRole("link");
  await expect(tabs).toHaveText(["Caisse", "Factures et soldes", "Dépenses et factures", "Recettes"]);
  await expect(page.getByRole("navigation", { name: "Caisse" }).getByRole("link")).toHaveText(["Ma caisse", "Caisses", "Écarts"]);

  await tabs.getByText("Factures et soldes").click();
  await expect(page).toHaveURL(/\/finance\/invoices$/);
  await expect(page.getByRole("heading", { name: "Visites du jour" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Liste des tarifs" })).toHaveAttribute("href", "/settings/services");

  await tabs.getByText("Dépenses et factures").click();
  await expect(page.getByRole("navigation", { name: "Dépenses et factures" }).getByRole("link")).toHaveText(["Dépenses", "Fournisseurs"]);
  await tabs.getByText("Recettes").click();
  await expect(page).toHaveURL(/\/finance\/reports$/);
  await expect(page.getByRole("navigation", { name: "Recettes" }).getByRole("link")).toHaveText(["Rapports", "Transactions", "Recettes du laboratoire"]);
  await expect(tabs.getByText("Recettes")).toHaveAttribute("aria-current", "page");

  await page.getByRole("combobox", { name: "Langue" }).selectOption("en");
  await expect(page.getByRole("navigation", { name: "Finance" }).getByRole("link"))
    .toHaveText(["Cashier", "Invoices & balances", "Expenses & bills", "Revenue"]);
});

test("the old Billing addresses open the same pages in Finance and Settings", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  await signIn(page, state);
  await page.goto("/billing?view=unpaid");
  await expect(page).toHaveURL(/\/finance\/invoices\?view=unpaid$/);
  await page.goto("/billing/services");
  await expect(page).toHaveURL(/\/settings\/services$/);
});

test("a cashier without the cash register lands on Invoices & balances", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["invoice.read", "invoice.create", "payment.record"];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await expect(page).toHaveURL(/\/finance\/invoices$/);
  await expect(page.getByRole("navigation", { name: "Finances" }).getByRole("link")).toHaveText(["Factures et soldes"]);
});
