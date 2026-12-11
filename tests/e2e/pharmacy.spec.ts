import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UX restructure PR 4: the Pharmacy page and the Stock tabs (On hand · Orders · Counts + More). Synthetic data only.
const NURSE = ["stock.read", "stock.movement.post"];
const STORE = ["stock.read", "stock.movement.post", "procurement.manage", "stock.adjust.request"];
const SOON = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
const LATER = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
const PAST = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const location = (id: string, name: string, kind: string) => ({ id, facility_id: "f-1", site_name: "Clinique Espoir", name, kind,
  department_id: null, department_name: null, archived: false, row_version: 1 });
const setup = (locations: Record<string, unknown>[]) => ({
  categories: [{ id: "scat-1", name: "Médicaments", archived: false, row_version: 1 }],
  items: [{ id: "item-1", name: "Paracétamol 500 mg", code: "PARA500", unit: "boîte", category_id: "scat-1",
    category_name: "Médicaments", tracks_batches: true, min_level: 0, archived: false, row_version: 1 }],
  locations, departments: [], suppliers: [],
});

test("a nurse gives medicine out to a patient from the pharmacy; the batch that expires first goes first", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = NURSE;
  state.stockSetup = setup([location("loc-1", "Magasin central", "store"), location("loc-2", "Pharmacie", "pharmacy")]);
  state.stockLots = [
    { lot_id: "lot-1", location_id: "loc-2", item_id: "item-1", batch_number: "LATE", expiry_date: LATER, quantity: 10 },
    { lot_id: "lot-2", location_id: "loc-2", item_id: "item-1", batch_number: "SOON", expiry_date: SOON, quantity: 4 },
    { lot_id: "lot-3", location_id: "loc-2", item_id: "item-1", batch_number: "OLD", expiry_date: PAST, quantity: 2 },
    { lot_id: "lot-4", location_id: "loc-1", item_id: "item-1", batch_number: "STORE", expiry_date: LATER, quantity: 50 },
  ];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Pharmacie", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pharmacie", level: 1 })).toBeVisible();
  // Only the pharmacy's stock, and only what has not expired can be given out.
  const row = page.getByTestId("pharmacy-stock").getByRole("row", { name: /Paracétamol/ });
  await expect(row).toContainText("14 boîte");
  await expect(row).toContainText("2 périmé(s)");

  await row.getByRole("button", { name: "Donner Paracétamol 500 mg" }).click();
  const form = page.getByRole("form", { name: "Donner Paracétamol 500 mg" });
  await form.getByLabel("Quantité (boîte)").fill("20");
  await form.getByRole("button", { name: "Donner au patient" }).click();
  await expect(form.getByRole("alert")).toContainText("Pas assez de stock");
  expect(state.rpcCalls.some((c) => c.name === "issue_stock")).toBe(false);

  await form.getByLabel("Quantité (boîte)").fill("5");
  await form.getByLabel("Note (facultative)").fill("Ticket 12");
  await form.getByRole("button", { name: "Donner au patient" }).click();
  await expect(page.getByText("Donné : 5 boîte de Paracétamol 500 mg. Reste à donner à la pharmacie : 9 boîte.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "issue_stock")!.body).toMatchObject({
    p_location_id: "loc-2", p_item_id: "item-1", p_quantity: 5, p_lot_id: null, p_reason: "care", p_department_id: null, p_note: "Ticket 12",
  });
  expect(state.stockLots!.find((l) => l.lot_id === "lot-2")!.quantity).toBe(0);
  expect(state.stockLots!.find((l) => l.lot_id === "lot-1")!.quantity).toBe(9);
  await expect(page.getByTestId("pharmacy-stock").getByRole("row", { name: /Paracétamol/ })).toContainText("9 boîte");
});

test("without a pharmacy location the page says where to add one; a reader cannot give out", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.read"];
  state.stockSetup = setup([location("loc-1", "Magasin central", "store")]);
  await signIn(page, state);
  await page.goto("/pharmacy");
  await expect(page.getByText("Aucun emplacement pharmacie pour l'instant.")).toBeVisible();

  state.stockSetup = setup([location("loc-2", "Pharmacie", "pharmacy")]);
  state.stockLots = [{ lot_id: "lot-1", location_id: "loc-2", item_id: "item-1", batch_number: "A", expiry_date: LATER, quantity: 3 }];
  await page.reload();
  await expect(page.getByTestId("pharmacy-stock")).toContainText("3 boîte");
  await expect(page.getByRole("button", { name: /^Donner/ })).toHaveCount(0);
});

test("staff without stock see no Pharmacy", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["patient.read", "queue.manage"];
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Pharmacie", exact: true })).toHaveCount(0);
  await page.goto("/pharmacy");
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
});

test("Stock shows On hand, Orders and Counts; the rest is under More, which names the page you are on", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = STORE;
  state.stockSetup = setup([location("loc-1", "Magasin central", "store")]);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Stock", exact: true }).click();
  const tabs = page.getByRole("navigation", { name: "Stock" });
  await expect(tabs.getByRole("link")).toHaveText(["En stock", "Commandes", "Inventaires"]);
  await tabs.getByRole("button", { name: "Plus" }).click();
  await expect(tabs.getByRole("listitem")).toHaveText(["Alertes", "Entrées et sorties", "Mouvements", "Ajustements", "Consommation",
    "Réactifs labo", "Valeur", "Catalogue"]);
  await page.keyboard.press("Escape");
  await expect(tabs.getByRole("listitem")).toHaveCount(0);
  await tabs.getByRole("button", { name: "Plus" }).click();
  await tabs.getByRole("link", { name: "Mouvements" }).click();
  await expect(page).toHaveURL(/\/stock\/movements$/);
  await expect(tabs.getByRole("button", { name: "Plus · Mouvements" })).toBeVisible();
  await expect(tabs.getByRole("listitem")).toHaveCount(0);
});
