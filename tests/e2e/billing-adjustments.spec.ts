import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, USER, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Group D of billing: discounts and approval (04.10), cancelling, refunds and reversals (04.11). Synthetic patients only.
const CASHIER = ["invoice.read", "invoice.create", "payment.record", "receipt.print", "discount.apply", "billing.adjustment.request"];
const OWNER = ["invoice.read", "discount.apply", "discount.approve", "invoice.void", "refund.issue", "clinic.settings.manage", "patient.read"];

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

const draft = (state: MockState, visitId: string) => state.invoices.push({
  id: `inv-${state.invoices.length + 1}`, visit_id: visitId, invoice_number: null, status: "draft", total_minor: 5000, paid_minor: 0,
  created_at: new Date(CLINIC_MORNING_MS).toISOString(), issued_at: null, row_version: 3,
  items: [{ id: "it-1", service_id: "svc-1", description: "Consultation générale", unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 }],
});
const request = (state: MockState, kind: string, extra: Partial<MockState["adjustments"][number]> = {}) => state.adjustments.push({
  id: `adj-${state.adjustments.length + 1}`, invoice_id: "inv-1", kind, status: "pending", amount_minor: null,
  reason: "Facture faite en double", method: null, provider: null, reference: null, receipt_id: null,
  requested_by: "22222222-2222-4222-8222-222222222222", requested_by_name: "Carl Cashier", requested_at: new Date(CLINIC_MORNING_MS).toISOString(),
  decided_by_name: null, decided_at: null, decision_note: null, ...extra,
});

test("a cashier gives a small discount at once; a bigger one waits for approval and locks the draft", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1)];
  draft(state, "v-1");
  await signIn(page, state);
  await page.goto("/finance/invoices/visits/v-1");
  await page.getByRole("button", { name: "Ajouter une remise" }).click();
  const form = page.getByRole("form", { name: "Remise" });
  await expect(form).toContainText("jusqu'à 10 % vous-même");
  await form.getByLabel("Remise (XAF)").fill("500");
  await expect(form).toContainText(/nouveau total 4\s500\sFCFA/);
  await form.getByRole("button", { name: "Appliquer la remise" }).click();
  await expect(form.getByRole("alert")).toHaveText("Indiquez un motif (3 à 300 caractères).");
  await form.getByLabel("Motif").fill("Patient en difficulté");
  await form.getByRole("button", { name: "Appliquer la remise" }).click();
  await expect(page.getByTestId("invoice-discount")).toHaveText(/500\sFCFA/);
  await expect(page.getByTestId("invoice-total")).toHaveText(/4\s500\sFCFA/);
  expect(state.rpcCalls.find((c) => c.name === "apply_discount")!.body).toMatchObject({ p_amount_minor: 500, p_reason: "Patient en difficulté" });

  // 20%: above the limit, so it is asked for approval.
  await page.getByRole("button", { name: "Modifier la remise" }).click();
  await form.getByLabel("Type").selectOption("percent");
  await form.getByLabel("Remise (%)").fill("20");
  await expect(form.getByText("au-dessus de la limite de votre clinique")).toBeVisible();
  await form.getByLabel("Motif").fill("Indigent, accord du médecin chef");
  await form.getByRole("button", { name: "Demander l'approbation" }).click();
  await expect(page.getByTestId("adjustment-pending")).toContainText("Remise de 1");
  await expect(page.getByTestId("adjustment-pending")).toContainText("demandé par Aline Mbarga, en attente d'approbation");
  expect(state.rpcCalls.find((c) => c.name === "request_adjustment")!.body).toMatchObject({ p_kind: "discount", p_amount_minor: 1000 });
  // The draft is locked until the decision.
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ajouter", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retirer", exact: true }).click();
  await expect(page.getByTestId("adjustment-pending")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeVisible();
});

