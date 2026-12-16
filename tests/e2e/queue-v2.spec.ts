import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue v2 (docs/feature-specs/queue-v2.md): simpler cards, wait colours, "after the doctor", earlier days apart, the same
// status as Today, tabs on a phone. Synthetic patients only.
const FRONT = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage",
  "invoice.read", "payment.record"];

// Douala is UTC+1 all year: the site's day of a moment.
const siteDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.payment_timing = "before_doctor";
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  const names = ["TAMBA FICTIF", "NKEMELU FICTIVE", "FOMUM FICTIF", "BELLO FICTIVE", "ESSOMBA FICTIF", "EKANI FICTIVE", "ATANGANA FICTIF"];
  state.patients = names.map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: "Test", sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  const today = siteDay(Date.now());
  const visit = (n: number, minutesAgo: number, over: Partial<MockState["visits"][number]>) => ({
    id: `v-${n}`, patient_id: `p-${n}`, ticket_number: n, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "triage", checked_in_at: ago(minutesAgo), called_at: null, row_version: 1, with_name: null, department_id: null,
    assigned_membership_id: "m-doctor", ticket_date: today, ...over });
  state.visits = [
    visit(1, 45, { waiting_for: "doctor" }),                                          // TAMBA: unpaid, waiting for the doctor, 45 min
    visit(2, 20, {}),                                                                 // NKEMELU: waiting for the nurse, 20 min
    visit(3, 70, {}),                                                                 // FOMUM: waiting for the nurse, 70 min
    visit(4, 50, { status: "in_care", waiting_for: "doctor", called_at: ago(10), with_name: "Dr Daniel" }),
    visit(5, 90, { status: "clinically_closed", waiting_for: "doctor", closed_at: ago(5), outcome: "home" }),  // ESSOMBA: lab open
    visit(6, 80, { status: "clinically_closed", waiting_for: "doctor", closed_at: ago(3), outcome: "home" }),  // EKANI: bill to pay
    // ATANGANA: checked in yesterday, never closed.
    visit(7, 26 * 60, { ticket_number: 9, ticket_date: siteDay(Date.now() - 86_400_000) }),
  ];
  const bill = (visitId: string, paid: number) => state.invoices.push({
    id: `inv-${visitId}`, visit_id: visitId, invoice_number: `ESP-INV-2026-0000${state.invoices.length + 1}`,
    status: paid >= 5000 ? "paid" : "issued", total_minor: 5000, paid_minor: paid, created_at: ago(30), issued_at: ago(30), row_version: 2,
    items: [{ id: `it-${visitId}`, service_id: "svc-1", description: "Consultation générale", unit_price_minor: 5000, quantity: 1,
      line_total_minor: 5000 }] });
  bill("v-1", 0);
  bill("v-4", 5000);
  bill("v-5", 5000);
  bill("v-6", 0);
  state.labOrders.push({ id: "o-1", order_number: "ESP-LAB-2026-000001", visit_id: "v-5", source: "doctor", urgent: false,
    clinical_info: null, items: [{ id: "i-1", status: "requested" }] } as unknown as MockState["labOrders"][number]);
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

test("four columns, one card each, wait colours, the step after the doctor, yesterday apart", async ({ page }) => {
  const state = freshState();
  seed(state, FRONT);
  await signIn(page, state);
  await page.goto("/visits");

  const col = (c: string) => page.getByTestId(`queue-col-${c}`);
  await expect(col("waiting_nurse").getByTestId("queue-card")).toHaveCount(2);
  await expect(col("waiting_doctor").getByTestId("queue-card")).toHaveCount(1);
  await expect(col("being_seen").getByTestId("queue-card")).toHaveCount(1);
  await expect(col("after_doctor").getByTestId("queue-card")).toHaveCount(2);
  await expect(col("after_doctor")).toContainText("Après le médecin");

  // Wait since check-in: plain up to 30 min, amber above 30, red above 60.
  await expect(card(page, "NKEMELU").getByTestId("queue-wait")).toHaveAttribute("data-tone", "normal");
  await expect(card(page, "NKEMELU").getByTestId("queue-wait")).toHaveText(/^2[01] min$/);
  await expect(card(page, "TAMBA").getByTestId("queue-wait")).toHaveAttribute("data-tone", "warning");
  await expect(card(page, "FOMUM").getByTestId("queue-wait")).toHaveAttribute("data-tone", "danger");

  // Payment is the card's tag, the same for everyone (queue flow).
  await expect(card(page, "TAMBA").getByTestId("pay-tag")).toHaveText(/^À payer · 5\s000\sFCFA$/);
  await expect(card(page, "BELLO").getByTestId("pay-tag")).toHaveText("Payé");
  await expect(page.getByText("Non payé")).toHaveCount(0);
  // One doctor at the site: no doctor chip.
  await expect(page.getByTestId("doctor-chip")).toHaveCount(0);

  // After the doctor: the next step. Reception has no lab access, so the lab step is named, not offered.
  await expect(card(page, "ESSOMBA")).toContainText("Ensuite : le labo");
  await expect(card(page, "ESSOMBA").getByRole("link", { name: "Ensuite : le labo" })).toHaveCount(0);
  await expect(card(page, "EKANI").getByTestId("pay-tag")).toHaveText(/^À payer/);

  // Yesterday's visit is apart and collapsed.
  const earlier = page.getByTestId("earlier-visits");
  await expect(earlier.locator("summary")).toHaveText("D'hier ou avant (1)");
  await expect(earlier).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("queue-col-waiting_nurse")).not.toContainText("ATANGANA");

  // "Close visit" while something is still to pay: take it, or close anyway. EKANI leaves; the bill stays to pay.
  await card(page, "EKANI").getByRole("button", { name: /^Clôturer la visite/ }).click();
  const dialog = page.getByTestId("close-dialog");
  await expect(dialog).toContainText(/EKANI FICTIVE Test doit encore 5\s000\sFCFA/);
  await dialog.getByRole("button", { name: "Clôturer quand même" }).click();
  await expect(card(page, "EKANI")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "advance_visit")!.body).toMatchObject({ p_visit_id: "v-6", p_skip_vitals: false });
  expect(state.invoices.find((i) => i.visit_id === "v-6")).toMatchObject({ status: "issued", paid_minor: 0 });
});

