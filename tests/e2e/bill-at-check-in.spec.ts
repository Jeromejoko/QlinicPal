import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";
import { chooseLanguage } from "./menu";
import { continueUnpaid } from "./today";

// Backlog 14 Dec 2026, task 8: the bill starts at check-in. Synthetic patients only.
const OWNER = ["service.catalog.manage", "price.manage", "invoice.read", "invoice.create", "payment.record", "clinic.settings.manage",
  "patient.read", "patient.create", "visit.checkin", "queue.manage"];
const CASHIER = ["invoice.read", "invoice.create", "payment.record", "receipt.print"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  state.services = [["Consultation générale", 5000, "consultation"], ["Consultation de contrôle", 2500, "consultation"],
    ["Pansement simple", 1500, "nursing"]].map(([name, amount, category], i) => ({
    id: `svc-${i + 1}`, name: String(name), code: null, category: String(category), archived: false, row_version: 1,
    prices: [{ amount_minor: Number(amount), valid_from: "2026-11-02T08:00:00Z", set_by: "Owner Synthia" }],
  }));
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}

test("the owner chooses what each type of visit bills; checking in opens the bill with it", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  await page.goto("/settings/services");
  const box = page.getByTestId("check-in-billing");
  await expect(box.getByRole("heading", { name: "Facturé à l'arrivée" })).toBeVisible();
  await expect(box.getByLabel("Consultation", { exact: true })).toHaveValue("");
  await box.getByLabel("Consultation", { exact: true }).selectOption({ label: "Consultation générale · 5 000 FCFA" });
  await expect(box.getByRole("status")).toHaveText("Enregistré.");
  await box.getByLabel("Contrôle / suivi").selectOption({ label: "Consultation de contrôle · 2 500 FCFA" });
  await expect(box.getByRole("status")).toHaveCount(1);
  await expect.poll(() => state.rpcCalls.filter((c) => c.name === "set_visit_type_service").length).toBe(2);
  expect(state.rpcCalls.filter((c) => c.name === "set_visit_type_service").map((c) => c.body)).toMatchObject([
    { p_visit_type: "consultation", p_service_id: "svc-1" }, { p_visit_type: "follow_up", p_service_id: "svc-2" }]);
  // Choosing "nothing" clears it.
  await box.getByLabel("Contrôle / suivi").selectOption("");
  await expect(box.getByLabel("Contrôle / suivi")).toHaveValue("");
  expect(state.checkInServices).toEqual({ consultation: "svc-1" });

  // Reception (here the owner, ADR 0006) checks the patient in; the cashier finds the bill ready to collect.
  await page.goto("/patients/p-1");
  await page.getByRole("button", { name: "Enregistrer l'arrivée" }).click();
  await page.getByLabel("Motif de venue").selectOption("consultation");
  await page.getByRole("button", { name: "Enregistrer et donner un ticket" }).click();
  await continueUnpaid(page, "Payer plus tard");
  await expect(page.getByTestId("active-visit")).toContainText("Ticket 1");
  await page.goto("/finance/invoices");
  await page.getByRole("link", { name: "Ouvrir NGO TESTA Hélène" }).click();
  await expect(page.getByTestId("invoice-line")).toHaveCount(1);
  await expect(page.getByTestId("invoice-line")).toContainText("Consultation générale");
  await expect(page.getByTestId("invoice-total")).toHaveText(/5\s000\sFCFA/);
  expect(state.rpcCalls.some((c) => c.name === "start_invoice" || c.name === "add_invoice_item")).toBe(false);
});

test("people who cannot change the price list only read what is billed at check-in", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.checkInServices = { consultation: "svc-1" };
  await signIn(page, state);
  await page.goto("/settings/services");
  const box = page.getByTestId("check-in-billing");
  await expect(box).toContainText("ConsultationConsultation générale · 5 000 FCFA");
  await expect(box).toContainText("UrgenceRien (la caisse l'ajoute)");
  await expect(box.getByRole("combobox")).toHaveCount(0);

  await chooseLanguage(page, "en");
  await expect(box.getByRole("heading", { name: "Billed at check-in" })).toBeVisible();
});
