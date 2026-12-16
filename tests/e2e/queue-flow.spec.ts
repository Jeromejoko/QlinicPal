import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue flow (docs/feature-specs/queue-flow.md): the main button, the check before the doctor with its quick fixes, the
// one payment tag on the queue, Today and Finance. Synthetic patients only.
const RECEPTION = ["patient.read", "visit.checkin", "queue.manage", "visit.assign", "invoice.read", "payment.record"];
const NURSE = ["patient.read", "queue.manage", "triage.record"];
const ADMIN = ["patient.read", "visit.checkin", "queue.manage", "visit.assign", "invoice.read", "invoice.bill_later",
  "service.catalog.manage", "clinic.settings.manage"];

const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const FCFA = (n: string) => new RegExp(n.replaceAll(" ", "\\s") + "\\sFCFA");

/** ACHU Kevin arrived (bill opened with the 5 000 fee, nothing paid, no vital signs); MBALLA arrived, paid, vitals taken. */
function seed(state: MockState, permissions: string[], over: { achuVitals?: boolean } = {}) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.payment_timing = "before_doctor";
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.patients = [["ACHU", "Kevin"], ["MBALLA", "Fictive"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  state.visits = [1, 2].map((n) => ({
    id: `v-${n}`, patient_id: `p-${n}`, ticket_number: n, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "triage", checked_in_at: ago(10 + n), called_at: null, row_version: 1, with_name: null, department_id: null,
    assigned_membership_id: null, ticket_date: siteDay(Date.now()) }));
  const line = (v: string) => [{ id: `it-${v}`, service_id: "svc-1", description: "Consultation générale", unit_price_minor: 5000,
    quantity: 1, line_total_minor: 5000 }];
  state.invoices = [
    { id: "inv-1", visit_id: "v-1", invoice_number: null, status: "draft", total_minor: 5000, paid_minor: 0, created_at: ago(11),
      issued_at: null, row_version: 1, items: line("v-1") },
    { id: "inv-2", visit_id: "v-2", invoice_number: "ESP-INV-2026-000001", status: "paid", total_minor: 5000, paid_minor: 5000,
      created_at: ago(12), issued_at: ago(12), row_version: 2, items: line("v-2") },
  ];
  const vitals = (visitId: string) => ({ id: `vs-${visitId}`, visit_id: visitId, ticket_number: 1, ticket_date: siteDay(Date.now()),
    facility_name: "Site", recorded_at: ago(5), recorded_by_name: "Aline Mbarga", temperature: 37, pulse: null, respiratory_rate: null,
    systolic: null, diastolic: null, spo2: null, weight: null, height: null, glucose: null, pain: null, note: null, struck_at: null,
    struck_reason: null, can_strike: true });
  state.clinical = { "p-2": { vitals: [vitals("v-2")], items: [], no_known_allergies: null } } as MockState["clinical"];
  if (over.achuVitals) state.clinical["p-1"] = { vitals: [vitals("v-1")], items: [], no_known_allergies: null } as MockState["clinical"][string];
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const card = (page: Page, name: string) => page.getByTestId("queue-card").filter({ hasText: name });
const column = (page: Page, c: string) => page.getByTestId(`queue-col-${c}`);

test("vital signs from the menu, then Next: Doctor asks for the payment, paid in cash in the popup, and the patient moves on", async ({ page }) => {
  const state = freshState();
  seed(state, [...RECEPTION, "triage.record"]);
  await signIn(page, state);
  await page.goto("/visits");
  await expect(card(page, "ACHU").getByTestId("pay-tag")).toHaveText(FCFA("À payer · 5 000"));

  // Vital signs from "⋯": saving them does not move the patient.
  await card(page, "ACHU").getByRole("button", { name: "Autres actions pour ACHU Kevin" }).click();
  await page.getByRole("menuitem", { name: "Signes vitaux" }).click();
  const vitals = page.getByTestId("vitals-dialog");
  await vitals.getByLabel("Température (°C)").fill("37,2");
  await vitals.getByRole("button", { name: "Enregistrer les mesures" }).click();
  await expect(vitals).toHaveCount(0);
  await expect(column(page, "waiting_nurse")).toContainText("ACHU");

  // Next: Doctor → only the payment is missing.
  await card(page, "ACHU").getByTestId("flow-next").click();
  const gate = page.getByTestId("gate-dialog");
  await expect(gate.getByRole("heading")).toHaveText("Avant que ACHU Kevin voie le médecin :");
  await expect(gate.getByTestId("gate-missing")).toHaveText(FCFA("Pas encore payé — 5 000"));
  // No "Bill to invoice" without the right; "Send anyway" is not offered when only the payment is missing.
  await expect(gate.getByRole("button", { name: "Mettre sur facture" })).toHaveCount(0);
  await expect(gate.getByTestId("gate-send-anyway")).toHaveCount(0);

  // Take payment: the register is closed, open it here, then pay in cash.
  await gate.getByRole("button", { name: "Encaisser" }).click();
  await expect(gate.getByTestId("register-closed")).toBeVisible();
  await gate.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await gate.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await expect(gate.getByTestId("pay-amount")).toHaveText(FCFA("5 000"));
  await gate.getByRole("button", { name: FCFA("Enregistrer 5 000") }).click();

  await expect(gate).toHaveCount(0);
  await expect(column(page, "waiting_doctor")).toContainText("ACHU");
  await expect(card(page, "ACHU").getByTestId("pay-tag")).toHaveText("Payé");
  expect(state.rpcCalls.find((c) => c.name === "take_visit_payment")!.body).toMatchObject({ p_visit_id: "v-1", p_method: "cash" });
  expect(state.rpcCalls.filter((c) => c.name === "advance_visit").at(-1)!.body).toMatchObject({ p_visit_id: "v-1", p_skip_vitals: false });
  expect(state.receipts).toHaveLength(1);
});

test("with nothing missing there is no popup", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/visits");
  await card(page, "MBALLA").getByTestId("flow-next").click();
  await expect(column(page, "waiting_doctor")).toContainText("MBALLA");
  await expect(page.getByTestId("gate-dialog")).toHaveCount(0);
});

test("a nurse cannot take the payment: Take payment only, greyed out, and Send anyway stays off", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/visits");
  await card(page, "ACHU").getByTestId("flow-next").click();
  const gate = page.getByTestId("gate-dialog");
  await expect(gate.getByTestId("gate-missing").getByRole("listitem")).toHaveText([FCFA("Pas encore payé — 5 000"),
    "Aucun signe vital enregistré"]);
  await expect(gate.getByRole("button", { name: "Encaisser" })).toBeDisabled();
  await expect(gate).toContainText("Demandez au caissier d'encaisser le paiement.");
  await expect(gate.getByRole("button", { name: "Mettre sur facture" })).toHaveCount(0);
  await expect(gate.getByTestId("gate-send-anyway")).toBeDisabled();
  await gate.getByRole("button", { name: "Annuler" }).click();
  await expect(gate).toHaveCount(0);
  await expect(column(page, "waiting_nurse")).toContainText("ACHU");
  expect(state.rpcCalls.filter((c) => c.name === "advance_visit")).toHaveLength(0);
});

