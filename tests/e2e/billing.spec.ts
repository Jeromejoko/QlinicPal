import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Group B of billing: invoices (04.03/04.04), payments (04.05-04.08), receipts (04.12) and D12. Synthetic patients only.
const CASHIER = ["invoice.read", "invoice.create", "payment.record", "receipt.print"];
const DOCTOR = ["patient.read", "queue.manage", "visit.close_clinical"];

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
const issued = (state: MockState, visitId: string) => state.invoices.push({
  id: `inv-${state.invoices.length + 1}`, visit_id: visitId, invoice_number: `ESP-INV-2026-00000${state.invoices.length + 1}`,
  status: "issued", total_minor: 5000, paid_minor: 0, created_at: new Date(CLINIC_MORNING_MS).toISOString(), issued_at: new Date(CLINIC_MORNING_MS).toISOString(),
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

test("a cashier bills a visit, takes cash and MTN MoMo together, and prints the receipt", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1), visit("v-2", "p-2", 2)];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Visites du jour" })).toBeVisible();
  await expect(page.getByTestId("desk-visit")).toHaveCount(2);
  await expect(page.getByTestId("desk-visit").first()).toContainText("Non facturé");

  await page.getByRole("link", { name: "Ouvrir NGO TESTA Hélène" }).click();
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByText("Pas encore de facture pour cette visite.")).toBeVisible();
  await page.getByRole("button", { name: "Commencer la facture" }).click();
  await expect(page.getByRole("heading", { name: "Facture en préparation" })).toBeVisible();

  // Nothing can be issued while empty; a bad quantity is caught before sending.
  await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeDisabled();
  await page.getByLabel("Service").selectOption({ label: "Pansement simple · 1 500 FCFA" });
  await page.getByLabel("Quantité").fill("0");
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Saisissez une quantité de 1 à 100.");
  await page.getByLabel("Quantité").fill("2");
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByTestId("invoice-line")).toHaveCount(1);
  await expect(page.getByTestId("invoice-total")).toHaveText(/3\s000\sFCFA/);
  await page.getByLabel("Service").selectOption({ label: "Consultation générale · 5 000 FCFA" });
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(page.getByTestId("invoice-line")).toHaveCount(2);
  await page.getByRole("button", { name: "Retirer Pansement simple" }).click();
  await expect(page.getByTestId("invoice-line")).toHaveCount(1);
  await expect(page.getByTestId("invoice-total")).toHaveText(/5\s000\sFCFA/);
  expect(state.rpcCalls.filter((c) => c.name === "add_invoice_item").map((c) => [c.body.p_service_id, c.body.p_quantity, c.body.p_row_version]))
    .toEqual([["svc-2", 2, 1], ["svc-1", 1, 2]]);

  await page.getByRole("button", { name: "Émettre la facture" }).click();
  await expect(page.getByRole("heading", { name: "ESP-INV-2026-000001" })).toBeVisible();
  await expect(page.getByTestId("invoice-due")).toHaveText(/5\s000\sFCFA/);
  await expect(page.getByText("Retirer Consultation générale")).toHaveCount(0);

  // Split: 3 000 cash + 2 000 MTN. The reference is required for mobile money.
  const payment = page.getByRole("form", { name: "Encaisser" });
  await payment.getByLabel("Montant (XAF)").fill("3000");
  await payment.getByRole("button", { name: "Partager : ajouter un autre moyen" }).click();
  const second = payment.getByTestId("payment-part").nth(1);
  await expect(second.getByLabel("Montant (XAF)")).toHaveValue("2000");
  await second.getByLabel("Opérateur").selectOption("mtn");
  await payment.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(payment.getByRole("alert")).toContainText("Saisissez la référence de la transaction");
  expect(state.rpcCalls.some((c) => c.name === "record_payment")).toBe(false);
  await second.getByLabel("Référence de la transaction").fill("MP261206.1234.A56789");
  await payment.getByLabel("Espèces remises (XAF)").fill("5000");
  await expect(payment.getByTestId("change-due")).toHaveText(/Monnaie à rendre : 2\s000\sFCFA/);
  await payment.getByRole("button", { name: "Enregistrer le paiement" }).click();

  await expect(page.getByTestId("receipt-number")).toHaveText("ESP-REC-2026-000001");
  expect(state.rpcCalls.find((c) => c.name === "record_payment")!.body).toMatchObject({
    p_organization_id: ORG_ID, p_invoice_id: "inv-1", p_row_version: 5,
    p_parts: [{ method: "cash", amount_minor: 3000 }, { method: "mobile_money", amount_minor: 2000, provider: "mtn", reference: "MP261206.1234.A56789" }],
  });
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("Clinique Espoir");
  await expect(receipt).toContainText("Rue des Palmiers, Akwa");
  await expect(receipt).toContainText("NGO TESTA Hélène");
  await expect(page.getByTestId("receipt-part")).toHaveCount(2);
  await expect(page.getByTestId("receipt-part").nth(1)).toContainText("Mobile money · MTN Mobile Money");
  await expect(page.getByTestId("receipt-total")).toHaveText(/5\s000\sFCFA/);
  await expect(page.getByTestId("receipt-balance")).toHaveText(/0\sFCFA/);
  await expect(receipt).toContainText("Caissier : Aline Mbarga");

  await page.getByRole("link", { name: "Retour à la facture" }).click();
  await expect(page.getByRole("link", { name: "Voir / imprimer" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Encaisser" })).toHaveCount(0);
  await page.getByRole("main").getByRole("link", { name: "Factures et soldes" }).first().click();
  await expect(page.getByTestId("desk-visit").first()).toContainText("Payé");
  await page.getByLabel("Seulement les visites non payées").check();
  await expect(page.getByTestId("desk-visit")).toHaveCount(1);
});

test("a partial payment leaves a balance; too much or a stale invoice is refused", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.visits = [visit("v-1", "p-1", 1)];
  issued(state, "v-1");
  await signIn(page, state);
  await page.goto("/finance/invoices/visits/v-1");
  const payment = page.getByRole("form", { name: "Encaisser" });
  await payment.getByLabel("Montant (XAF)").fill("6000");
  await payment.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(payment.getByRole("alert")).toHaveText("C'est plus que ce qui reste à payer.");

  // A colleague took a payment on another screen: ours is refused and the page reloads.
  state.invoices[0]!.row_version = 9;
  await payment.getByLabel("Montant (XAF)").fill("2000");
  await payment.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByText("Quelqu'un d'autre a modifié cette facture")).toBeVisible();

  await page.getByRole("form", { name: "Encaisser" }).getByLabel("Montant (XAF)").fill("2000");
  await page.getByRole("form", { name: "Encaisser" }).getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByTestId("receipt-balance")).toHaveText(/3\s000\sFCFA/);
  await page.getByRole("link", { name: "Retour à la facture" }).click();
  await expect(page.getByTestId("invoice-due")).toHaveText(/3\s000\sFCFA/);
  await expect(page.getByText("Payée en partie")).toBeVisible();
});

