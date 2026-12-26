import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 18: catalogue, locations, stock in and out with batches (08.01-08.05, 08.07). Synthetic data only.
export const STORE = ["stock.read", "stock.movement.post", "procurement.manage", "expense.create"];
const NURSE = ["stock.read", "stock.movement.post"];
const SOON = new Date(CLINIC_MORNING_MS + 60 * 86400000).toISOString().slice(0, 10);
const LATER = new Date(CLINIC_MORNING_MS + 400 * 86400000).toISOString().slice(0, 10);
const PAST = new Date(CLINIC_MORNING_MS - 3 * 86400000).toISOString().slice(0, 10);

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const baseSetup = () => ({
  categories: [{ id: "scat-1", name: "Médicaments", archived: false, row_version: 1 },
    { id: "scat-2", name: "Consommables", archived: false, row_version: 1 }],
  items: [] as Record<string, unknown>[], locations: [] as Record<string, unknown>[],
  departments: [{ id: "d-1", facility_id: "f-1", name: "Soins infirmiers" }],
  suppliers: [{ id: "sup-1", name: "Pharma Distribution SARL" }],
});
const para = { id: "item-1", name: "Paracétamol 500 mg", code: "PARA500", unit: "boîte", category_id: "scat-1",
  category_name: "Médicaments", tracks_batches: true, min_level: 10, archived: false, row_version: 1 };
const store = { id: "loc-1", facility_id: "f-1", site_name: "Clinique Espoir", name: "Magasin central", kind: "store",
  department_id: null, department_name: null, archived: false, row_version: 1 };

test("the storekeeper sets up an item and a location", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = STORE;
  state.stockSetup = baseSetup();
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Stock", exact: true }).click();
  await expect(page.getByText("Aucun article pour l'instant.")).toBeVisible();
  await page.getByRole("button", { name: /^Plus/ }).click();
  await page.getByRole("link", { name: "Catalogue", exact: true }).click();

  const items = page.getByRole("region", { name: "Articles" });
  await items.getByRole("button", { name: "Nouvel article" }).click();
  const form = items.getByRole("form", { name: "Nouvel article" });
  await form.getByRole("button", { name: "Enregistrer l'article" }).click();
  await expect(form.getByRole("alert")).toHaveText("Saisissez un nom de 2 caractères au moins.");
  await form.getByLabel("Nom de l'article").fill("Paracétamol 500 mg");
  await form.getByLabel("Code (facultatif)").fill("PARA500");
  await form.getByLabel("Catégorie").selectOption("Médicaments");
  await form.getByLabel("Unité (boîte, comprimé, ml…)").fill("boîte");
  await form.getByLabel("Seuil minimum (facultatif)").fill("10");
  await form.getByRole("button", { name: "Enregistrer l'article" }).click();
  await expect(items.getByTestId("items").getByRole("row", { name: /Paracétamol 500 mg/ })).toContainText("Lot et péremption");
  expect(state.rpcCalls.find((c) => c.name === "save_inventory_item")!.body).toMatchObject({ p_code: "PARA500", p_unit: "boîte",
    p_tracks_batches: true, p_min_level: 10, p_category_id: "scat-1" });

  const locations = page.getByRole("region", { name: "Emplacements" });
  await locations.getByLabel("Nom de l'emplacement").fill("Salle de soins");
  await locations.getByLabel("Type").selectOption("Salle de soins");
  await locations.getByLabel("Service (facultatif)").selectOption("Soins infirmiers");
  await locations.getByRole("button", { name: "Ajouter l'emplacement" }).click();
  await expect(locations.getByTestId("locations")).toContainText("Salle de soins · Salle de soins · Clinique Espoir · Soins infirmiers");
  await locations.getByLabel("Nom de l'emplacement").fill("salle de soins");
  await locations.getByRole("button", { name: "Ajouter l'emplacement" }).click();
  await expect(locations.getByRole("alert")).toHaveText("Un emplacement de ce site porte déjà ce nom.");
});

