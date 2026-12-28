import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Screen standard, phase 4: the Pharmacy board (To pay, To give, Done), a ticket's page, New sale and History; and the
// medicine tools on the Stock page. Synthetic data only.
const NURSE = ["stock.read", "stock.movement.post"];
const STORE = ["stock.read", "stock.movement.post", "procurement.manage", "stock.adjust.request"];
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

const location = (id: string, name: string, kind: string) => ({ id, facility_id: "f-1", site_name: "Clinique Espoir", name, kind,
  department_id: null, department_name: null, archived: false, row_version: 1 });
const setup = (locations: Record<string, unknown>[]) => ({
  categories: [{ id: "scat-1", name: "Médicaments", kind: "medicine", archived: false, row_version: 1 }],
  items: [{ id: "item-1", name: "Paracétamol 500 mg", code: "PARA500", unit: "boîte", category_id: "scat-1",
    category_name: "Médicaments", category_kind: "medicine", tracks_batches: true, min_level: 0, archived: false, row_version: 1 }],
  locations, departments: [], suppliers: [],
});

test("a nurse gives medicine out to a patient from the pharmacy, on the Stock page; the batch that expires first goes first", async ({ page }) => {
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
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Stock", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Stock", level: 1 })).toBeVisible();
  const row = page.getByTestId("on-hand").getByRole("row", { name: /Paracétamol/ });
  await row.getByRole("button", { name: "Donner Paracétamol 500 mg" }).click();
  const form = page.getByRole("form", { name: "Donner Paracétamol 500 mg" });
  // Only the pharmacy's stock, and only what has not expired.
  await expect(form).toContainText("14 boîte disponible(s)");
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
});