/** The doctor takes the patient: the card's "…" → Move to… → With doctor (no main button since 03.08c). */
async function callIn(page: Page, name: string) {
  await page.getByTestId("queue-card").filter({ hasText: name }).getByTestId("card-menu").click();
  await page.getByTestId("menu-move-to").click();
  await page.getByTestId("move-to-dialog").getByTestId("move-to-with_doctor").click();
}

/** Vital signs already taken for these visits, so only payment is checked before the doctor. */
function withVitals(state: MockState, ...visitIds: string[]) {
  for (const id of visitIds) {
    const v = state.visits.find((x) => x.id === id)!;
    (state.clinical[v.patient_id] ??= { vitals: [], items: [], no_known_allergies: null }).vitals.push({ id: `vs-${id}`, visit_id: id,
      ticket_number: v.ticket_number, ticket_date: "2026-12-06", facility_name: "Site", recorded_at: new Date(CLINIC_MORNING_MS).toISOString(),
      recorded_by_name: "Aline Mbarga", temperature: 37, pulse: null, respiratory_rate: null, systolic: null, diastolic: null, spo2: null,
      weight: null, height: null, glucose: null, pain: null, note: null, struck_at: null, struck_reason: null, can_strike: true });
  }
}

test("queue arrival controls: payment never holds the doctor; Unpaid stays in red; one patient per doctor", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.roleKey = "doctor";
  state.visits = [visit("v-1", "p-1", 1), visit("v-2", "p-2", 2, { priority: "urgent" })];
  issued(state, "v-1");
  issued(state, "v-2");
  withVitals(state, "v-1", "v-2");
  await signIn(page, state);
  await page.goto("/visits");
  const doctor = page.getByRole("region", { name: /^Arrivés/ });
  const normal = doctor.getByTestId("queue-card").filter({ hasText: "Ngo Testa Hélène" });
  await expect(normal.getByTestId("pay-chip")).toHaveText("Non payé");
  // The doctor calls in at once (Move to… → With doctor): no payment check.
  await callIn(page, "Ngo Testa Hélène");
  const withDoctor = page.getByRole("region", { name: /Avec le médecin/ });
  await expect(withDoctor).toContainText("Ngo Testa Hélène");
  await expect(withDoctor.getByTestId("queue-card").filter({ hasText: "Ngo Testa" }).getByTestId("pay-chip")).toHaveText("Non payé");
  // The doctor has a patient in the room: the next one is refused, stays in line, and a toast says why.
  await callIn(page, "Mballa Paul");
  await expect(page.getByTestId("board-toast")).toHaveText("Mballa Paul non déplacé : Dr Aline Mbarga voit déjà C-001");
  await expect(doctor).toContainText("Mballa Paul");

  // Once paid, the chip says so.
  Object.assign(state.invoices[0]!, { status: "paid", paid_minor: 5000 });
  await page.reload();
  await expect(withDoctor.getByTestId("queue-card").filter({ hasText: "Ngo Testa" }).getByTestId("pay-chip")).toHaveText("Payé");
});

