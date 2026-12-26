import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 17: suppliers, supplier bills and payments, receivables, payables, statement, cash flow, export (07.09-07.14).
// Synthetic data only.
const STOCK = ["expense.create"];
const OWNER = ["clinic.settings.manage", "staff.manage", "audit.read", "invoice.read", "cash_session.reconcile", "finance.reports.read",
  "expense.create", "expense.approve", "data.export"];
const CATEGORIES = [{ id: "cat-1", name: "Fournitures médicales", archived: false, row_version: 1 },
  { id: "cat-2", name: "Loyer", archived: false, row_version: 1 }];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const bill = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, bill_number: `ESP-BIL-2026-00000${id.slice(-1)}`, facility_id: "f-1", site_name: "Clinique Espoir", timezone: "Africa/Douala",
  supplier_id: "sup-1", supplier_name: "Pharma Distribution SARL", supplier_reference: "FAC-881", category_id: "cat-1",
  category_name: "Fournitures médicales", description: "Gants et compresses", amount_minor: 50000, paid_minor: 0, currency: "XAF",
  bill_date: "2026-11-20", due_date: "2026-12-20", status, mine: false, requested_by_name: "Ivan Inventory",
  requested_at: new Date(CLINIC_MORNING_MS).toISOString(), decided_by_name: "Odile Owner", decided_at: new Date(CLINIC_MORNING_MS).toISOString(), decision_note: null,
  row_version: 1, payments: [], ...extra });

test("a supplier is added, a bill recorded, and an approved bill paid in two parts", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = STOCK;
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  state.suppliers = [{ id: "sup-1", name: "Pharma Distribution SARL", phone: null, note: null, archived: false, row_version: 1 }];
  state.supplierBills = [bill("bil-9", "approved")];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("link", { name: "Dépenses et factures" }).click();
  await page.getByRole("link", { name: "Fournisseurs" }).click();
  await expect(page.getByRole("link", { name: "Recettes" })).toHaveCount(0);

  await page.getByRole("button", { name: "Fournisseurs (1)" }).click();
  const list = page.getByRole("region", { name: "Fournisseurs" });
  await list.getByLabel("Nom du fournisseur").fill("pharma distribution sarl");
  await list.getByRole("button", { name: "Ajouter le fournisseur" }).click();
  await expect(list.getByRole("alert")).toHaveText("Un fournisseur porte déjà ce nom.");
  await list.getByLabel("Nom du fournisseur").fill("Labo Réactifs");
  await list.getByRole("button", { name: "Ajouter le fournisseur" }).click();
  await expect(list.getByTestId("suppliers")).toContainText("Labo Réactifs");

  await page.getByRole("button", { name: "Nouvelle facture fournisseur" }).click();
  const form = page.getByRole("form", { name: "Nouvelle facture fournisseur" });
  await form.getByLabel("Fournisseur").selectOption("Labo Réactifs");
  await form.getByLabel("Catégorie").selectOption("Fournitures médicales");
  await form.getByLabel("Montant").fill("12000");
  await form.getByLabel("Objet de la dépense").fill("Réactifs NFS");
  await form.getByRole("button", { name: "Enregistrer la facture" }).click();
  const mine = page.getByRole("region", { name: "En attente d'approbation" }).getByRole("article", { name: "ESP-BIL-2026-000002" });
  await expect(mine).toContainText("12 000 FCFA");
  await expect(mine).toContainText("Vous l'avez demandée : une autre personne l'approuve.");
  expect(state.rpcCalls.find((c) => c.name === "create_supplier_bill")!.body).toMatchObject({ p_supplier_id: "sup-2",
    p_category_id: "cat-1", p_amount_minor: 12000 });

  // First part in cash, the rest by Mobile Money.
  const toPay = page.getByRole("region", { name: "Approuvées, à payer" }).getByRole("article", { name: "ESP-BIL-2026-000009" });
  await toPay.getByRole("button", { name: "Payer" }).click();
  await expect(toPay.getByLabel("Montant payé maintenant")).toHaveValue("50000");
  await toPay.getByLabel("Montant payé maintenant").fill("60000");
  await toPay.getByRole("button", { name: "Confirmer le paiement" }).click();
  await expect(toPay.getByRole("alert")).toHaveText("C'est plus que le reste à payer.");
  await toPay.getByLabel("Montant payé maintenant").fill("20000");
  await toPay.getByRole("button", { name: "Confirmer le paiement" }).click();
  await expect(toPay).toContainText("Payée en partie");
  await expect(toPay).toContainText("Reste à payer : 30 000 FCFA");
  await expect(toPay).toContainText("depuis la caisse");
  await toPay.getByRole("button", { name: "Payer" }).click();
  await toPay.getByLabel("Moyen").selectOption("Mobile money");
  await toPay.getByLabel("Référence").fill("OM2612.99");
  await toPay.getByRole("button", { name: "Confirmer le paiement" }).click();
  const paid = page.getByRole("region", { name: "Payées, refusées ou retirées" }).getByRole("article", { name: "ESP-BIL-2026-000009" });
  await expect(paid).toContainText("Payée");
  await expect(paid.getByRole("list", { name: "Paiements" }).getByRole("listitem")).toHaveCount(2);
  expect(state.rpcCalls.filter((c) => c.name === "pay_supplier_bill").map((c) => c.body.p_amount_minor)).toEqual([20000, 30000]);
});

