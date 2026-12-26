import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 15: cash registers: open, close, reconcile, discrepancies (07.05-07.08). Synthetic data only.
const CASHIER = ["invoice.read", "invoice.create", "payment.record", "receipt.print", "cash_session.open", "cash_session.close",
  "billing.adjustment.request"];
const OWNER = ["clinic.settings.manage", "staff.manage", "audit.read", "invoice.read", "cash_session.reconcile", "finance.reports.read",
  "expense.create", "expense.approve"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const hoursAgo = (h: number) => new Date(CLINIC_MORNING_MS - h * 3600_000).toISOString();

test("the cashier opens the register, counts by notes and closes with a shortfall and a note", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = CASHIER;
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await expect(page).toHaveURL(/\/finance\/cash$/);
  const openForm = page.getByRole("form", { name: "Ouvrir ma caisse" });
  await openForm.getByLabel("Fonds de caisse").fill("10000");
  await openForm.getByRole("button", { name: "Ouvrir la caisse" }).click();

  const register = page.getByRole("region", { name: "Ma caisse est ouverte" });
  await expect(register).toContainText("10 000 FCFA");
  await expect(register).toContainText("0 reçu(s) pour l'instant");
  await expect(register).not.toContainText("Espèces attendues"); // blind count
  expect(state.rpcCalls.find((c) => c.name === "open_cash_session")!.body).toMatchObject({ p_opening_float_minor: 10000 });

  // Payments taken meanwhile: the server expects 25 000.
  state.cashSessions![0]!.live_expected_minor = 25000;
  state.cashSessions![0]!.cash_in_minor = 15000;
  await register.getByRole("button", { name: "Compter par billets et pièces" }).click();
  await register.getByLabel("10 000 FCFA ×").fill("2");
  await register.getByLabel("2 000 FCFA ×").fill("2");
  await register.getByLabel("500 FCFA ×").fill("1");
  await expect(register.getByLabel("Espèces comptées")).toHaveValue("24500");
  await register.getByRole("button", { name: "Fermer la caisse" }).click();
  await expect(register.getByRole("alert")).toHaveText(
    "Le comptage diffère des espèces attendues : expliquez l'écart dans la note (3 caractères au moins).");
  await register.getByLabel("Note de clôture").fill("Erreur de monnaie");
  await register.getByRole("button", { name: "Fermer la caisse" }).click();

  const result = page.getByRole("region", { name: "Caisse fermée" });
  await expect(result.getByTestId("cash-figures")).toContainText("25 000 FCFA");
  await expect(result.getByTestId("cash-figures")).toContainText("24 500 FCFA");
  await expect(result).toContainText("Manque 500 FCFA");
  await expect(result).toContainText("Note de clôture : Erreur de monnaie");
  // The register can be opened again.
  await expect(page.getByRole("form", { name: "Ouvrir ma caisse" })).toBeVisible();
});

