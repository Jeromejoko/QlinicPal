import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 16: expense categories, expenses, approvals, transaction register (07.01-07.04). Synthetic data only.
const CASHIER = ["invoice.read", "invoice.create", "payment.record", "cash_session.open", "cash_session.close", "expense.create"];
const OWNER = ["clinic.settings.manage", "staff.manage", "audit.read", "invoice.read", "cash_session.reconcile", "finance.reports.read",
  "expense.create", "expense.approve"];
const CATEGORIES = [{ id: "cat-1", name: "Transport", archived: false, row_version: 1 },
  { id: "cat-2", name: "Loyer", archived: false, row_version: 1 }, { id: "cat-3", name: "Ancienne", archived: true, row_version: 2 }];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const expense = (id: string, status: string, mine: boolean, extra: Record<string, unknown> = {}) => ({
  id, expense_number: `ESP-EXP-2026-00000${id.slice(-1)}`, facility_id: "f-1", site_name: "Clinique Espoir", timezone: "Africa/Douala",
  category_id: "cat-1", category_name: "Transport", description: "Carburant du groupe électrogène", amount_minor: 15000, currency: "XAF",
  spent_on: "2026-12-01", payee: "Station Akwa", status, mine, requested_by_name: mine ? "Aline Mbarga" : "Carl Cashier",
  requested_at: new Date(CLINIC_MORNING_MS).toISOString(), decided_by_name: null, decided_at: null, decision_note: null, paid_by_name: null, paid_at: null,
  method: null, provider: null, reference: null, in_register: false, row_version: 1, ...extra });

test("the cashier records an expense, then pays an approved one in cash", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = CASHIER;
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  state.expenses = [expense("ex-9", "approved", true, { decided_by_name: "Odile Owner", decided_at: new Date(CLINIC_MORNING_MS).toISOString() })];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("link", { name: "Dépenses et factures" }).click();
  await expect(page.getByRole("link", { name: "Dépenses", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Gérer les catégories" })).toHaveCount(0);

  await page.getByRole("button", { name: "Nouvelle dépense" }).click();
  const form = page.getByRole("form", { name: "Nouvelle dépense" });
  await expect(form.getByLabel("Catégorie").locator("option")).toHaveText(["Choisir…", "Transport", "Loyer"]); // not archived
  await form.getByRole("button", { name: "Enregistrer la dépense" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choisissez une catégorie.");
  await form.getByLabel("Catégorie").selectOption("Loyer");
  await form.getByLabel("Montant").fill("75000");
  await form.getByLabel("Payé à (facultatif)").fill("Bailleur");
  await form.getByLabel("Objet de la dépense").fill("Loyer de décembre");
  await form.getByRole("button", { name: "Enregistrer la dépense" }).click();
  const waiting = page.getByRole("region", { name: "En attente d'approbation" });
  const mine = waiting.getByRole("article", { name: "ESP-EXP-2026-000002" });
  await expect(mine).toContainText("75 000 FCFA");
  await expect(mine).toContainText("Vous l'avez demandée : une autre personne l'approuve.");
  expect(state.rpcCalls.find((c) => c.name === "create_expense")!.body).toMatchObject({ p_category_id: "cat-2", p_amount_minor: 75000,
    p_payee: "Bailleur", p_description: "Loyer de décembre" });

  const toPay = page.getByRole("region", { name: "Approuvées, à payer" }).getByRole("article", { name: "ESP-EXP-2026-000009" });
  await expect(toPay).toContainText("Approuvée par Odile Owner");
  await toPay.getByRole("button", { name: "Payer" }).click();
  await expect(toPay).toContainText("Payée en espèces, elle sort de votre caisse si elle est ouverte sur ce site.");
  await toPay.getByRole("button", { name: "Confirmer le paiement" }).click();
  const history = page.getByRole("region", { name: "Payées, refusées ou retirées" });
  const paid = history.getByRole("article", { name: "ESP-EXP-2026-000009" });
  await expect(paid).toContainText("Payée par Aline Mbarga");
  await expect(paid).toContainText("depuis la caisse");
  await expect(paid.getByRole("button", { name: "Payer" })).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "pay_expense")!.body).toMatchObject({ p_method: "cash", p_reference: null });

  // Withdrawing its own request.
  await mine.getByRole("button", { name: "Retirer la demande" }).click();
  await expect(history.getByRole("article", { name: "ESP-EXP-2026-000002" })).toContainText("Retirée");
});

test("the owner approves one expense and rejects another with a note", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  state.expenses = [expense("ex-1", "pending", false), expense("ex-2", "pending", false, { description: "Taxi sans reçu", amount_minor: 3000 })];
  await signIn(page, state);
  await page.goto("/finance/expenses");
  const waiting = page.getByRole("region", { name: "En attente d'approbation" });
  const first = waiting.getByRole("article", { name: "ESP-EXP-2026-000001" });
  await first.getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByRole("region", { name: "Approuvées, à payer" }).getByRole("article", { name: "ESP-EXP-2026-000001" }))
    .toContainText("Approuvée par Aline Mbarga");

  const second = waiting.getByRole("article", { name: "ESP-EXP-2026-000002" });
  await second.getByRole("button", { name: "Refuser" }).click();
  await second.getByRole("button", { name: "Confirmer le refus" }).click();
  await expect(second.getByRole("alert")).toHaveText("Indiquez le motif du refus (3 caractères au moins).");
  await second.getByLabel("Motif du refus").fill("Pas de justificatif");
  await second.getByRole("button", { name: "Confirmer le refus" }).click();
  const history = page.getByRole("region", { name: "Payées, refusées ou retirées" }).getByRole("article", { name: "ESP-EXP-2026-000002" });
  await expect(history).toContainText("Refusée par Aline Mbarga · Pas de justificatif");
});