test("without a pharmacy location the page says where to add one; a reader cannot give out", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.read", "pharmacy.dispense"];
  state.stockSetup = setup([location("loc-1", "Magasin central", "store")]);
  await signIn(page, state);
  await page.goto("/pharmacy");
  await expect(page.getByText("Aucun emplacement pharmacie pour l'instant.")).toBeVisible();

  state.stockSetup = setup([location("loc-2", "Pharmacie", "pharmacy")]);
  state.stockLots = [{ lot_id: "lot-1", location_id: "loc-2", item_id: "item-1", batch_number: "A", expiry_date: LATER, quantity: 3 }];
  await page.reload();
  await expect(page.getByTestId("pharmacy-board")).toBeVisible();

  // Someone who reads the stock and gives nothing out: Pharmacy's address opens Stock.
  state.permissions = ["stock.read"];
  await page.goto("/pharmacy");
  await expect(page).toHaveURL(/\/stock$/);
  await expect(page.getByTestId("on-hand")).toContainText("3 boîte");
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

// 11.01: dispensing against a prescription. Synthetic patient, prescription and batches only.
const KEEPER = [...STORE, "pharmacy.dispense"];
const PATIENT = { patient_id: "p-9", patient_number: "KIN-000123", family_name: "Zeta", given_names: "Synthia", sex: "female",
  date_of_birth: "1990-05-01", dob_is_estimated: false };
const rx = () => ({ note_id: "n-9", visit_id: "v-9", version: 1, amended: false, signed_at: new Date(CLINIC_MORNING_MS).toISOString(),
  doctor_name: "Dr Daniel", timezone: "Africa/Douala", ticket_number: 7, state: "open", patient: PATIENT,
  lines: [
    { index: 0, medicine: "Amoxicilline", strength: "500 mg", form: "capsule", dose: "1 gélule", route: "oral",
      frequency: "3 fois par jour", duration_days: 7 as number | null, quantity: "21" as string | null, instructions: null, state: "open",
      given: [] as Record<string, unknown>[] },
    { index: 1, medicine: "Paracétamol", strength: "500 mg", form: "tablet", dose: "1 comprimé", route: "oral",
      frequency: "si fièvre", duration_days: null, quantity: null, instructions: null, state: "open", given: [] }] });
const pharmacySetup = () => {
  const s = setup([location("loc-2", "Pharmacie", "pharmacy")]);
  (s.items as Record<string, unknown>[]).push({ id: "item-2", name: "Amoxicilline 500 mg gélule", code: null, unit: "gélule", category_id: "scat-1",
    category_name: "Médicaments", tracks_batches: true, min_level: 0, archived: false, row_version: 1,
    service_id: "svc-1", service_name: "Amoxicilline 500 mg", price_minor: 150, currency: "XAF" });
  return s;
};

test("the pharmacy keeper gives out a prescription, part now and the rest later, first to expire first", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = KEEPER;
  state.stockSetup = pharmacySetup();
  state.stockLots = [
    { lot_id: "lot-a", location_id: "loc-2", item_id: "item-2", batch_number: "AMX-LATE", expiry_date: LATER, quantity: 30 },
    { lot_id: "lot-b", location_id: "loc-2", item_id: "item-2", batch_number: "AMX-SOON", expiry_date: SOON, quantity: 10 },
    { lot_id: "lot-c", location_id: "loc-2", item_id: "item-1", batch_number: "PAR-1", expiry_date: LATER, quantity: 20 },
  ];
  state.pharmacyRx = [rx()];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Pharmacie", exact: true }).click();
  // No payment first in this clinic: straight to "To give".
  const card = page.getByTestId("board-col-give").getByTestId("pharmacy-ticket");
  await expect(card).toContainText("Zeta Synthia");
  await expect(card).toContainText("2 médicaments");
  await card.getByTestId("card-main").click();
  await expect(page).toHaveURL(/\/pharmacy\/rx\/n-9$/);
  await expect(page.getByTestId("ticket-sheet")).toContainText("KIN-000123");
  const form = page.getByRole("form", { name: "Servir l'ordonnance de ZETA Synthia" });
  // Nothing chosen yet.
  await form.getByRole("button", { name: "Donner les médicaments" }).click();
  await expect(form.getByRole("alert")).toContainText("Choisissez quoi faire pour au moins un médicament.");

  // Amoxicillin: 15 now (the batch that expires first goes first; priced, so billed). Paracetamol: later.
  await form.getByLabel("Que faire · Amoxicilline").selectOption({ label: "Tout donner" });
  await form.getByLabel("Article en stock · Amoxicilline").selectOption("item-2");
  await expect(form).toContainText("ajouté à la facture");
  await form.getByLabel("Quantité (gélule) · Amoxicilline").fill("15");
  await form.getByRole("button", { name: "Donner les médicaments" }).click();
  await expect(page.getByText("Enregistré. Le stock et la facture sont à jour.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "dispense_prescription")!.body).toMatchObject({
    p_note_id: "n-9", p_location_id: "loc-2", p_lines: [{ index: 0, outcome: "full", item_id: "item-2", quantity: 15 }] });
  const history = page.getByTestId("pharmacy-given");
  await expect(history).toContainText("Lots : AMX-SOON (10), AMX-LATE (5)");
  await expect(history).toContainText("Sur la facture, pas encore payé");

  // Paracetamol is not available today: the prescription is done.
  await page.getByRole("form").getByLabel("Que faire · Paracétamol").selectOption({ label: "Non disponible" });
  await page.getByRole("form").getByRole("button", { name: "Valider" }).click();
  await expect(page.getByTestId("pharmacy-given")).toContainText("Non disponible");
  await page.getByRole("link", { name: "← Pharmacie" }).click();
  await expect(page.getByTestId("board-col-give").getByTestId("pharmacy-ticket")).toHaveCount(0);
  await expect(page.getByTestId("board-col-done").getByTestId("pharmacy-ticket").getByTestId("card-main")).toHaveText("Ouvrir");
});