test("the owner approves a supplier bill", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  state.supplierBills = [bill("bil-1", "pending", { decided_by_name: null, decided_at: null })];
  await signIn(page, state);
  await page.goto("/finance/suppliers");
  await page.getByRole("region", { name: "En attente d'approbation" }).getByRole("article", { name: "ESP-BIL-2026-000001" })
    .getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByRole("region", { name: "Approuvées, à payer" }).getByRole("article", { name: "ESP-BIL-2026-000001" }))
    .toContainText("Approuvée par Aline Mbarga");
});

test("the owner reads receivables, payables, the statement and the cash flow, then exports a CSV", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  const at = new Date(CLINIC_MORNING_MS - 45 * 86400000).toISOString();
  state.reports = {
    accounts_receivable: { currency: "XAF", total_minor: 6000, count: 2, buckets: { d0_30: 3000, d31_60: 3000, d61_90: 0, d90_plus: 0 },
      invoices: [
        { id: "i-1", invoice_number: "ESP-FAC-2026-000003", patient_number: "ESP-000003", issued_at: at, site_name: "Clinique Espoir",
          timezone: "Africa/Douala", total_minor: 3000, paid_minor: 0, due_minor: 3000, days: 45 },
        { id: "i-2", invoice_number: "ESP-FAC-2026-000002", patient_number: "ESP-000002", issued_at: new Date(CLINIC_MORNING_MS).toISOString(),
          site_name: "Clinique Espoir", timezone: "Africa/Douala", total_minor: 5000, paid_minor: 2000, due_minor: 3000, days: 0 }] },
    accounts_payable: { currency: "XAF", total_minor: 12000, count: 1,
      buckets: { not_due: 0, d1_30: 0, d31_60: 12000, d61_90: 0, d90_plus: 0 },
      suppliers: [{ supplier_name: "Labo Réactifs", bills: 1, due_minor: 12000, overdue_minor: 12000 }],
      bills: [{ id: "b-1", bill_number: "ESP-BIL-2026-000001", supplier_name: "Labo Réactifs", supplier_reference: null,
        due_date: "2026-10-28", amount_minor: 12000, paid_minor: 0, due_minor: 12000, late_days: 40 }] },
    finance_statement: { currency: "XAF", received_minor: 10000, reversed_minor: 0, refunded_minor: 0, net_revenue_minor: 10000,
      expenses: [{ category_name: "Loyer", amount_minor: 1500 }], expenses_minor: 1500, result_minor: 8500,
      billed: [{ category: "consultation", amount_minor: 10000 }, { category: "laboratory", amount_minor: 3000 }], discounts_minor: 0 },
    cash_flow: { currency: "XAF", grain: "day", rows: [{ period: "2026-12-07", in_minor: 10000, out_minor: 1500, net_minor: 8500,
      running_minor: 8500, methods: { cash: { in_minor: 8000, out_minor: 1500 }, mobile_money: { in_minor: 2000, out_minor: 0 } } }] },
  };
  state.exportResult = { columns: ["number", "description", "amount", "status"],
    rows: [["ESP-EXP-2026-000001", "Loyer; décembre", 1500, "paid"], ["ESP-EXP-2026-000002", "=CMD()", 300, "pending"]] };
  await signIn(page, state);
  await page.goto("/finance");
  await page.getByRole("navigation", { name: "Finances" }).getByRole("link", { name: "Recettes" }).click();
  await page.getByRole("navigation", { name: "Recettes" }).getByRole("link", { name: "Rapports" }).click();

  const ar = page.getByTestId("receivables-summary");
  await expect(ar).toContainText("Total dû (2 factures)6 000 FCFA");
  await expect(ar).toContainText("31 à 60 jours3 000 FCFA");
  await expect(page.getByTestId("receivables").getByRole("row", { name: /ESP-FAC-2026-000003/ })).toContainText("ESP-000003");

  await page.getByRole("button", { name: "Dû aux fournisseurs" }).click();
  await expect(page.getByTestId("payables-summary")).toContainText("31 à 60 jours de retard12 000 FCFA");
  await expect(page.getByTestId("payables-suppliers").getByRole("row", { name: /Labo Réactifs/ })).toContainText("12 000 FCFA");
  await expect(page.getByTestId("payables").getByRole("row", { name: /ESP-BIL-2026-000001/ })).toContainText("40");

  await page.getByRole("button", { name: "Recettes et dépenses" }).click();
  const statement = page.getByTestId("statement");
  await expect(statement.getByRole("row", { name: /Recettes nettes/ })).toContainText("10 000 FCFA");
  await expect(statement.getByRole("row", { name: /Loyer/ })).toContainText("1 500 FCFA");
  await expect(statement.getByRole("row", { name: /Résultat/ })).toContainText("8 500 FCFA");
  await expect(page.getByRole("region", { name: "Facturé sur la période" })).toContainText("Laboratoire");

  await page.getByRole("button", { name: "Flux de trésorerie" }).click();
  await expect(page.getByTestId("cashflow-summary")).toContainText("Solde8 500 FCFA");
  await expect(page.getByTestId("cashflow").getByRole("row")).toHaveCount(2);

  const exportCard = page.getByRole("region", { name: "Export pour le comptable" });
  await exportCard.getByLabel("Quoi exporter").selectOption("Dépenses");
  const download = page.waitForEvent("download");
  await exportCard.getByRole("button", { name: "Télécharger le CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^qlinicpal-expenses-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await readFile((await file.path())!, "utf8");
  expect(csv.replace(/^\uFEFF/, "").split("\r\n").slice(0, 3)).toEqual(["Numéro;Objet;Montant;Statut",
    'ESP-EXP-2026-000001;"Loyer; décembre";1500;Payée', "ESP-EXP-2026-000002;'=CMD();300;En attente"]);
  await expect(exportCard.getByRole("status")).toHaveText("Fichier prêt : 2 lignes.");
  expect(state.rpcCalls.find((c) => c.name === "export_finance")!.body).toMatchObject({ p_kind: "expenses" });
});

test("someone with only the export permission sees the export, not the reports", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["staff.manage", "data.export"];
  await signIn(page, state);
  await page.goto("/finance");
  await expect(page.getByRole("region", { name: "Export pour le comptable" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Dû par les patients" })).toHaveCount(0);
  await expect(page.getByLabel("Du")).toBeVisible();
});