test("Today and the queue show the same status for every patient; payment is never a status", async ({ page }) => {
  const state = freshState();
  seed(state, FRONT);
  await signIn(page, state);

  const expected: Record<string, string> = {
    TAMBA: "Attente médecin", NKEMELU: "Attente infirmier(ère)", FOMUM: "Attente infirmier(ère)", BELLO: "En cours",
    ESSOMBA: "Après le médecin", EKANI: "Après le médecin",
  };
  const rows = page.getByTestId("today-row");
  for (const [name, status] of Object.entries(expected)) {
    await expect(rows.filter({ hasText: name }).getByTestId("today-status")).toHaveText(status);
  }
  await expect(page.getByTestId("today-status").filter({ hasText: "À payer" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "TAMBA" }).getByTestId("pay-tag")).toHaveText(/^À payer · 5\s000\sFCFA$/);
  // The next step is the queue's own main button.
  await expect(rows.filter({ hasText: "EKANI" }).getByTestId("flow-next")).toHaveText("Clôturer la visite");
  await expect(rows.filter({ hasText: "NKEMELU" }).getByTestId("flow-next")).toHaveText("Suivant : Médecin");

  // The queue's columns carry the same names.
  await page.goto("/visits");
  const columnOf: Record<string, string> = { "Attente médecin": "waiting_doctor", "Attente infirmier(ère)": "waiting_nurse",
    "En cours": "being_seen", "Après le médecin": "after_doctor" };
  for (const [name, status] of Object.entries(expected)) {
    await expect(page.getByTestId(`queue-col-${columnOf[status]}`)).toContainText(name);
  }
});

test("every card has the same three buttons: ←, the main button and ⋯ with the same four items", async ({ page }) => {
  const state = freshState();
  seed(state, [...FRONT, "triage.record"]);
  await signIn(page, state);
  await page.goto("/visits");
  const labels: Record<string, string> = { waiting_nurse: "Suivant : Médecin", waiting_doctor: "Appeler", being_seen: "Terminer",
    after_doctor: "Clôturer la visite" };
  await expect(page.getByTestId("queue-card")).toHaveCount(7); // six today, one from yesterday
  for (const [column, label] of Object.entries(labels)) {
    const cards = page.getByTestId(`queue-col-${column}`).getByTestId("queue-card");
    const n = await cards.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      await expect(cards.nth(i).getByTestId("flow-next")).toHaveText(label);
      await expect(cards.nth(i).getByRole("button", { name: /^Autres actions pour/ })).toBeVisible();
      // "←" everywhere but the first column.
      await expect(cards.nth(i).getByTestId("flow-back")).toHaveCount(column === "waiting_nurse" ? 0 : 1);
    }
  }
  // The menu: always the same four items, greyed out when they don't apply.
  await card(page, "BELLO").getByRole("button", { name: "Autres actions pour BELLO FICTIVE Test" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Encaisser", "Signes vitaux", "Affecter", "Patient parti"]);
  await expect(page.getByRole("menuitem", { name: "Encaisser" })).toBeDisabled();  // BELLO has paid
  await page.keyboard.press("Escape");
  // Reception cannot call in: the button is there, greyed out.
  await expect(card(page, "TAMBA").getByTestId("flow-next")).toBeDisabled();
  // "←" from Being seen puts BELLO back in Waiting for the doctor.
  await card(page, "BELLO").getByTestId("flow-back").click();
  await expect(page.getByTestId("queue-col-waiting_doctor")).toContainText("BELLO");
  expect(state.rpcCalls.filter((c) => c.name === "step_back_visit").at(-1)!.body).toMatchObject({ p_visit_id: "v-4" });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test("the columns become tabs with counts", async ({ page }) => {
    const state = freshState();
    seed(state, FRONT);
    await signIn(page, state);
    await page.goto("/visits");
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveText(["Attente infirmier(ère) · 2", "Attente médecin · 1", "En cours · 1", "Après le médecin · 2"]);
    await expect(page.getByTestId("queue-col-waiting_nurse")).toBeVisible();
    await expect(page.getByTestId("queue-col-after_doctor")).toBeHidden();
    await page.getByRole("tab", { name: /Après le médecin/ }).click();
    await expect(page.getByTestId("queue-col-after_doctor")).toBeVisible();
    await expect(page.getByTestId("queue-col-waiting_nurse")).toBeHidden();
    // Nothing wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});