test("medicine brought back goes back on the shelf and is taken off the draft bill", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = KEEPER;
  state.stockSetup = pharmacySetup();
  state.stockLots = [{ lot_id: "lot-a", location_id: "loc-2", item_id: "item-2", batch_number: "AMX-LATE", expiry_date: LATER, quantity: 20 }];
  const done = rx();
  done.lines[0]!.state = "done";
  done.lines[0]!.given.push({ line_id: "dl-1", outcome: "full", item_id: "item-2",
    item_name: "Amoxicilline 500 mg gélule", unit: "gélule", quantity: 10, returned: 0, unit_price_minor: 150, currency: "XAF",
    invoice_status: "draft", dispensed_at: new Date(CLINIC_MORNING_MS).toISOString(), dispensed_by_name: "Pierre Pharmacie",
    batches: [{ lot_id: "lot-a", batch_number: "AMX-LATE", expiry_date: LATER, quantity: 10 }] });
  done.lines[1]!.state = "closed";
  state.pharmacyRx = [done];
  state.dispensations = [{ dispensation_id: "disp-1", note_id: "n-9", dispensed_at: new Date(CLINIC_MORNING_MS).toISOString(), timezone: "Africa/Douala",
    dispensed_by_name: "Pierre Pharmacie", location_name: "Pharmacie", patient: PATIENT, note: null,
    lines: [{ line_id: "dl-1", index: 0, medicine: "Amoxicilline", outcome: "full", item_name: "Amoxicilline 500 mg gélule",
      unit: "gélule", quantity: 10, returned: 0 }] }];
  await signIn(page, state);
  await page.goto("/pharmacy?tab=given");
  const day = page.getByTestId("pharmacy-dispensation");
  await expect(day).toContainText("10 gélule Amoxicilline 500 mg gélule");
  await expect(page).toHaveURL(/\/pharmacy\/history$/);
  await day.getByRole("link", { name: "Ouvrir l'ordonnance de ZETA Synthia" }).click();

  await page.getByRole("button", { name: "Reprendre Amoxicilline 500 mg gélule" }).click();
  const back = page.getByRole("form", { name: "Reprendre Amoxicilline 500 mg gélule" });
  await back.getByLabel("Quantité rapportée (gélule)").fill("11");
  await back.getByLabel("Pourquoi il est rapporté").fill("Traitement arrêté");
  await back.getByRole("button", { name: "Reprendre" }).click();
  await expect(back.getByRole("alert")).toContainText("C'est plus que ce qui a été donné");
  await back.getByLabel("Quantité rapportée (gélule)").fill("3");
  await back.getByRole("button", { name: "Reprendre" }).click();
  await expect(page.getByText(/Repris\. Retiré de la facture : 450/)).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "return_dispensed")!.body).toMatchObject({
    p_line_id: "dl-1", p_quantity: 3, p_restock: true, p_reason: "Traitement arrêté" });
  expect(state.stockLots!.find((l) => l.lot_id === "lot-a")!.quantity).toBe(23);
  await expect(page.getByTestId("pharmacy-given")).toContainText("3 gélule rapporté(s)");
});

test("the owner sets a medicine's selling price and finds who received a batch", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.read", "clinic.settings.manage", "medicine.price.manage"];
  state.stockSetup = setup([location("loc-2", "Pharmacie", "pharmacy")]);
  state.stockLots = [{ lot_id: "lot-c", location_id: "loc-2", item_id: "item-1", batch_number: "PAR-1", expiry_date: LATER, quantity: 20 }];
  state.batchRecipients = [{ patient: PATIENT, dispensed_at: new Date(CLINIC_MORNING_MS).toISOString(), quantity: 2, line_id: "dl-1", note_id: "n-9" }];
  await signIn(page, state);
  await page.goto("/pharmacy");
  // Without pharmacy.dispense: the Stock page, which has the prices and who received a batch.
  await expect(page).toHaveURL(/\/stock$/);
  // Task 12: a medicine without a price is flagged, in its row and above the list.
  const row = page.getByTestId("on-hand").getByRole("row", { name: /Paracétamol/ });
  await expect(row).toContainText("Sans prix");
  await expect(page.getByTestId("unpriced")).toContainText("1 médicament(s) sans prix de vente");
  await page.getByRole("button", { name: "Fixer le prix · Paracétamol 500 mg" }).click();
  await row.getByLabel("Prix de vente de Paracétamol 500 mg (XAF)").fill("0");
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(row.getByRole("alert")).toHaveText("Saisissez un prix de vente supérieur à 0.");
  await row.getByLabel("Prix de vente de Paracétamol 500 mg (XAF)").fill("500");
  await row.getByRole("button", { name: "Enregistrer" }).click();
  await expect(row).toContainText(/500\sFCFA/);
  await expect(page.getByTestId("unpriced")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "set_medicine_price")!.body).toMatchObject({ p_item_id: "item-1", p_price_minor: 500 });

  await page.getByRole("button", { name: "Qui l'a reçu · Paracétamol 500 mg" }).click();
  await page.getByTestId("pharmacy-recall").getByRole("button", { name: /PAR-1/ }).click();
  await expect(page.getByTestId("pharmacy-recall")).toContainText("Qui a reçu le lot PAR-1");
  await expect(page.getByTestId("pharmacy-recall")).toContainText("ZETA Synthia");
});

