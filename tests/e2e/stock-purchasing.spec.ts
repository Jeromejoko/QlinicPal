import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 20: alerts, suppliers, purchase orders, goods received, valuation (08.10, 08.11, 08.14-08.17). Synthetic data only.
const STORE = ["stock.read", "stock.movement.post", "stock.adjust.request", "procurement.manage"];
const OWNER = ["stock.read", "stock.adjust.approve", "clinic.settings.manage", "finance.reports.read", "staff.read"];
const NURSE = ["stock.read", "stock.movement.post"];
const SOON = new Date(CLINIC_MORNING_MS + 20 * 86400000).toISOString().slice(0, 10);
const LATER = new Date(CLINIC_MORNING_MS + 400 * 86400000).toISOString().slice(0, 10);

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

function stocked(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  const item = (id: string, name: string, unit: string, tracks: boolean) => ({ id, name, code: null, unit, category_id: "scat-1",
    category_name: "Médicaments", tracks_batches: tracks, min_level: 20, archived: false, row_version: 1 });
  state.stockSetup = {
    categories: [{ id: "scat-1", name: "Médicaments", archived: false, row_version: 1 }],
    items: [item("item-1", "Amoxicilline 500 mg", "boîte", true), item("item-2", "Gants d'examen", "paire", false)],
    locations: [{ id: "loc-1", facility_id: "f-1", site_name: "Clinique Espoir", name: "Magasin central", kind: "store",
      department_id: null, department_name: null, archived: false, row_version: 1 }],
    departments: [], suppliers: [],
  };
  return state;
}