test("stock comes in with batches and goes out first-to-expire first", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = STORE;
  state.stockSetup = { ...baseSetup(), items: [{ ...para }], locations: [{ ...store }] };
  state.stockLots = [{ lot_id: "lot-old", location_id: "loc-1", item_id: "item-1", batch_number: "EXP-0", expiry_date: PAST, quantity: 4 }];
  await signIn(page, state);
  await page.goto("/stock/move");

  const inForm = page.getByRole("form", { name: "Entrée en stock" });
  await expect(inForm.getByLabel("Emplacement")).toHaveValue("loc-1"); // only one location
  await inForm.getByLabel("Article").selectOption("Paracétamol 500 mg (PARA500)");
  await inForm.getByLabel("Quantité (boîte)").fill("30");
  await inForm.getByRole("button", { name: "Enregistrer l'entrée" }).click();
  await expect(inForm.getByRole("alert")).toHaveText("Saisissez le numéro de lot et la date de péremption.");
  await inForm.getByLabel("Lot").fill("late-2");
  await inForm.getByLabel("Date de péremption").fill(LATER);
  await inForm.getByLabel("Coût unitaire (facultatif)").fill("150");
  await inForm.getByLabel("Fournisseur").selectOption("Pharma Distribution SARL");
  await inForm.getByRole("button", { name: "Enregistrer l'entrée" }).click();
  const done = page.getByRole("region", { name: "Enregistré" });
  await expect(done).toContainText("Paracétamol 500 mg reçu dans Magasin central");
  await expect(done).toContainText("Maintenant en stock ici : 34 boîte");
  expect(state.rpcCalls.find((c) => c.name === "receive_stock")!.body).toMatchObject({ p_quantity: 30, p_batch_number: "late-2",
    p_unit_cost_minor: 150, p_supplier_id: "sup-1" });
  await inForm.getByLabel("Quantité (boîte)").fill("20,5");
  await inForm.getByLabel("Lot").fill("SOON-1");
  await inForm.getByLabel("Date de péremption").fill(SOON);
  await inForm.getByRole("button", { name: "Enregistrer l'entrée" }).click();
  await expect(done).toContainText("Maintenant en stock ici : 54,5 boîte");

  await page.getByRole("button", { name: "Sortie de stock" }).click();
  const outForm = page.getByRole("form", { name: "Sortie de stock" });
  await outForm.getByLabel("Article").selectOption("Paracétamol 500 mg (PARA500)");
  await expect(outForm.getByRole("status")).toContainText("Disponible ici : 50,5 boîte");
  await expect(outForm.getByRole("status")).toContainText("4 périmé(s)");
  await outForm.getByLabel("Quantité (boîte)").fill("25");
  await outForm.getByLabel("Motif", { exact: true }).selectOption("Remis à un service");
  await outForm.getByRole("button", { name: "Enregistrer la sortie" }).click();
  await expect(outForm.getByRole("alert")).toHaveText("Choisissez le service.");
  await outForm.getByLabel("Service").selectOption("Soins infirmiers");
  await outForm.getByRole("button", { name: "Enregistrer la sortie" }).click();
  await expect(done).toContainText("Paracétamol 500 mg sorti de Magasin central");
  await expect(done).toContainText("20,5 boîte · Lot SOON-1");
  await expect(done).toContainText("4,5 boîte · Lot LATE-2");
  expect(state.rpcCalls.find((c) => c.name === "issue_stock")!.body).toMatchObject({ p_quantity: 25, p_lot_id: null,
    p_reason: "department", p_department_id: "d-1" });
  await outForm.getByLabel("Quantité (boîte)").fill("100");
  await outForm.getByLabel("Motif", { exact: true }).selectOption("Utilisé pour les soins");
  await outForm.getByRole("button", { name: "Enregistrer la sortie" }).click();
  await expect(outForm.getByRole("alert")).toHaveText("Pas assez de stock ici (les lots périmés ne comptent pas).");

  // On hand, with batches; and the ledger.
  await page.getByRole("link", { name: "En stock" }).click();
  const row = page.getByTestId("on-hand").getByRole("row", { name: /Paracétamol 500 mg/ }).first();
  await expect(row).toContainText("29,5 boîte");
  await expect(row).toContainText("4 périmé(s)");
  await expect(row.getByRole("button", { name: "Lots Paracétamol 500 mg" })).toHaveText("2 lot(s)");
  await row.getByRole("button", { name: "Lots Paracétamol 500 mg" }).click();
  const lots = page.getByRole("table", { name: "Lots Paracétamol 500 mg" });
  await expect(lots.getByRole("row", { name: /EXP-0/ })).toContainText("Périmé");
  await expect(lots.getByRole("row", { name: /LATE-2/ })).toContainText("25,5 boîte");
  await page.getByRole("button", { name: /^Plus/ }).click();
  await page.getByRole("link", { name: "Mouvements" }).click();
  const ledger = page.getByTestId("movements");
  await expect(ledger.getByRole("row")).toHaveCount(5);
  await expect(ledger.getByRole("row", { name: /Remis à un service · Soins infirmiers/ })).toHaveCount(2);
  await expect(ledger.getByRole("row", { name: /LATE-2.*Pharma Distribution SARL/ }).filter({ hasText: "+30" }))
    .toContainText("150 FCFA l'unité");
});

