import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Group A of billing: service catalogue (04.01) and prices (04.02).
const OWNER = ["service.catalog.manage", "price.manage", "invoice.read", "clinic.settings.manage"];

async function signIn(page: Page, state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const seedService = (state: MockState, name: string, amount: number, category = "consultation", code: string | null = null) =>
  state.services.push({ id: `svc-${state.services.length + 1}`, name, code, category, archived: false, row_version: 1,
    prices: [{ amount_minor: amount, valid_from: "2026-11-02T08:00:00Z", set_by: "Owner Synthia" }] });

test("an owner adds services with prices; they are grouped by category", async ({ page }) => {
  const state = freshState();
  await signIn(page, state, OWNER);
  // The price list is in Settings (UX restructure PR 2).
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Services et tarifs" }).click();
  await expect(page.getByRole("heading", { name: "Services et tarifs" })).toBeVisible();
  await expect(page.getByText("Aucun service pour l'instant.")).toBeVisible();

  // Checked before anything is sent.
  await page.getByRole("button", { name: "Ajouter le service" }).click();
  await expect(page.getByRole("alert")).toHaveText("Saisissez un nom de 2 à 200 caractères.");
  await page.getByLabel("Nom", { exact: true }).fill("Consultation générale");
  await page.getByLabel("Code court (facultatif)").fill("cons-g");
  await page.getByLabel("Catégorie").selectOption("consultation");
  await page.getByLabel("Prix (XAF)").fill("5 000,50");
  await page.getByRole("button", { name: "Ajouter le service" }).click();
  await expect(page.getByRole("alert")).toContainText("Saisissez un montant de 0 ou plus");
  expect(state.rpcCalls.some((c) => c.name === "create_service")).toBe(false);

  await page.getByLabel("Prix (XAF)").fill("5 000");
  await page.getByRole("button", { name: "Ajouter le service" }).click();
  await expect(page.getByTestId("service")).toHaveCount(1);
  expect(state.rpcCalls.find((c) => c.name === "create_service")!.body).toMatchObject({
    p_organization_id: ORG_ID, p_name: "Consultation générale", p_code: "cons-g", p_category: "consultation", p_amount_minor: 5000,
  });
  // The form is ready for the next one.
  await expect(page.getByLabel("Nom", { exact: true })).toHaveValue("");

  await page.getByLabel("Nom", { exact: true }).fill("Pansement simple");
  await page.getByLabel("Catégorie").selectOption("nursing");
  await page.getByLabel("Prix (XAF)").fill("1500");
  await page.getByRole("button", { name: "Ajouter le service" }).click();
  await expect(page.getByTestId("service")).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Soins infirmiers" })).toBeVisible();
  const row = page.getByTestId("service").filter({ hasText: "Consultation générale" });
  await expect(row.getByTestId("service-price")).toHaveText(/5\s000\sFCFA/);
  await expect(row).toContainText("CONS-G");

  // A name already used is refused by the server and explained.
  await page.getByLabel("Nom", { exact: true }).fill("consultation générale");
  await page.getByLabel("Catégorie").selectOption("consultation");
  await page.getByLabel("Prix (XAF)").fill("6000");
  await page.getByRole("button", { name: "Ajouter le service" }).click();
  await expect(page.getByRole("alert")).toHaveText("Ce nom est déjà utilisé. Choisissez-en un autre, ou restaurez celui qui est archivé.");
});

test("an owner changes a price; the history shows old and new prices", async ({ page }) => {
  const state = freshState();
  seedService(state, "Consultation générale", 5000);
  await signIn(page, state, OWNER);
  // The old address still works.
  await page.goto("/billing/services");
  await expect(page).toHaveURL(/\/settings\/services$/);
  const row = page.getByTestId("service").filter({ hasText: "Consultation générale" });
  await row.getByRole("button", { name: "Changer le prix Consultation générale" }).click();
  await expect(row.getByText(/Actuellement 5\s000\sFCFA/)).toBeVisible();
  await row.getByLabel("Nouveau prix (XAF)").fill("6000");
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(row.getByTestId("service-price")).toHaveText(/6\s000\sFCFA/);
  expect(state.rpcCalls.find((c) => c.name === "set_service_price")!.body).toMatchObject({ p_service_id: "svc-1", p_row_version: 1, p_amount_minor: 6000 });

  await row.getByRole("button", { name: "Historique des prix Consultation générale" }).click();
  const history = row.getByRole("list", { name: "Historique des prix" }).getByRole("listitem");
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText(/6\s000\sFCFA.*actuel/);
  await expect(history.nth(1)).toContainText(/5\s000\sFCFA.*Owner Synthia/);
});

test("an owner edits, archives and restores a service; a colleague's change is shown, not overwritten", async ({ page }) => {
  const state = freshState();
  seedService(state, "Injection", 1000, "nursing");
  await signIn(page, state, OWNER);
  await page.goto("/settings/services");
  const row = page.getByTestId("service").filter({ hasText: "Injection" });
  await row.getByRole("button", { name: "Modifier Injection" }).click();
  await row.getByLabel("Nom").fill("Injection IM");
  // Meanwhile a colleague changed the service.
  state.services[0]!.row_version = 2;
  state.services[0]!.name = "Injection intramusculaire";
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Quelqu'un a modifié ce service entre-temps.")).toBeVisible();
  await expect(page.getByTestId("service")).toContainText("Injection intramusculaire");

  // The form stays open so the person can check and decide; here they archive the service instead.
  await page.getByTestId("service").getByRole("button", { name: "Archiver le service" }).click();
  await expect(page.getByTestId("service")).toHaveCount(0);
  await page.getByRole("button", { name: "Services archivés (1)" }).click();
  await page.getByRole("button", { name: "Restaurer Injection intramusculaire" }).click();
  await expect(page.getByTestId("service")).toHaveCount(1);
});

test("a cashier sees services and prices but cannot change them", async ({ page }) => {
  const state = freshState();
  seedService(state, "Consultation générale", 5000);
  await signIn(page, state, ["invoice.read", "invoice.create", "payment.record"]);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Visites du jour" })).toBeVisible();
  await page.getByRole("link", { name: "Liste des tarifs" }).click();
  await expect(page).toHaveURL(/\/settings\/services$/);
  await expect(page.getByText("Seuls le propriétaire ou un administrateur peuvent les modifier.")).toBeVisible();
  await expect(page.getByTestId("service-price")).toHaveText(/5\s000\sFCFA/);
  await expect(page.getByRole("heading", { name: "Ajouter un service" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Changer le prix|Modifier/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Historique des prix Consultation générale" })).toBeVisible();
});

test("staff without billing permissions see no billing menu and are sent away from the page", async ({ page }) => {
  const state = freshState();
  await signIn(page, state, ["patient.read", "patient.create"]);
  await expect(page.getByRole("link", { name: "Finances", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Paramètres", exact: true })).toHaveCount(0);
  await page.goto("/settings/services");
  await expect(page).toHaveURL(/\/today$/);
});