test("the owner checks a closed register with a note on its difference", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  state.cashSessions = [
    { id: "cs-1", cashier_name: "Carl Cashier", mine: false, status: "closed", opening_float_minor: 10000, opened_at: hoursAgo(9),
      closed_at: hoursAgo(1), counted_minor: 24500, close_note: "Erreur de monnaie", row_version: 2, receipts: 2,
      cash_in_minor: 17000, cash_out_minor: 2000, live_expected_minor: 25000, other_methods: { mobile_money: 3000 },
      receipt_list: [
        { id: "r-1", receipt_number: "ESP-REC-2026-000001", received_at: hoursAgo(8), total_minor: 5000, cash_minor: 5000,
          reversed: false, reversed_after_close: false },
        { id: "r-2", receipt_number: "ESP-REC-2026-000002", received_at: hoursAgo(7), total_minor: 15000, cash_minor: 12000,
          reversed: false, reversed_after_close: false }] },
    { id: "cs-2", cashier_name: "Cora Caisse", mine: false, status: "open", opening_float_minor: 0, opened_at: hoursAgo(2),
      row_version: 1, receipts: 1, cash_in_minor: 5000, cash_out_minor: 0, live_expected_minor: 5000 },
  ];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await expect(page).toHaveURL(/\/finance\/sessions$/);
  const table = page.getByTestId("cash-sessions");
  await expect(table.getByRole("row", { name: /Carl Cashier/ })).toContainText("À vérifier");
  await expect(table.getByRole("row", { name: /Carl Cashier/ })).toContainText("Manque 500 FCFA");
  await expect(table.getByRole("row", { name: /Cora Caisse/ })).toContainText("Ouverte");

  await table.getByRole("link", { name: "Carl Cashier" }).click();
  await expect(page.getByRole("heading", { name: "Caisse de Carl Cashier" })).toBeVisible();
  await expect(page.getByTestId("cash-figures")).toContainText("− 2 000 FCFA");
  await expect(page.getByText("Mobile money 3 000 FCFA")).toBeVisible();
  await expect(page.getByTestId("cash-receipts")).toContainText("ESP-REC-2026-000002");
  const check = page.getByRole("form", { name: "Vérifier cette caisse" });
  await check.getByRole("button", { name: "Marquer comme vérifiée" }).click();
  await expect(check.getByRole("alert")).toHaveText("Expliquez ce qui a été décidé pour l'écart (3 caractères au moins).");
  await check.getByLabel("Note").fill("Retenue sur salaire");
  await check.getByRole("button", { name: "Marquer comme vérifiée" }).click();
  await expect(page.getByText(/Vérifiée par Aline Mbarga.*Retenue sur salaire/)).toBeVisible();
  await expect(page.getByRole("form", { name: "Vérifier cette caisse" })).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "reconcile_cash_session")!.body).toMatchObject({ p_session_id: "cs-1",
    p_row_version: 2, p_note: "Retenue sur salaire" });
});

test("the owner sees discrepancies per cashier, registers left open and cash taken outside a register", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  const closed = (id: string, name: string, counted: number, status: "closed" | "reconciled" = "closed") => ({ id, cashier_name: name,
    mine: false, status, opening_float_minor: 0, opened_at: hoursAgo(10), closed_at: hoursAgo(2), counted_minor: counted, row_version: 2,
    receipts: 1, cash_in_minor: 10000, cash_out_minor: 0, live_expected_minor: 10000 });
  state.cashSessions = [closed("cs-1", "Carl Cashier", 9000), closed("cs-2", "Carl Cashier", 10000, "reconciled"),
    closed("cs-3", "Cora Caisse", 10300),
    { id: "cs-4", cashier_name: "Cora Caisse", mine: false, status: "open", opening_float_minor: 0, opened_at: hoursAgo(30),
      row_version: 1, receipts: 0, cash_in_minor: 0, cash_out_minor: 0, live_expected_minor: 0 }];
  state.cashOutside = [{ id: "r-9", receipt_number: "ESP-REC-2026-000009", received_at: hoursAgo(3), site_name: "Clinique Espoir",
    timezone: "Africa/Douala", received_by_name: "Carl Cashier", cash_minor: 4000, reversed: false }];
  await signIn(page, state);
  await page.goto("/finance/discrepancies");
  const perCashier = page.getByTestId("cash-cashiers");
  await expect(perCashier.getByRole("row", { name: /Carl Cashier/ })).toContainText("1 000 FCFA");
  await expect(perCashier.getByRole("row", { name: /Cora Caisse/ })).toContainText("300 FCFA");
  await expect(perCashier.getByRole("row", { name: /^Total/ })).toContainText("1 000 FCFA");
  const differences = page.getByRole("region", { name: "Caisses avec un écart" });
  await expect(differences.getByRole("row")).toHaveCount(3); // header + 2
  await expect(page.getByRole("region", { name: "Caisses ouvertes depuis plus de 24 heures" })).toContainText("Cora Caisse");
  await expect(page.getByTestId("cash-outside")).toContainText("ESP-REC-2026-000009");
  await expect(page.getByTestId("cash-outside")).toContainText("4 000 FCFA");
});

test("other staff do not see Finance", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["patient.read", "queue.manage", "clinical.read"];
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Finances", exact: true })).toHaveCount(0);
});
