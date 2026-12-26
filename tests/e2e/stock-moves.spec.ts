import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 19: transfers, adjustments, counts, lab reagents, consumption (08.06, 08.08, 08.09, 08.12, 08.13). Synthetic data only.
const STORE = ["stock.read", "stock.movement.post", "stock.adjust.request", "procurement.manage"];
const OWNER = ["stock.read", "stock.adjust.approve", "clinic.settings.manage", "staff.read"];
const LAB = ["stock.read", "stock.movement.post", "lab.catalog.manage"];
const SOON = new Date(CLINIC_MORNING_MS + 60 * 86400000).toISOString().slice(0, 10);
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

const item = { id: "item-1", name: "Ocytocine 10 UI", code: null, unit: "ampoule", category_id: "scat-1", category_name: "Médicaments",
  tracks_batches: true, min_level: 0, archived: false, row_version: 1 };
const strip = { ...item, id: "item-2", name: "Bandelette glycémie", unit: "bandelette", category_id: "scat-2",
  category_name: "Réactifs de laboratoire" };
const location = (id: string, name: string, kind: string, department: string | null = null) => ({ id, facility_id: "f-1",
  site_name: "Clinique Espoir", name, kind, department_id: department ? "d-1" : null, department_name: department, archived: false,
  row_version: 1 });

function stocked(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.stockSetup = {
    categories: [{ id: "scat-1", name: "Médicaments", archived: false, row_version: 1 },
      { id: "scat-2", name: "Réactifs de laboratoire", archived: false, row_version: 1 }],
    items: [{ ...item }, { ...strip }],
    locations: [location("loc-1", "Magasin central", "store"), location("loc-2", "Salle maternité", "ward", "Maternité"),
      location("loc-3", "Paillasse", "laboratory")],
    departments: [{ id: "d-1", facility_id: "f-1", name: "Maternité" }], suppliers: [],
  };
  state.stockLots = [
    { lot_id: "lot-1", location_id: "loc-1", item_id: "item-1", batch_number: "LATE", expiry_date: LATER, quantity: 10 },
    { lot_id: "lot-2", location_id: "loc-1", item_id: "item-1", batch_number: "SOON", expiry_date: SOON, quantity: 4 },
  ];
  return state;
}