test("once paid, Send anyway skips the vital signs", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  state.org.payment_timing = "after_visit";
  await signIn(page, state);
  await page.goto("/visits");
  await card(page, "ACHU").getByTestId("flow-next").click();
  const gate = page.getByTestId("gate-dialog");
  // "Pay after the visit": payment is not asked for here.
  await expect(gate.getByTestId("gate-missing")).toHaveText("Aucun signe vital enregistré");
  await gate.getByTestId("gate-send-anyway").click();
  await expect(column(page, "waiting_doctor")).toContainText("ACHU");
  expect(state.rpcCalls.filter((c) => c.name === "advance_visit").at(-1)!.body).toMatchObject({ p_skip_vitals: true });
});

test("an admin bills to invoice: 'Invoiced', the patient moves on, the balance is in Finance → Unpaid with who pays", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN, { achuVitals: true });
  await signIn(page, state);
  await page.goto("/visits");
  await card(page, "ACHU").getByTestId("flow-next").click();
  const gate = page.getByTestId("gate-dialog");
  await gate.getByRole("button", { name: "Mettre sur facture" }).click();
  await gate.getByLabel("Qui paie").selectOption("employer");
  await gate.getByLabel("Nom de l'employeur").fill("Brasseries Fictives SA");
  await gate.getByRole("button", { name: "Mettre sur facture" }).click();
  await expect(gate).toHaveCount(0);
  await expect(column(page, "waiting_doctor")).toContainText("ACHU");
  await expect(card(page, "ACHU").getByTestId("pay-tag")).toHaveText("Facturé");
  expect(state.rpcCalls.find((c) => c.name === "bill_visit_later")!.body)
    .toMatchObject({ p_visit_id: "v-1", p_payer_kind: "employer", p_payer_name: "Brasseries Fictives SA", p_due_on: null });

  await page.goto("/finance/invoices?view=unpaid");
  const row = page.getByTestId("unpaid-invoice").filter({ hasText: "ACHU" });
  await expect(row).toContainText(FCFA("5 000"));
  await expect(row.getByTestId("unpaid-payer")).toContainText("Facturé à : Brasseries Fictives SA");
});

