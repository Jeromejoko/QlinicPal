import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";

// Backlog 14 Dec 2026, task 9: "New bill" for a patient without an open visit (a certificate, a copy of the record).
// Synthetic patients only.
const CASHIER = ["patient.read", "invoice.read", "invoice.create", "payment.record", "receipt.print"];

function seed(state: MockState) {
  state.hasClinic = true;
  state.permissions = CASHIER;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  state.services = [{ id: "svc-1", name: "Certificat médical", code: null, category: "other", archived: false, row_version: 1,
    prices: [{ amount_minor: 3000, valid_from: "2026-11-02T08:00:00Z", set_by: "Owner Synthia" }] }];
}

async function signIn(page: Page, state: MockState, path: string) {
  await mockSupabase(page, state);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.goto(path);
}

test("without an open visit, New bill starts a bill for the patient: bill, issue, pay, receipt", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state, "/patients/p-1");

  await page.getByTestId("patient-links").getByRole("link", { name: "Factures" }).click();
  await page.getByRole("link", { name: "Nouvelle facture" }).click();
  // One site: the bill starts at once.
  await expect(page).toHaveURL(/\/finance\/invoices\/bills\/inv-1$/);
  expect(state.rpcCalls.find((c) => c.name === "start_patient_bill")!.body).toMatchObject({
    p_organization_id: ORG_ID, p_facility_id: state.facility.id, p_patient_id: "p-1" });
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByText("Hors visite")).toBeVisible();

  await page.getByLabel("Service").selectOption({ label: "Certificat médical · 3 000 FCFA" });
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByTestId("invoice-total")).toHaveText(/3\s000\sFCFA/);
  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByRole("heading", { name: "ESP-INV-2026-000001" })).toBeVisible();

  const payment = page.getByRole("form", { name: "Encaisser" });
  await payment.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByTestId("receipt-number")).toHaveText("ESP-REC-2026-000001");
  await expect(page.getByTestId("receipt")).toContainText("NGO TESTA Hélène");
  await page.getByRole("link", { name: "Retour à la facture" }).click();
  await expect(page).toHaveURL(/\/finance\/invoices\/bills\/inv-1$/);
  await expect(page.getByRole("link", { name: "Voir / imprimer" })).toBeVisible();

  // The patient's history lists it and opens it again.
  await page.getByRole("link", { name: "Historique de facturation" }).first().click();
  await expect(page.getByTestId("history-invoice")).toHaveCount(1);
  await page.getByTestId("history-invoice").getByRole("link").click();
  await expect(page).toHaveURL(/\/finance\/invoices\/bills\/inv-1$/);
});

test("with several sites, the cashier chooses where the bill is made", async ({ page }) => {
  const state = freshState();
  seed(state);
  state.otherSites = [{ id: "fac-2", name: "Annexe Bonabéri", timezone: "Africa/Douala" }];
  await signIn(page, state, "/finance/invoices/bills/new?patient=p-1");
  await expect(page.getByRole("heading", { name: "Nouvelle facture" })).toBeVisible();
  expect(state.rpcCalls.some((c) => c.name === "start_patient_bill")).toBe(false);
  await page.getByLabel("Site").selectOption({ label: "Annexe Bonabéri" });
  await page.getByRole("button", { name: "Commencer la facture" }).click();
  await expect(page).toHaveURL(/\/finance\/invoices\/bills\/inv-1$/);
  expect(state.rpcCalls.find((c) => c.name === "start_patient_bill")!.body).toMatchObject({ p_facility_id: "fac-2", p_patient_id: "p-1" });
});