test("an owner chooses when patients pay; with 'after the visit' nothing is held", async ({ page }) => {
  const state = freshState();
  seed(state, ["clinic.settings.manage", "staff.read"]);
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paiement : avant le médecin ou après la visite ?" })).toBeVisible();
  await expect(page.getByLabel("Avant de voir le médecin")).toBeChecked();
  const section = page.locator("form").filter({ has: page.getByLabel("Après la visite") });
  await page.getByLabel("Après la visite").check();
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Modifications enregistrées.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "update_billing_settings")!.body)
    .toMatchObject({ p_organization_id: ORG_ID, p_row_version: 1, p_payment_timing: "after_visit" });
  expect(state.org.payment_timing).toBe("after_visit");
});

test("with 'after the visit' the doctor calls an unpaid patient, the same for everyone", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.roleKey = "doctor";
  state.org.payment_timing = "after_visit";
  state.visits = [visit("v-1", "p-1", 1), visit("v-2", "p-2", 2)];
  issued(state, "v-1");
  issued(state, "v-2");
  withVitals(state, "v-1", "v-2");
  await signIn(page, state);
  await page.goto("/visits");
  const doctor = page.getByRole("region", { name: /^Arrivés/ });
  await expect(doctor.getByTestId("pay-chip")).toHaveText(["Non payé", "Non payé"]);
  await callIn(page, "Ngo Testa Hélène");
  await expect(page.getByRole("region", { name: /Avec le médecin/ })).toContainText("Ngo Testa Hélène");
  await expect(page.getByTestId("gate-dialog")).toHaveCount(0);
});