test("the owner approves on the 'To approve' list; their own requests wait for someone else", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  state.visits = [visit("v-1", "p-1", 1), visit("v-2", "p-2", 2)];
  issued(state, "v-1");
  issued(state, "v-2");
  request(state, "void");
  request(state, "void", { invoice_id: "inv-2", requested_by: USER.id, requested_by_name: "Aline Mbarga", reason: "Erreur de patient" });
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("button", { name: "À approuver" }).click();
  const rows = page.getByTestId("approval");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Annuler la facture");
  await expect(rows.nth(0)).toContainText("Demandé par Carl Cashier");
  await expect(rows.nth(0)).toContainText("Motif : Facture faite en double");
  await expect(rows.nth(1).getByRole("button", { name: "Approuver" })).toHaveCount(0);
  await expect(rows.nth(1)).toContainText("Une autre personne doit approuver");
  await rows.nth(0).getByLabel("Note (facultatif)").fill("OK, doublon confirmé");
  await rows.nth(0).getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByText("Approuvé. Le changement est fait.")).toBeVisible();
  await expect(page.getByTestId("approval")).toHaveCount(1);
  expect(state.rpcCalls.find((c) => c.name === "decide_adjustment")!.body).toMatchObject({ p_approve: true, p_note: "OK, doublon confirmé" });
  expect(state.invoices[0]!.status).toBe("void");

  await page.goto("/finance/invoices/visits/v-1");
  await expect(page.getByText("Cette facture a été annulée. Motif : Facture faite en double")).toBeVisible();
  await expect(page.getByTestId("invoice-due")).toHaveText(/0\sFCFA/);
  await expect(page.getByTestId("adjustment-decided")).toContainText("Approuvée");
  await expect(page.getByRole("form", { name: "Encaisser" })).toHaveCount(0);
});

test("a cashier asks for a refund and a reversal; a reversed receipt is stamped", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1)];
  issued(state, "v-1");
  Object.assign(state.invoices[0]!, { status: "paid", paid_minor: 5000 });
  state.receipts.push({ id: "r-1", receipt_number: "ESP-REC-2026-000001", invoice_id: "inv-1", total_minor: 5000,
    received_at: new Date(CLINIC_MORNING_MS).toISOString(), parts: [{ method: "mobile_money", provider: "mtn", reference: "MP-1", amount_minor: 5000 }],
    invoice_after: { id: "inv-1", visit_id: "v-1", invoice_number: "ESP-INV-2026-000001", status: "paid", total_minor: 5000, paid_minor: 5000,
      due_minor: 0, items: state.invoices[0]!.items } });
  await signIn(page, state);
  await page.goto("/finance/invoices/visits/v-1");
  // Paid: it cannot be cancelled, only refunded or reversed.
  await expect(page.getByRole("button", { name: "Annuler la facture" })).toHaveCount(0);
  await page.getByRole("button", { name: "Rembourser" }).click();
  const refund = page.getByRole("form", { name: "Rembourser de l'argent" });
  await expect(refund).toContainText(/Jusqu'à 5\s000\sFCFA peut être remboursé/);
  await refund.getByLabel("Montant (XAF)").fill("6000");
  await refund.getByRole("button", { name: "Demander l'approbation" }).click();
  await expect(refund.getByRole("alert")).toHaveText("C'est plus que ce qui a été payé et pas encore remboursé.");
  await refund.getByLabel("Montant (XAF)").fill("2000");
  await refund.getByLabel("Remboursé par").selectOption("cash");
  await refund.getByLabel("Motif").fill("Examen non réalisé");
  await refund.getByRole("button", { name: "Demander l'approbation" }).click();
  await expect(page.getByTestId("adjustment-pending")).toContainText(/Remboursement de 2\s000\sFCFA \(Espèces\)/);
  expect(state.rpcCalls.find((c) => c.name === "request_adjustment")!.body)
    .toMatchObject({ p_kind: "refund", p_amount_minor: 2000, p_method: "cash", p_reason: "Examen non réalisé" });
  // One request at a time: the other buttons wait.
  await expect(page.getByRole("button", { name: "Annuler le reçu ESP-REC-2026-000001" })).toHaveCount(0);
  await page.getByRole("button", { name: "Retirer", exact: true }).click();

  await page.getByRole("button", { name: "Annuler le reçu ESP-REC-2026-000001" }).click();
  const reversal = page.getByRole("form", { name: "Annuler un paiement saisi par erreur" });
  await reversal.getByLabel("Motif").fill("Paiement MoMo jamais reçu");
  await reversal.getByRole("button", { name: "Demander l'approbation" }).click();
  await expect(page.getByTestId("adjustment-pending")).toContainText("Annuler le reçu ESP-REC-2026-000001");
  expect(state.rpcCalls.filter((c) => c.name === "request_adjustment").at(-1)!.body).toMatchObject({ p_kind: "reversal", p_receipt_id: "r-1" });

  // Once someone else approved, the receipt is stamped and the amount is owed again.
  Object.assign(state.adjustments.at(-1)!, { status: "approved", decided_by_name: "Owner Synthia", decided_at: new Date(CLINIC_MORNING_MS).toISOString() });
  Object.assign(state.invoices[0]!, { status: "issued", paid_minor: 0 });
  state.receipts[0]!.reversed_at = new Date(CLINIC_MORNING_MS).toISOString();
  await page.reload();
  await expect(page.getByTestId("invoice-due")).toHaveText(/5\s000\sFCFA/);
  await expect(page.getByText("Annulé", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Voir / imprimer" }).click();
  await expect(page.getByTestId("receipt-reversed")).toContainText("ce paiement a été annulé");
});

test("an owner sets the discount limit", async ({ page }) => {
  const state = freshState();
  seed(state, [...OWNER, "staff.read"]);
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Remises : limite d'approbation" })).toBeVisible();
  const section = page.locator("form").filter({ has: page.getByLabel("Pourcentage de la facture") });
  await section.getByLabel("Pourcentage de la facture").fill("150");
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(section.getByRole("alert")).toHaveText("Saisissez un pourcentage entier de 0 à 100.");
  await section.getByLabel("Pourcentage de la facture").fill("15");
  await section.getByLabel("Et au plus (XAF, facultatif)").fill("10000");
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Modifications enregistrées.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "update_discount_settings")!.body).toMatchObject({ p_percent: 15, p_fixed_minor: 10000 });
});