test("the same tag and amount on the queue, Today and its 'To pay' tile", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  const row = page.getByTestId("today-row").filter({ hasText: "ACHU" });
  await expect(row.getByTestId("pay-tag")).toHaveText(FCFA("À payer · 5 000"));
  await expect(page.getByTestId("today-row").filter({ hasText: "MBALLA" }).getByTestId("pay-tag")).toHaveText("Payé");
  await expect(page.getByTestId("tile-toPay")).toContainText("1");
  await expect(page.getByTestId("tile-toPay")).toContainText(FCFA("5 000"));
  await page.goto("/visits");
  await expect(card(page, "ACHU").getByTestId("pay-tag")).toHaveText(FCFA("À payer · 5 000"));
});

test("Today's next step is the same button and the same popup", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION, { achuVitals: true });
  await signIn(page, state);
  const row = page.getByTestId("today-row").filter({ hasText: "ACHU" });
  await row.getByTestId("flow-next").click();
  const gate = page.getByTestId("gate-dialog");
  await expect(gate.getByTestId("gate-missing")).toHaveText(FCFA("Pas encore payé — 5 000"));
  await gate.getByRole("button", { name: "Encaisser" }).click();
  await gate.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await gate.getByLabel("Mobile money").check();
  await gate.getByLabel("Opérateur").selectOption("mtn");
  await gate.getByLabel("Référence de la transaction").fill("MP-FICTIF-001");
  await gate.getByRole("button", { name: FCFA("Enregistrer 5 000") }).click();
  await expect(gate).toHaveCount(0);
  await expect(row.getByTestId("today-status")).toHaveText("Attente médecin");
  expect(state.rpcCalls.find((c) => c.name === "take_visit_payment")!.body)
    .toMatchObject({ p_method: "mobile_money", p_provider: "mtn", p_reference: "MP-FICTIF-001" });
});

test.describe("on a phone, in French", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test("the popup fits the screen", async ({ page }) => {
    const state = freshState();
    seed(state, NURSE);
    await signIn(page, state);
    await page.goto("/visits");
    await card(page, "ACHU").getByTestId("flow-next").click();
    const gate = page.getByTestId("gate-dialog");
    await expect(gate).toBeVisible();
    const box = (await gate.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});