test("a nurse moves stock but does not see the catalogue", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = NURSE;
  state.stockSetup = { ...baseSetup(), items: [{ ...para }], locations: [{ ...store }] };
  await signIn(page, state);
  await page.goto("/stock");
  await page.getByRole("button", { name: /^Plus/ }).click();
  await expect(page.getByRole("link", { name: "Entrées et sorties" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Catalogue", exact: true })).toHaveCount(0);
  await page.goto("/stock/setup");
  await expect(page).toHaveURL(/\/stock$/);
});

test("backlog task 6: an item without batch tracking says 'not tracked' and counts locations, not batches", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = STORE;
  state.stockSetup = { ...baseSetup(), items: [{ ...para, tracks_batches: false }], locations: [{ ...store }] };
  state.stockLots = [{ lot_id: "lot-1", location_id: "loc-1", item_id: "item-1", batch_number: null, expiry_date: null, quantity: 12 }];
  await signIn(page, state);
  await page.goto("/stock");
  const row = page.getByTestId("on-hand").getByRole("row", { name: /Paracétamol 500 mg/ }).first();
  await expect(row.getByRole("button", { name: "Lots Paracétamol 500 mg" })).toHaveText("1 emplacement(s)");
  await page.goto("/stock/setup");
  await expect(page.getByTestId("items").getByRole("row", { name: /Paracétamol 500 mg/ })).toContainText("Non suivi");
});

test("backlog task 12: a new medicine is added in Pharmacy → Stock, where its price is required", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = STORE;
  state.stockSetup = baseSetup();
  state.stockSetup.categories = [{ id: "scat-1", name: "Médicaments", kind: "medicine", archived: false, row_version: 1 },
    { id: "scat-2", name: "Consommables", kind: "consumable", archived: false, row_version: 1 }] as typeof state.stockSetup.categories;
  await signIn(page, state);
  await page.goto("/stock/setup");
  const items = page.getByRole("region", { name: "Articles" });
  await items.getByRole("button", { name: "Nouvel article" }).click();
  const form = items.getByRole("form", { name: "Nouvel article" });
  await form.getByLabel("Catégorie").selectOption("Médicaments");
  await expect(form.getByRole("status")).toContainText("Un médicament doit avoir un prix de vente");
  await expect(form.getByRole("button", { name: "Enregistrer l'article" })).toBeDisabled();
  await expect(form.getByRole("link", { name: "Pharmacie" })).toHaveAttribute("href", "/pharmacy?tab=stock");
  // Other categories are saved here as before.
  await form.getByLabel("Catégorie").selectOption("Consommables");
  await expect(form.getByRole("button", { name: "Enregistrer l'article" })).toBeEnabled();
});

test("backlog task 13: the lab technician sees, adds and receives lab items only", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.movement.post", "stock.items.lab", "lab.catalog.manage"];
  state.stockSetup = { ...baseSetup(), categories: [
      { id: "scat-1", name: "Médicaments", kind: "medicine", archived: false, row_version: 1 },
      { id: "scat-2", name: "Consommables", kind: "consumable", archived: false, row_version: 1 },
      { id: "scat-3", name: "Réactifs de laboratoire", kind: "lab", archived: false, row_version: 1 }],
    items: [{ ...para, category_kind: "medicine" },
      { ...para, id: "item-2", name: "Bandelettes glycémie", code: null, category_id: "scat-3", category_name: "Réactifs de laboratoire",
        category_kind: "lab" }],
    locations: [{ ...store }] };
  await signIn(page, state);
  await page.goto("/stock/setup");
  await expect(page.getByRole("status").filter({ hasText: "seulement les articles de laboratoire" })).toBeVisible();
  const items = page.getByTestId("items");
  await expect(items).toContainText("Bandelettes glycémie");
  await expect(items).not.toContainText("Paracétamol");
  // No store locations or categories to set up.
  await expect(page.getByRole("region", { name: "Emplacements" })).toHaveCount(0);
  await page.getByRole("button", { name: "Nouvel article" }).click();
  const options = await page.getByLabel("Catégorie").locator("option").allTextContents();
  expect(options).toEqual(["Choisir…", "Consommables", "Réactifs de laboratoire"]);
  // Receiving lists lab items only.
  await page.goto("/stock/move");
  await expect(page.getByRole("button", { name: "Entrée en stock" })).toBeVisible();
  const receivable = await page.getByLabel("Article").locator("option").allTextContents();
  expect(receivable.some((o) => o.includes("Paracétamol"))).toBe(false);
  expect(receivable.some((o) => o.includes("Bandelettes"))).toBe(true);
});

test("backlog task 13: the nurse records use only, no receiving and no transfers", async ({ page }) => {
  const nurse = freshState();
  nurse.hasClinic = true;
  nurse.permissions = NURSE;
  nurse.stockSetup = { ...baseSetup(), items: [{ ...para }], locations: [{ ...store }] };
  await signIn(page, nurse);
  await page.goto("/stock/move");
  await expect(page.getByRole("button", { name: "Sortie de stock" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Entrée en stock" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Transfert" })).toHaveCount(0);
});

test("backlog task 13: the lab technician has no Pharmacy", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.movement.post", "stock.items.lab", "lab.catalog.manage"];
  state.stockSetup = { ...baseSetup(), locations: [{ ...store }] };
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Stock" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Pharmacie" })).toHaveCount(0);
  await page.goto("/pharmacy");
  await expect(page).not.toHaveURL(/\/pharmacy/);
});
