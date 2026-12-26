import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group C of billing: outstanding balances (04.09) and patient billing history (04.13). Synthetic patients only.
const CASHIER = ["invoice.read", "invoice.create", "payment.record", "receipt.print"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = ["Ngo Testa", "Mballa"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: i === 1 ? "Paul" : "Hélène",
    sex: i === 1 ? "male" : "female", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null,
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
  state.services = [["Consultation générale", 5000], ["Pansement simple", 1500]].map(([name, amount], i) => ({
    id: `svc-${i + 1}`, name: String(name), code: null, category: i ? "nursing" : "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: Number(amount), valid_from: "2026-11-02T08:00:00Z", set_by: "Owner Synthia" }],
  }));
  state.facility.address = "Rue des Palmiers, Akwa";
  state.facility.phone = "+237 600 00 00 00";
}

const visit = (id: string, patient: string, ticket: number, extra: Partial<MockState["visits"][number]> = {}) => ({
  id, patient_id: patient, ticket_number: ticket, visit_type: "consultation", priority: "normal", status: "checked_in", waiting_for: "doctor",
  checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: null, row_version: 1, with_name: null, department_id: null,
  assigned_membership_id: null, ...extra,
});

/** An issued invoice of one consultation, nothing paid yet. */
const issued = (state: MockState, visitId: string, issuedAt = new Date(CLINIC_MORNING_MS).toISOString(), paid = 0) => state.invoices.push({
  id: `inv-${state.invoices.length + 1}`, visit_id: visitId, invoice_number: `ESP-INV-2026-00000${state.invoices.length + 1}`,
  status: paid === 0 ? "issued" : paid === 5000 ? "paid" : "partially_paid", total_minor: 5000, paid_minor: paid,
  created_at: issuedAt, issued_at: issuedAt,
  row_version: 2, items: [{ id: "it-1", service_id: "svc-1", description: "Consultation générale", unit_price_minor: 5000, quantity: 1,
    line_total_minor: 5000 }],
});

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const daysAgo = (n: number) => new Date(CLINIC_MORNING_MS - n * 86_400_000).toISOString();

test("the Unpaid tab lists every invoice still owed, oldest first", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1, { ticket_date: "2026-11-20", status: "clinically_closed" }),
    visit("v-2", "p-2", 2, { ticket_date: "2026-12-01", status: "clinically_closed" }), visit("v-3", "p-2", 3)];
  issued(state, "v-2", daysAgo(5), 2000);
  issued(state, "v-1", daysAgo(16));
  issued(state, "v-3", daysAgo(0), 5000);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("button", { name: "Impayés" }).click();
  await expect(page.getByRole("heading", { name: "Factures encore dues" })).toBeVisible();
  const rows = page.getByTestId("unpaid-invoice");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("NGO TESTA Hélène");
  await expect(rows.nth(0)).toContainText("émise il y a 16 jours");
  await expect(rows.nth(1)).toContainText("Payée en partie");
  await expect(rows.nth(1)).toContainText(/3\s000\sFCFA/);
  await expect(page.getByTestId("unpaid-summary")).toHaveText(/2 factures · reste dû : 8\s000\sFCFA/);
  // The view is kept in the address, so going back returns to it.
  await expect(page).toHaveURL(/view=unpaid/);
  await page.getByRole("link", { name: "Encaisser ESP-INV-2026-000002" }).click();
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Encaisser" })).toBeVisible();
});

test("the billing desk shows an earlier day", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1, { ticket_date: "2026-11-20", status: "clinically_closed" })];
  await signIn(page, state);
  await page.goto("/finance/invoices");
  await expect(page.getByText("Aucun patient enregistré aujourd'hui sur ce site pour l'instant.")).toBeVisible();
  await page.getByLabel("Jour").fill("2026-11-20");
  await expect(page.getByTestId("desk-visit")).toHaveCount(1);
  await expect(page.getByTestId("desk-summary")).toContainText("1 visites ce jour-là");
  expect(state.rpcCalls.filter((c) => c.name === "list_billing_visits").at(-1)!.body).toMatchObject({ p_date: "2026-11-20" });
  await page.getByLabel("Jour").fill("2026-11-21");
  await expect(page.getByText("Aucun patient n'a été enregistré sur ce site ce jour-là.")).toBeVisible();
});