test("11.01 part 2: the pharmacy sells without a prescription; the cashier takes the money; then the pharmacy hands over", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.read", "pharmacy.dispense"];
  state.stockSetup = pharmacySetup();
  state.stockLots = [
    { lot_id: "lot-l", location_id: "loc-2", item_id: "item-2", batch_number: "AMX-LATE", expiry_date: LATER, quantity: 30 },
    { lot_id: "lot-s", location_id: "loc-2", item_id: "item-2", batch_number: "AMX-SOON", expiry_date: SOON, quantity: 4 },
    // No price: not offered for sale.
    { lot_id: "lot-p", location_id: "loc-2", item_id: "item-1", batch_number: "PAR-1", expiry_date: LATER, quantity: 9 },
  ];
  await signIn(page, state);
  await page.goto("/pharmacy/new");
  const form = page.getByRole("form", { name: "Nouvelle vente au comptoir" });
  const medicine = form.getByLabel("Médicament");
  await expect(medicine.locator("option")).toHaveCount(2);
  await medicine.selectOption("item-2");
  await form.getByLabel("Quantité (gélule)").fill("50");
  await form.getByRole("button", { name: "Créer la facture" }).click();
  await expect(form.getByRole("alert")).toContainText("Pas assez de stock");
  expect(state.rpcCalls.some((c) => c.name === "create_counter_sale")).toBe(false);

  await form.getByLabel("Quantité (gélule)").fill("6");
  await expect(page.getByTestId("sale-total")).toContainText("900");
  await form.getByLabel("Nom de l'acheteur (facultatif)").fill("Client Passant");
  await form.getByLabel("Téléphone de l'acheteur (facultatif)").fill("690 00 00 01");
  await form.getByRole("button", { name: "Créer la facture" }).click();
  await expect(page.getByTestId("sale-message")).toContainText("Envoyez l'acheteur à la caisse");
  expect(state.rpcCalls.find((c) => c.name === "create_counter_sale")!.body).toMatchObject({
    p_location_id: "loc-2", p_lines: [{ item_id: "item-2", quantity: 6 }], p_buyer_name: "Client Passant", p_buyer_phone: "+237690000001" });
  // Nothing has left the shelf before payment.
  expect(state.stockLots!.find((l) => l.lot_id === "lot-s")!.quantity).toBe(4);

  // On the board, under "To pay", by the last digits of the bill and the buyer's name; the pharmacist reads that it waits.
  await page.goto("/pharmacy");
  const ticket = page.getByTestId("board-col-pay").getByTestId("pharmacy-ticket");
  await expect(ticket).toContainText("Vente 001");
  await expect(ticket).toContainText("Client Passant");
  await expect(ticket.getByTestId("card-waiting")).toHaveText("En attente de paiement");
  await expect(ticket.getByTestId("card-main")).toHaveCount(0);
  await ticket.getByRole("link").first().click();
  const sale = page.getByTestId("counter-sale");
  await expect(sale).toContainText("À payer");
  await expect(sale).toContainText("En attente du paiement");
  await expect(sale.getByRole("button", { name: "Donner les médicaments" })).toHaveCount(0);

  // The cashier: Finance → Counter sales → open → take the payment → receipt without a patient.
  state.permissions = ["invoice.read", "invoice.create", "payment.record", "receipt.print"];
  await page.goto("/finance/invoices?view=counter");
  const row = page.getByTestId("counter-bill");
  await expect(row).toContainText("Client Passant");
  await expect(page.getByTestId("counter-summary")).toContainText("1 à payer");
  await row.getByRole("link", { name: /Ouvrir/ }).click();
  await expect(page.getByRole("heading", { name: "Vente au comptoir", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByTestId("receipt-counter")).toContainText("Vente au comptoir");
  await expect(page.getByTestId("receipt-counter")).toContainText("Client Passant");

  // Back at the pharmacy: hand over, first to expire first.
  state.permissions = ["stock.read", "pharmacy.dispense"];
  await page.goto("/pharmacy");
  const paid = page.getByTestId("board-col-give").getByTestId("pharmacy-ticket");
  await expect(paid.getByTestId("badge-paid")).toHaveText("Payé");
  await paid.getByTestId("card-main").click();
  await page.getByTestId("counter-sale").getByRole("button", { name: "Donner les médicaments" }).click();
  await expect(page.getByTestId("counter-sale")).toContainText("Remise par");
  await expect(page.getByTestId("counter-sale")).toContainText("AMX-SOON (4), AMX-LATE (2)");
  expect(state.stockLots!.find((l) => l.lot_id === "lot-l")!.quantity).toBe(28);
});

test("11.01 part 2: an unpaid counter sale is cancelled the same day with a reason", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.read", "pharmacy.dispense"];
  state.stockSetup = pharmacySetup();
  state.stockLots = [{ lot_id: "lot-l", location_id: "loc-2", item_id: "item-2", batch_number: "AMX", expiry_date: LATER, quantity: 30 }];
  await signIn(page, state);
  await page.goto("/pharmacy/new");
  const form = page.getByRole("form", { name: "Nouvelle vente au comptoir" });
  await form.getByLabel("Médicament").selectOption("item-2");
  await form.getByRole("button", { name: "Créer la facture" }).click();
  await expect(page.getByTestId("sale-message")).toBeVisible();
  await page.getByRole("button", { name: "Annuler la vente" }).click();
  const cancel = page.getByRole("form", { name: /Annuler la vente/ });
  await cancel.getByRole("button", { name: "Annuler la vente" }).click();
  await expect(page.getByTestId("counter-sale").getByRole("alert")).toContainText("raison");
  await cancel.getByLabel("Pourquoi est-elle annulée ?").fill("Le client est parti");
  await cancel.getByRole("button", { name: "Annuler la vente" }).click();
  await expect(page.getByTestId("counter-sale")).toContainText("Annulée : Le client est parti");
  await expect(page.getByRole("button", { name: "Annuler la vente" })).toHaveCount(0);
});