test("reception only sees whether a visit is paid, never the invoices", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "visit.checkin", "queue.manage", "visit.assign", "invoice.read"]);
  state.visits = [visit("v-1", "p-1", 1)];
  issued(state, "v-1");
  await signIn(page, state);
  await page.goto("/visits");
  await expect(page.getByRole("region", { name: /^Arrivés/ }).getByTestId("pay-chip")).toHaveText("Non payé");
  await page.goto("/finance/invoices/visits/v-1");
  await expect(page.getByRole("heading", { name: "Services et tarifs" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Caisse", exact: true })).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name.includes("invoice"))).toBe(false);
});

test("04.12: after paying, the cashier sends the receipt on WhatsApp, with no service named", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  state.patients[0]!.phone_primary = "+237699000123";
  state.details["p-1"] = { messages: { consent: "yes", channel: "whatsapp", whatsapp_phone: "+237677000456", language: "en" } };
  state.visits = [visit("v-1", "p-1", 1)];
  issued(state, "v-1");
  await signIn(page, state);
  // The wa.me page itself is never opened for real in tests.
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ status: 200, body: "WhatsApp" }));
  await page.goto("/finance/invoices/visits/v-1");
  const payment = page.getByRole("form", { name: "Encaisser" });
  await payment.getByLabel("Montant (XAF)").fill("2000");
  await payment.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByTestId("receipt-number")).toBeVisible();

  await page.getByRole("button", { name: "Envoyer sur WhatsApp" }).click();
  const panel = page.getByTestId("receipt-share");
  // The number the patient agreed to, and the text in the patient's language (English here).
  await expect(panel.getByLabel("Numéro WhatsApp")).toHaveValue("+237 677 00 04 56");
  const text = panel.getByTestId("receipt-share-text");
  await expect(text).toContainText("Hello, this is Clinique Espoir. Receipt ESP-REC-2026-000001 of");
  await expect(text).toContainText(/FCFA\s2,000 received\. Still to pay: FCFA\s3,000\. Thank you\./);
  await expect(text).not.toContainText("Consultation");
  await expect(text).not.toContainText("Hélène");

  // Another number (a relative who paid): checked, then WhatsApp opens on it.
  await panel.getByLabel("Numéro WhatsApp").fill("12");
  await panel.getByRole("link", { name: "Ouvrir WhatsApp" }).click();
  await expect(panel).toContainText("Saisissez un numéro de téléphone valide.");
  expect(state.rpcCalls.some((c) => c.name === "record_receipt_shared")).toBe(false);
  await panel.getByLabel("Numéro WhatsApp").fill("6 99 11 22 33");
  const open = panel.getByRole("link", { name: "Ouvrir WhatsApp" });
  await expect(open).toHaveAttribute("href", /^https:\/\/wa\.me\/237699112233\?text=Hello%2C%20this%20is%20Clinique%20Espoir/);
  const popup = page.waitForEvent("popup");
  await open.click();
  await (await popup).close();
  await expect.poll(() => state.rpcCalls.filter((c) => c.name === "record_receipt_shared").map((c) => c.body)).toEqual([
    expect.objectContaining({ p_channel: "whatsapp", p_number_on_file: false })]);
  await panel.getByRole("button", { name: "Annuler" }).click();
  await expect(panel).toHaveCount(0);
});

test("04.12: no WhatsApp button for someone who cannot print receipts", async ({ page }) => {
  const state = freshState();
  seed(state, ["invoice.read", "patient.read"]);
  state.visits = [visit("v-1", "p-1", 1)];
  issued(state, "v-1");
  state.receipts.push({ id: "rc-1", invoice_id: "inv-1", receipt_number: "ESP-REC-2026-000001", total_minor: 5000,
    received_at: new Date(CLINIC_MORNING_MS).toISOString(), parts: [{ method: "cash", provider: null, reference: null, amount_minor: 5000 }],
    invoice_after: { ...state.invoices[0]!, status: "paid", paid_minor: 5000, due_minor: 0 } } as unknown as MockState["receipts"][number]);
  await signIn(page, state);
  await page.goto("/finance/invoices/receipts/rc-1");
  await expect(page.getByTestId("receipt-number")).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimer" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Envoyer sur WhatsApp" })).toHaveCount(0);
});