test("a clinic admin does not see the discount limit", async ({ page }) => {
  const state = freshState();
  seed(state, ["clinic.settings.manage", "staff.read", "service.catalog.manage", "price.manage"]);
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paiement : avant le médecin ou après la visite ?" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Remises : limite d'approbation" })).toHaveCount(0);
});

test("a nurse given the discount approver role approves discounts, not cancellations", async ({ page }) => {
  const state = freshState();
  seed(state, ["invoice.read", "discount.approve", "patient.read", "triage.record"]);
  state.visits = [visit("v-1", "p-1", 1), visit("v-2", "p-2", 2)];
  draft(state, "v-1");
  issued(state, "v-2");
  request(state, "discount", { amount_minor: 1500, reason: "Indigent, accord du médecin chef" });
  request(state, "void", { invoice_id: "inv-2" });
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("button", { name: "À approuver" }).click();
  const rows = page.getByTestId("approval");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(/Remise de 1\s500\sFCFA/);
  await expect(rows.nth(1).getByRole("button", { name: "Approuver" })).toHaveCount(0);
  await rows.nth(0).getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByText("Approuvé. Le changement est fait.")).toBeVisible();
  expect(state.invoices[0]!.discount_minor).toBe(1500);
  // No discount limit setting for them, and no buttons to take payments.
  // Settings shows only the service price list, read-only, to billing staff.
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/services$/);
  await page.goto("/finance/invoices/visits/v-1");
  await expect(page.getByRole("button", { name: "Ajouter une remise" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toHaveCount(0);
});

test("a staff member given the refund approver role approves the owner's cancellation", async ({ page }) => {
  const state = freshState();
  seed(state, ["invoice.read", "invoice.void", "refund.issue", "patient.read"]);
  state.visits = [visit("v-1", "p-1", 1), visit("v-2", "p-2", 2)];
  draft(state, "v-1");
  issued(state, "v-2");
  request(state, "discount", { amount_minor: 1500 });
  request(state, "void", { invoice_id: "inv-2", requested_by_name: "Owner Synthia" });
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("button", { name: "À approuver" }).click();
  const rows = page.getByTestId("approval");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole("button", { name: "Approuver" })).toHaveCount(0);
  await expect(rows.nth(1)).toContainText("Demandé par Owner Synthia");
  await rows.nth(1).getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByText("Approuvé. Le changement est fait.")).toBeVisible();
  expect(state.invoices[1]!.status).toBe("void");
});