test("task 11: the pharmacist adds a medicine with its price and first delivery on the Stock page", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["pharmacy.dispense", "stock.read", "stock.movement.post", "procurement.manage", "medicine.price.manage"];
  state.stockSetup = setup([location("loc-2", "Pharmacie", "pharmacy")]);
  await signIn(page, state);
  await page.goto("/stock");
  // TD-295: the main button is the header's action, top right, as on every page of the menu.
  const action = page.getByTestId("page-action");
  await action.getByRole("button", { name: "Ajouter un médicament" }).click();
  await expect(action).toHaveCount(0);
  const form = page.getByTestId("add-medicine");
  await form.getByLabel("Nom", { exact: true }).fill("Amoxicilline 500 mg gélule");
  await form.getByLabel("Unité", { exact: true }).fill("gélule");
  await form.getByRole("button", { name: "Ajouter le médicament" }).click();
  // The price is required.
  await expect(form.getByRole("alert")).toHaveText("Saisissez un prix de vente supérieur à 0.");
  await form.getByLabel("Prix de vente par unité (XAF)").fill("75");
  await form.getByLabel("Quantité", { exact: true }).fill("30");
  await form.getByRole("button", { name: "Ajouter le médicament" }).click();
  await expect(form.getByRole("alert")).toHaveText(/saisissez la quantité, le numéro de lot et la date de péremption/);
  await form.getByLabel("Numéro de lot").fill("AMX-1");
  await form.getByLabel("Date de péremption").fill(LATER);
  await form.getByRole("button", { name: "Ajouter le médicament" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Amoxicilline" })).toContainText(/Amoxicilline 500 mg gélule ajouté, vendu à 75\sFCFA/);
  expect(state.rpcCalls.find((c) => c.name === "add_medicine")!.body).toMatchObject({ p_name: "Amoxicilline 500 mg gélule",
    p_unit: "gélule", p_price_minor: 75, p_location_id: "loc-2", p_quantity: 30, p_batch_number: "AMX-1", p_expiry_date: LATER });
  await expect(page.getByTestId("on-hand").getByRole("row", { name: /Amoxicilline/ })).toContainText("30");
});

test("TD-194: a prescription-only medicine warns at the counter and its prescription is recorded on the sale", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["stock.read", "pharmacy.dispense", "medicine.price.manage"];
  state.stockSetup = pharmacySetup();
  Object.assign((state.stockSetup.items as Record<string, unknown>[])[1]!, { category_kind: "medicine" });
  state.stockLots = [{ lot_id: "lot-l", location_id: "loc-2", item_id: "item-2", batch_number: "AMX-1", expiry_date: LATER, quantity: 30 }];
  await signIn(page, state);
  await page.goto("/stock");
  const row = page.getByTestId("on-hand").getByRole("row", { name: /Amoxicilline/ });
  await row.getByRole("button", { name: "Marquer sur ordonnance · Amoxicilline 500 mg gélule" }).click();
  await expect(row).toContainText("Sur ordonnance");
  expect(state.rpcCalls.find((c) => c.name === "set_prescription_only")!.body)
    .toMatchObject({ p_item_id: "item-2", p_row_version: 1, p_prescription_only: true });

  await page.goto("/pharmacy/new");
  const form = page.getByRole("form", { name: "Nouvelle vente au comptoir" });
  await expect(page.getByTestId("rx-details")).toHaveCount(0);
  await form.getByLabel("Médicament").selectOption("item-2");
  await expect(page.getByTestId("rx-warning")).toHaveText("Sur ordonnance : demandez l'ordonnance.");
  await form.getByLabel("Quantité (gélule)").fill("12");
  await form.getByRole("button", { name: "Créer la facture" }).click();
  await expect(form.getByRole("alert")).toContainText("indiquez qui l'a prescrit");
  expect(state.rpcCalls.some((c) => c.name === "create_counter_sale")).toBe(false);
  await form.getByLabel("Prescrit par").fill("Dr Ekane");
  await form.getByLabel("Ordonnance de").fill("Hôpital Laquintinie");
  await form.getByRole("button", { name: "Créer la facture" }).click();
  await expect(page.getByTestId("sale-message")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "create_counter_sale")!.body).toMatchObject({
    p_lines: [{ item_id: "item-2", quantity: 12, prescriber: "Dr Ekane", prescription_from: "Hôpital Laquintinie" }] });

  await expect(page.getByTestId("sale-rx")).toHaveText("Ordonnance : Dr Ekane, Hôpital Laquintinie");
});