test("a visit says what the patient owes elsewhere; the billing history shows everything", async ({ page }) => {
  const state = freshState();
  seed(state, [...CASHIER, "patient.read"]);
  state.visits = [visit("v-1", "p-1", 1, { ticket_date: "2026-11-20", status: "clinically_closed" }), visit("v-2", "p-1", 2)];
  issued(state, "v-1", daysAgo(16), 3000);
  state.receipts.push({ id: "r-1", receipt_number: "ESP-REC-2026-000001", invoice_id: "inv-1", total_minor: 3000, received_at: daysAgo(16),
    parts: [{ method: "cash", provider: null, reference: null, amount_minor: 1000 },
      { method: "mobile_money", provider: "orange", reference: "OM-1", amount_minor: 2000 }], invoice_after: {} });
  issued(state, "v-2");
  await signIn(page, state);
  await page.goto("/finance/invoices/visits/v-2");
  await expect(page.getByTestId("other-due")).toHaveText(/Ce patient doit aussi 2\s000\sFCFA sur d'autres visites\./);
  await page.getByRole("link", { name: "Historique de facturation" }).first().click();

  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByTestId("history-due")).toHaveText(/7\s000\sFCFA/);
  await expect(page.getByTestId("history-invoice")).toHaveCount(2);
  await expect(page.getByTestId("history-invoice").nth(0)).toContainText("ESP-INV-2026-000002");
  await expect(page.getByTestId("history-invoice").nth(1)).toContainText("Payée en partie");
  await expect(page.getByTestId("history-receipt")).toHaveCount(1);
  await expect(page.getByTestId("history-receipt")).toContainText("Espèces, Mobile money");
  expect(state.access[0]!.action).toBe("patient.billing_open");
  await page.getByRole("link", { name: "Ouvrir ESP-INV-2026-000001" }).click();
  await expect(page.getByTestId("invoice-due")).toHaveText(/2\s000\sFCFA/);
});

test("the patient record links to the billing history only for billing staff", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "patient.update", "visit.checkin"]);
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("profile-number")).toBeVisible();
  await expect(page.getByRole("link", { name: "Historique de facturation" })).toHaveCount(0);
  await page.goto("/finance/invoices/patients/p-1");
  await expect(page).toHaveURL(/\/today$/);
  expect(state.rpcCalls.some((c) => c.name === "get_patient_billing")).toBe(false);
});

test("UAT-12 / UAT-14: an open visit bill is owed in Unpaid, and Today's To pay splits today from older bills", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1, { ticket_date: "2026-11-20", status: "clinically_closed" }), visit("v-3", "p-2", 3)];
  issued(state, "v-1", daysAgo(16));
  // Paul Mballa's lab test went onto an open (draft) bill of today's visit: owed, though not issued yet.
  state.invoices.push({ id: "inv-open", visit_id: "v-3", invoice_number: null, status: "draft", total_minor: 1500, paid_minor: 0,
    created_at: new Date(CLINIC_MORNING_MS).toISOString(), issued_at: null, row_version: 1,
    items: [{ id: "it-g", service_id: "svc-2", description: "Goutte épaisse", unit_price_minor: 1500, quantity: 1, line_total_minor: 1500 }] });
  await signIn(page, state);

  const tile = page.getByTestId("tile-toPay");
  await expect(tile).toContainText("2");
  await expect(tile).toContainText(/6\s500\sFCFA · 1 aujourd'hui, 1 plus anciennes \(5\s000\sFCFA\)/);
  await tile.click();
  await expect(page).toHaveURL(/\/finance\/invoices\?view=unpaid$/);
  const rows = page.getByTestId("unpaid-invoice");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("MBALLA Paul");
  await expect(rows.nth(1).getByTestId("unpaid-bill-open")).toHaveText("Facture ouverte");
  await expect(rows.nth(1)).toContainText("ouverte aujourd'hui");
  await expect(rows.nth(1)).toContainText(/1\s500\sFCFA/);

  // Paid elsewhere: the list follows within seconds, without reloading the page (UAT-13).
  Object.assign(state.invoices.find((i) => i.id === "inv-open")!, { status: "paid", paid_minor: 1500, invoice_number: "ESP-INV-2026-000009" });
  await expect(rows).toHaveCount(1, { timeout: 8000 });
});