test("a test cancelled after the bill was paid shows on the bill and its refund is asked for the fixed amount (TD-103)", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1, { visit_type: "lab_only" })];
  // 7000 billed, 5000 paid; the smear cancelled (its 2000 was still owed: taken off), then the blood count (already paid: given back).
  state.invoices.push({
    id: "inv-1", visit_id: "v-1", invoice_number: "ESP-INV-2026-000001", status: "paid", total_minor: 5000, paid_minor: 5000,
    credited_minor: 2000, created_at: new Date(CLINIC_MORNING_MS).toISOString(), issued_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3,
    items: [
      { id: "it-1", service_id: "svc-9", description: "Goutte épaisse", unit_price_minor: 2000, quantity: 1, line_total_minor: 2000 },
      { id: "it-2", service_id: "svc-8", description: "Numération formule sanguine", unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 },
    ],
    credits: [
      { id: "cr-1", invoice_item_id: "it-1", description: "Goutte épaisse", value_minor: 2000, credited_minor: 2000, refund_due_minor: 0,
        created_at: new Date(CLINIC_MORNING_MS).toISOString() },
      { id: "cr-2", invoice_item_id: "it-2", description: "Numération formule sanguine", value_minor: 5000, credited_minor: 0,
        refund_due_minor: 5000, created_at: new Date(CLINIC_MORNING_MS).toISOString() },
    ],
  });
  await signIn(page, state);
  await page.goto("/finance/invoices/visits/v-1");
  const list = page.getByTestId("cancelled-tests");
  await expect(list.getByRole("heading", { name: "Examens annulés" })).toBeVisible();
  await expect(list.getByTestId("cancelled-test").nth(0)).toContainText(/Déduit.*Goutte épaisse.*2\s000\sFCFA déduit de la facture/);
  await expect(list.getByTestId("cancelled-test").nth(1)).toContainText(/À rembourser.*Numération formule sanguine.*5\s000\sFCFA à rendre/);
  await expect(page.getByTestId("invoice-credited")).toContainText(/2\s000\sFCFA/);
  await expect(page.getByText("Avoir pour examens annulés")).toBeVisible();

  await list.getByRole("button", { name: "Demander le remboursement" }).click();
  const form = page.getByRole("form", { name: "Demander le remboursement" });
  await expect(form).toContainText(/Rendre 5\s000\sFCFA payé pour Numération formule sanguine/);
  await form.getByLabel("Remboursé par").selectOption("mobile_money");
  await form.getByRole("button", { name: "Demander l'approbation" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await form.getByLabel("Opérateur").selectOption("orange");
  await form.getByRole("button", { name: "Demander l'approbation" }).click();
  await expect(list.getByTestId("cancelled-test").nth(1)).toContainText("Remboursement demandé");
  await expect(page.getByTestId("adjustment-pending")).toContainText(/Remboursement de 5\s000\sFCFA/);
  expect(state.rpcCalls.find((c) => c.name === "request_credit_refund")!.body)
    .toMatchObject({ p_credit_id: "cr-2", p_method: "mobile_money", p_provider: "orange" });
  await expect(list.getByRole("button", { name: "Demander le remboursement" })).toHaveCount(0);
});