// Screen standard, phase 4: the board.
const PHARMACIST = ["stock.read", "pharmacy.dispense"];
const AGO = (hours: number) => new Date(CLINIC_MORNING_MS - hours * 3600_000).toISOString();
const ticketRx = (id: string, label: string, family: string, more: Record<string, unknown> = {}) => ({ ...rx(), note_id: id, visit_id: `v-${id}`,
  service_label: label, pay_first: true, patient: { ...PATIENT, patient_id: `p-${id}`, family_name: family }, ...more });
function board() {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = PHARMACIST;
  state.stockSetup = pharmacySetup();
  state.stockLots = [{ lot_id: "lot-a", location_id: "loc-2", item_id: "item-2", batch_number: "AMX", expiry_date: LATER, quantity: 40 }];
  return state;
}
const col = (page: Page, stage: string) => page.getByTestId(`board-col-${stage}`).getByTestId("pharmacy-ticket");

test("a prescription is prepared, waits for its payment, and is then given with what was billed", async ({ page }) => {
  const state = board();
  state.pharmacyRx = [ticketRx("a", "C-009", "Zeta")];
  await signIn(page, state);
  await page.goto("/pharmacy");
  await expect(col(page, "pay")).toContainText("C-009");
  await expect(col(page, "pay").getByTestId("card-main")).toHaveText("Préparer");
  await col(page, "pay").getByTestId("card-main").click();
  await expect(page.getByTestId("ticket-code")).toHaveText("C-009");
  const form = page.getByRole("form", { name: "Servir l'ordonnance de ZETA Synthia" });
  await form.getByLabel("Que faire · Amoxicilline").selectOption("full");
  await form.getByLabel("Article en stock · Amoxicilline").selectOption("item-2");
  await form.getByLabel("Quantité (gélule) · Amoxicilline").fill("21");
  await page.getByTestId("rx-bill").click();
  await expect(page.getByTestId("card-waiting")).toHaveText("En attente de paiement");
  await expect(page.getByTestId("rx-pay")).toHaveCount(0);

  // Whoever takes money goes to the bill from the card.
  state.permissions = [...PHARMACIST, "payment.record", "invoice.read"];
  await page.goto("/pharmacy");
  await expect(col(page, "pay").getByTestId("card-main")).toHaveText("Encaisser");
  await expect(col(page, "pay").getByTestId("card-main")).toHaveAttribute("href", "/finance/invoices/visits/v-a");

  (state.pharmacyRx[0]!.bills as { settled: boolean }[])[0]!.settled = true;
  await page.reload();
  await expect(col(page, "give").getByTestId("badge-paid")).toHaveText("Payé");
  await col(page, "give").getByTestId("card-main").click();
  // Chosen when it was billed: not asked again.
  await expect(page.getByLabel("Quantité (gélule) · Amoxicilline")).toHaveValue("21");
  await page.getByRole("button", { name: "Donner les médicaments" }).click();
  await expect(page.getByTestId("pharmacy-given")).toContainText("21 gélule");
});