test("the owner manages categories", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  await signIn(page, state);
  await page.goto("/finance/expenses");
  await page.getByRole("link", { name: "Gérer les catégories" }).click();
  await page.getByLabel("Nouvelle catégorie").fill("loyer");
  await page.getByRole("button", { name: "Ajouter la catégorie" }).click();
  await expect(page.getByRole("alert")).toHaveText("Une catégorie porte déjà ce nom.");
  await page.getByLabel("Nouvelle catégorie").fill("Carburant");
  await page.getByRole("button", { name: "Ajouter la catégorie" }).click();
  await expect(page.getByTestId("categories")).toContainText("Carburant");
  await page.getByRole("button", { name: "Archiver Transport" }).click();
  await expect(page.getByRole("button", { name: "Rétablir Transport" })).toBeVisible();
  expect(state.expenseCategories.find((c) => c.name === "Transport")!.archived).toBe(true);
});

test("the owner reads the transaction register with totals per method", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  const at = new Date(CLINIC_MORNING_MS).toISOString();
  const entry = (id: string, kind: string, reference: string, lines: Record<string, unknown>[]) => ({ id, kind, reference, occurred_at: at,
    site_name: "Clinique Espoir", timezone: "Africa/Douala", currency: "XAF", by_name: "Carl Cashier", in_register: true,
    lines: lines.map((l) => ({ debit_minor: 0, credit_minor: 0, category_name: null, ...l })) });
  state.register = { currency: "XAF", count: 3, entries: [
    entry("j-3", "expense", "ESP-EXP-2026-000001", [{ account: "expenses", debit_minor: 2500, category_name: "Transport" },
      { account: "cash", credit_minor: 2500 }]),
    entry("j-2", "payment", "ESP-REC-2026-000002", [{ account: "mobile_money", debit_minor: 3000 }, { account: "patient_revenue", credit_minor: 3000 }]),
    entry("j-1", "payment", "ESP-REC-2026-000001", [{ account: "cash", debit_minor: 5000 }, { account: "patient_revenue", credit_minor: 5000 }]),
  ], totals: { cash: { debit_minor: 5000, credit_minor: 2500 }, mobile_money: { debit_minor: 3000, credit_minor: 0 },
    patient_revenue: { debit_minor: 0, credit_minor: 8000 }, expenses: { debit_minor: 2500, credit_minor: 0 } } };
  await signIn(page, state);
  await page.goto("/finance");
  await page.getByRole("link", { name: "Recettes" }).click();
  await page.getByRole("link", { name: "Transactions" }).click();
  await expect(page.getByTestId("journal-summary")).toContainText("Reçu des patients8 000 FCFA");
  await expect(page.getByTestId("journal-summary")).toContainText("Dépenses payées2 500 FCFA");
  const methods = page.getByTestId("journal-methods");
  await expect(methods.getByRole("row", { name: /Espèces/ })).toContainText("5 000 FCFA");
  await expect(methods.getByRole("row", { name: /Espèces/ })).toContainText("2 500 FCFA");
  await expect(methods.getByRole("row", { name: /Mobile money/ })).toContainText("3 000 FCFA");
  const entries = page.getByTestId("journal-entries");
  await expect(entries.getByRole("row", { name: /ESP-EXP-2026-000001/ })).toContainText("Dépense");
  await expect(entries.getByRole("row", { name: /ESP-EXP-2026-000001/ })).toContainText("Transport");
  await expect(entries.getByRole("row")).toHaveCount(4);
});

test("a cashier does not see the transaction register", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = CASHIER;
  await signIn(page, state);
  await page.goto("/finance/cash");
  await expect(page.getByRole("link", { name: "Dépenses et factures" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Recettes" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Transactions" })).toHaveCount(0);
});