test("everyone who sees stock reads what runs low and what expires", async ({ page }) => {
  const state = stocked(NURSE);
  state.stockAlerts = {
    low: [{ item_id: "item-1", item_name: "Amoxicilline 500 mg", unit: "boîte", category_name: "Médicaments", facility_id: "f-1",
      site_name: "Clinique Espoir", min_level: 20, usable: 6, on_order: 30 }],
    expiring: [{ lot_id: "lot-1", item_id: "item-1", item_name: "Amoxicilline 500 mg", unit: "boîte", batch_number: "AMX-7",
      expiry_date: SOON, location_id: "loc-1", location_name: "Magasin central", site_name: "Clinique Espoir", quantity: 4, expired: false }],
  };
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("button", { name: /^Plus/ }).click();
  await page.getByRole("link", { name: "Alertes" }).click();
  await expect(page.getByTestId("low-stock").getByRole("row", { name: /Amoxicilline/ }).getByRole("cell"))
    .toHaveText(["Clinique Espoir", "6 boîte", "20 boîte", "30 boîte"]);
  await expect(page.getByTestId("expiring")).toContainText("AMX-7");
  expect(state.rpcCalls.find((c) => c.name === "stock_alerts")!.body).toMatchObject({ p_days: 90 });
  await page.getByLabel("Afficher les lots qui expirent").selectOption("sous 30 jours");
  await expect.poll(() => state.rpcCalls.filter((c) => c.name === "stock_alerts").at(-1)!.body.p_days).toBe(30);
  // A nurse sees neither orders nor the value of stock.
  await expect(page.getByRole("link", { name: "Commandes" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Valeur" })).toHaveCount(0);
});

test("the storekeeper adds a supplier, orders, and receives the order in two deliveries", async ({ page }) => {
  const state = stocked(STORE);
  await signIn(page, state);
  await page.goto("/stock/orders");
  await expect(page.getByRole("button", { name: "Nouvelle commande" })).toBeDisabled(); // no supplier yet
  const suppliers = page.getByRole("region", { name: "Fournisseurs" });
  await suppliers.getByLabel("Nom du fournisseur").fill("Pharma Distribution SARL");
  await suppliers.getByRole("button", { name: "Ajouter le fournisseur" }).click();
  await expect(suppliers.getByTestId("supplier-list")).toHaveText("Pharma Distribution SARL");

  await page.getByRole("button", { name: "Nouvelle commande" }).click();
  const form = page.getByRole("form", { name: "Bon de commande" });
  await form.getByLabel("Fournisseur").selectOption("Pharma Distribution SARL");
  const first = form.getByTestId("order-line").first();
  await first.getByLabel("Article").selectOption("Amoxicilline 500 mg (boîte)");
  await first.getByLabel("Quantité").fill("10");
  await first.getByLabel("Coût unitaire").fill("2500");
  await form.getByRole("button", { name: "Ajouter une ligne" }).click();
  const second = form.getByTestId("order-line").nth(1);
  await second.getByLabel("Article").selectOption("Gants d'examen (paire)");
  await second.getByLabel("Quantité").fill("2,5");
  await second.getByLabel("Coût unitaire").fill("333");
  await expect(form.getByRole("status")).toHaveText(/Total : 25\s833\sFCFA/);
  await form.getByRole("button", { name: "Enregistrer le brouillon" }).click();
  // Wait for the call: the click returns before the request is sent.
  await expect.poll(() => state.rpcCalls.some((c) => c.name === "save_purchase_order")).toBe(true);
  expect(state.rpcCalls.find((c) => c.name === "save_purchase_order")!.body).toMatchObject({ p_facility_id: "f-1",
    p_lines: [{ item_id: "item-1", quantity: 10, unit_cost_minor: 2500 }, { item_id: "item-2", quantity: 2.5, unit_cost_minor: 333 }] });

  const order = page.getByRole("region", { name: "ESP-PO-2026-000001" });
  await expect(order).toContainText("Brouillon");
  await order.getByRole("button", { name: "Passer la commande" }).click();
  await expect(order).toContainText("Commandée");
  await order.getByRole("button", { name: "Recevoir une livraison" }).click();
  const delivery = order.getByRole("form", { name: "Livraison pour ESP-PO-2026-000001" });
  await delivery.getByLabel("N° de bon de livraison (facultatif)").fill("BL-88");
  const amox = delivery.getByRole("group", { name: /Amoxicilline/ });
  await expect(amox.getByLabel("Reçu maintenant")).toHaveValue("10");
  await amox.getByLabel("Reçu maintenant").fill("4");
  await delivery.getByRole("button", { name: "Enregistrer la livraison" }).click();
  await expect(delivery.getByRole("alert")).toHaveText("Saisissez le numéro de lot et la date de péremption.");
  await amox.getByLabel("Lot").fill("amx-1");
  await amox.getByLabel("Date de péremption").fill(LATER);
  await delivery.getByRole("button", { name: "Enregistrer la livraison" }).click();
  await expect(order).toContainText("Reçue en partie");
  await expect(order.getByRole("list", { name: "Livraisons" })).toContainText("ESP-GRN-2026-000001");
  // Wait for the call: the click returns before the request is sent.
  await expect.poll(() => state.rpcCalls.some((c) => c.name === "receive_purchase_order")).toBe(true);
  expect(state.rpcCalls.find((c) => c.name === "receive_purchase_order")!.body).toMatchObject({ p_location_id: "loc-1",
    p_reference: "BL-88", p_lines: [{ quantity: 4, batch_number: "amx-1", unit_cost_minor: 2500 }, { quantity: 2.5 }] });

  await order.getByRole("button", { name: "Recevoir une livraison" }).click();
  const rest = order.getByRole("form", { name: "Livraison pour ESP-PO-2026-000001" });
  const amoxRest = rest.getByRole("group", { name: /Amoxicilline/ });
  await expect(amoxRest).toContainText("6 boîte restant à livrer");
  await amoxRest.getByLabel("Lot").fill("AMX-2");
  await amoxRest.getByLabel("Date de péremption").fill(LATER);
  await rest.getByRole("button", { name: "Enregistrer la livraison" }).click();
  await expect(order).not.toContainText("Reçue en partie");
  await order.getByRole("button", { name: "Ouvrir" }).click(); // a finished order folds closed
  await expect(order.getByTestId("order-lines").getByRole("row", { name: /Amoxicilline/ })).toContainText("10 boîte10 boîte");
  await page.getByRole("button", { name: /^Plus/ }).click();
  await page.getByRole("link", { name: "Mouvements" }).click();
  await expect(page.getByTestId("movements").getByRole("row")).toHaveCount(4);
});

test("the owner reads orders and the value of stock but does not order", async ({ page }) => {
  const state = stocked(OWNER);
  state.stockValuation = { currency: "XAF", total_minor: 22000, expired_minor: 10000, uncosted_items: 1,
    items: [{ item_id: "item-1", item_name: "Amoxicilline 500 mg", unit: "boîte", category_name: "Médicaments", quantity: 20,
      value_minor: 22000, uncosted_quantity: 0, expired_value_minor: 10000 },
    { item_id: "item-2", item_name: "Gants d'examen", unit: "paire", category_name: "Médicaments", quantity: 8, value_minor: 0,
      uncosted_quantity: 8, expired_value_minor: 0 }],
    categories: [{ category_name: "Médicaments", value_minor: 22000 }] };
  await signIn(page, state);
  await page.goto("/stock/value");
  await expect(page.getByTestId("valuation-tiles")).toContainText(/Valeur du stock en main22\s000\sFCFA/);
  await expect(page.getByTestId("valuation-tiles")).toContainText("Articles sans coût1");
  await expect(page.getByTestId("valuation").getByRole("row", { name: /Gants/ })).toContainText("8 paire sans coût");
  await expect(page.getByTestId("valuation").getByRole("row", { name: /Amoxicilline/ })).toContainText(/10\s000\sFCFA périmé/);
  await page.getByRole("link", { name: "Commandes" }).click();
  await expect(page.getByText("Aucune commande pour l'instant.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Nouvelle commande" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Fournisseurs" })).toHaveCount(0);
});