test("an emergency goes straight to To give, first; the backlog is behind its link; a search looks everywhere", async ({ page }) => {
  const state = board();
  state.pharmacyRx = [
    ticketRx("a", "C-001", "Zeta", { pay_first: false, signed_at: AGO(2) }),
    ticketRx("b", "C-002", "Beti", { pay_first: false, urgent: true, signed_at: AGO(1) }),
    ticketRx("c", "C-003", "Kalla", { pay_first: false, signed_at: AGO(50), patient: { ...PATIENT, family_name: "Kalla", phone_primary: "+237690000077" } }),
  ];
  await signIn(page, state);
  await page.goto("/pharmacy");
  await expect(col(page, "give")).toHaveCount(2);
  await expect(col(page, "give").first()).toContainText("C-002");
  await expect(col(page, "give").first().getByTestId("badge-urgent")).toHaveText("Urgent");
  await expect(page.getByTestId("pharmacy-ticket").filter({ hasText: "Kalla" })).toHaveCount(0);

  await page.getByLabel("Chercher par nom, numéro de ticket ou téléphone").fill("690 00 00 77");
  await expect(page.getByTestId("pharmacy-ticket")).toHaveCount(1);
  await expect(page.getByTestId("pharmacy-ticket")).toContainText("Kalla");
  // Found by the number, which is never shown.
  await expect(page.getByTestId("pharmacy-board")).not.toContainText("690");
  await page.getByLabel("Chercher par nom, numéro de ticket ou téléphone").fill("");
  await expect(col(page, "give")).toHaveCount(2);

  await page.getByRole("link", { name: "Jours précédents (1)" }).click();
  await expect(page).toHaveURL(/view=backlog/);
  await expect(page.getByTestId("pharmacy-ticket")).toHaveCount(1);
  await expect(page.getByTestId("pharmacy-ticket")).toContainText("C-003");
  await expect(page.getByTestId("board-col-done")).toHaveCount(0);
});

test("the old addresses lead to the new places", async ({ page }) => {
  const state = board();
  state.pharmacyRx = [ticketRx("a", "C-001", "Zeta")];
  await signIn(page, state);
  for (const [from, to] of [["?tab=queue&note=a", /\/pharmacy\/rx\/a$/], ["?tab=sell", /\/pharmacy\/new$/], ["?tab=sales", /\/pharmacy\/history$/],
    ["?tab=given", /\/pharmacy\/history$/], ["?tab=stock", /\/stock$/], ["?tab=queue", /\/pharmacy\?tab=queue$/]] as const) {
    await page.goto(`/pharmacy${from}`);
    await expect(page).toHaveURL(to);
  }
  await expect(page.getByTestId("pharmacy-board")).toBeVisible();
});

test("before the database update the board is put together from the lists of before", async ({ page }) => {
  const state = board();
  state.oldPharmacy = true;
  state.pharmacyRx = [ticketRx("a", "C-001", "Zeta"), ticketRx("b", "C-002", "Beti", { pay_first: false })];
  await signIn(page, state);
  await page.goto("/pharmacy/new");
  const form = page.getByRole("form", { name: "Nouvelle vente au comptoir" });
  await form.getByLabel("Médicament").selectOption("item-2");
  await form.getByRole("button", { name: "Créer la facture" }).click();
  await expect(page.getByTestId("counter-sale")).toContainText("À payer");
  await page.getByRole("link", { name: "← Pharmacie" }).click();
  await expect(col(page, "pay")).toHaveCount(2);
  await expect(col(page, "give")).toContainText("Beti");
  await page.getByLabel("Chercher par nom, numéro de ticket ou téléphone").fill("beti");
  await expect(page.getByTestId("pharmacy-ticket")).toHaveCount(1);
});

test("in English, on a phone", async ({ page }) => {
  const state = board();
  state.pharmacyRx = [ticketRx("a", "C-001", "Zeta", { pay_first: false })];
  await signIn(page, state);
  await page.evaluate(() => localStorage.setItem("qlinicpal.locale", "en"));
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/pharmacy");
  await expect(page.getByTestId("page-action")).toHaveText("New sale");
  await expect(col(page, "give").getByTestId("card-main")).toHaveText("Give medicine");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