test("the store transfers stock from the main store to a ward (the nurse records use only, backlog task 13)", async ({ page }) => {
  const state = stocked(STORE);
  await signIn(page, state);
  await page.goto("/stock/move");
  await page.getByRole("button", { name: "Transfert" }).click();
  const form = page.getByRole("form", { name: "Transfert" });
  await form.getByLabel("Depuis").selectOption("Magasin central · Clinique Espoir");
  await form.getByLabel("Article").selectOption("Ocytocine 10 UI");
  await expect(form.getByRole("status")).toContainText("14 ampoule");
  await form.getByLabel("Quantité (ampoule)").fill("6");
  await form.getByRole("button", { name: "Enregistrer le transfert" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choisissez où va le stock.");
  await expect(form.getByLabel("Vers").locator("option")).toHaveText(["Choisir…", "Salle maternité · Maternité", "Paillasse"]);
  await form.getByLabel("Vers").selectOption("Salle maternité · Maternité");
  await form.getByRole("button", { name: "Enregistrer le transfert" }).click();
  const done = page.getByRole("region", { name: "Enregistré" });
  await expect(done).toContainText("Ocytocine 10 UI transféré de Magasin central vers Salle maternité");
  await expect(done).toContainText("4 ampoule · Lot SOON");
  await expect(done).toContainText("2 ampoule · Lot LATE");
  await expect(done).toContainText("Maintenant en stock ici : 8 ampoule · maintenant à Salle maternité : 6 ampoule");
  expect(state.rpcCalls.find((c) => c.name === "transfer_stock")!.body).toMatchObject({ p_from_location_id: "loc-1",
    p_to_location_id: "loc-2", p_quantity: 6, p_lot_id: null });
});

test("a nurse neither adjusts nor counts stock", async ({ page }) => {
  await signIn(page, stocked(["stock.read", "stock.movement.post"]));
  await page.goto("/stock/move");
  await expect(page.getByRole("button", { name: "Sortie de stock" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ajustements" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Inventaires" })).toHaveCount(0);
});

test("the storekeeper asks for a write-off and the owner approves it", async ({ page }) => {
  const state = stocked(STORE);
  await signIn(page, state);
  await page.goto("/stock/adjustments");
  const form = page.getByRole("form", { name: "Demander un ajustement" });
  await form.getByLabel("Emplacement").selectOption("Magasin central · Clinique Espoir");
  await form.getByLabel("Article").selectOption("Ocytocine 10 UI");
  await form.getByLabel("Lot").selectOption({ index: 1 });
  await form.getByLabel("Motif", { exact: true }).selectOption("Endommagé");
  await form.getByLabel("Quantité (ampoule)").fill("3");
  await form.getByRole("button", { name: "Envoyer pour accord" }).click();
  await expect(form.getByRole("alert")).toHaveText("Indiquez le motif (3 caractères au moins).");
  await form.getByLabel("Motif (obligatoire)").fill("Ampoules cassées au déballage");
  await form.getByRole("button", { name: "Envoyer pour accord" }).click();
  await expect(form.getByText("Envoyé. En attente d'accord.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "request_stock_adjustment")!.body).toMatchObject({ p_quantity: -3, p_reason: "damaged" });
  const pending = page.getByTestId("pending-adjustment");
  await expect(pending).toContainText("−3 ampoule Ocytocine 10 UI");
  await expect(pending).toContainText("Vous l'avez demandé ; une autre personne doit l'approuver.");
  await expect(pending.getByRole("button", { name: "Approuver" })).toHaveCount(0);

  // The owner decides.
  state.permissions = OWNER;
  for (const a of state.stockAdjustments!) Object.assign(a, { mine: false, requested_by_name: "Ivan Inventory" });
  await page.reload();
  await expect(page.getByRole("form", { name: "Demander un ajustement" })).toHaveCount(0);
  await pending.getByRole("button", { name: "Refuser" }).click();
  await expect(pending.getByRole("alert")).toHaveText("Dites pourquoi vous refusez (3 caractères ou plus).");
  await pending.getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByText("Rien en attente.")).toBeVisible();
  await expect(page.getByTestId("adjustments")).toContainText("Approuvé");
  expect(state.stockLots!.find((l) => l.lot_id === "lot-2")!.quantity + state.stockLots!.find((l) => l.lot_id === "lot-1")!.quantity).toBe(11);
});

test("the storekeeper counts a location and the owner approves the differences", async ({ page }) => {
  const state = stocked(STORE);
  await signIn(page, state);
  await page.goto("/stock/counts");
  await page.getByLabel("Emplacement").selectOption("Magasin central · Clinique Espoir");
  await page.getByRole("button", { name: "Commencer un inventaire" }).click();
  const count = page.getByRole("region", { name: "Inventaire de Magasin central" });
  await expect(count.getByRole("columnheader", { name: "Enregistré" })).toHaveCount(0); // the count is blind
  await count.getByLabel("Compté pour Ocytocine 10 UI LATE").fill("9");
  await count.getByRole("button", { name: "Soumettre l'inventaire" }).click();
  await expect(count.getByRole("alert")).toHaveText("Saisissez une quantité pour chaque lot avant de soumettre.");
  await count.getByLabel("Compté pour Ocytocine 10 UI SOON").fill("4");
  await count.getByRole("button", { name: "Soumettre l'inventaire" }).click();
  await expect(count).toContainText("En attente d'accord");
  await expect(count.getByRole("row", { name: /LATE/ })).toContainText("−1 ampoule");
  await expect(count).toContainText("En attente de l'accord d'une autre personne.");

  state.permissions = OWNER;
  for (const c of state.stockCounts!) c.mine = false;
  await page.reload();
  await count.getByRole("button", { name: "Approuver et enregistrer les écarts" }).click();
  await expect(page.getByText("Aucun inventaire en cours.")).toBeVisible();
  await expect(page.getByTestId("past-counts")).toContainText("1 lot(s) sur 2");
  expect(state.stockLots!.find((l) => l.lot_id === "lot-1")!.quantity).toBe(9);
});

test("the lab sets reagents per test and sees what was missing", async ({ page }) => {
  const state = stocked(LAB);
  state.labTests = [{ id: "t-1", name: "Glycémie", code: "GLY", section: "biochemistry", sample_type: "blood", turnaround_hours: 2,
    service_id: null, parameters: [], archived: false, row_version: 1 }];
  state.stockShortfalls = [{ id: "sf-1", occurred_at: new Date(CLINIC_MORNING_MS).toISOString(), timezone: "Africa/Douala", site_name: "Clinique Espoir",
    item_name: "Lancette", unit: "pièce", quantity: 2, location_name: "Paillasse", test_name: "Glycémie" }];
  await signIn(page, state);
  await page.goto("/stock/reagents");
  await expect(page.getByTestId("shortfalls").getByRole("row", { name: /Lancette/ })).toContainText("2 pièce");
  const row = page.getByTestId("reagent-test");
  await expect(row).toContainText("Aucun réactif défini.");
  // Backlog task 15: tests that say nothing about their stock are flagged.
  await expect(row).toContainText("Aucun réactif");
  await expect(page.getByRole("status").filter({ hasText: "1 examen(s) ne disent pas" })).toBeVisible();
  await row.getByRole("button", { name: "Modifier les réactifs de Glycémie" }).click();
  await row.getByLabel("Article").selectOption("Bandelette glycémie (bandelette)");
  await row.getByLabel("Par examen").fill("1");
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(row).toContainText("Bandelette glycémie × 1 bandelette");
  await expect(page.getByRole("status").filter({ hasText: "1 examen(s) ne disent pas" })).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "set_lab_test_reagents")!.body).toMatchObject({ p_test_id: "t-1",
    p_reagents: [{ item_id: "item-2", quantity: 1 }] });
});

test("the owner reads consumption per item and department", async ({ page }) => {
  const state = stocked(OWNER);
  const base = { group_id: "g", occurred_at: new Date(CLINIC_MORNING_MS).toISOString(), timezone: "Africa/Douala", site_name: "Clinique Espoir",
    item_id: "item-1", item_name: "Ocytocine 10 UI", unit: "ampoule", location_name: "Magasin central", batch_number: "LATE",
    expiry_date: LATER, supplier_name: null, unit_cost_minor: null, currency: null, reference: null, note: null, by_name: "Nina" };
  state.stockMovements = [
    { ...base, id: "m-1", kind: "out", reason: "department", quantity: -3, department_name: "Maternité" },
    { ...base, id: "m-2", kind: "out", reason: "care", quantity: -2, department_name: null },
    { ...base, id: "m-3", kind: "transfer", reason: "transfer", quantity: -5, department_name: null },
    { ...base, id: "m-4", kind: "adjustment", reason: "expired", quantity: -1, department_name: null },
  ];
  await signIn(page, state);
  await page.goto("/stock/consumption");
  const row = page.getByTestId("consumption").getByRole("row", { name: /Ocytocine 10 UI/ });
  await expect(row.getByRole("cell")).toHaveText(["3 ampoule", "2 ampoule", "—", "—", "—", "5 ampoule", "1 ampoulePérimé 1"]);
  await expect(page.getByTestId("consumption-departments")).toContainText("Maternité");
  await page.getByRole("button", { name: /^Plus/ }).click();
  await expect(page.getByRole("link", { name: "Réactifs labo" })).toBeVisible();
});
