import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue moves (docs/feature-specs/03.08b-queue-moves.md, 03.08c-queue-simplify.md): the ⋯ menu (Move back, Move to…, Mark paid / unpaid, Cancel
// visit, History) on every card at every width, drag and drop on the wide board, a Pay tag and a readable ticket on
// every card, the busy-doctor toast (the card stays where it was), and "Dr" written once. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage",
  "payment.record", "invoice.read"];

const siteDay = () => new Date(CLINIC_MORNING_MS + 3_600_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(CLINIC_MORNING_MS - minutes * 60_000).toISOString();

/** ACHU waits (unpaid, for Dr Daniel); BELLO is with Dr Daniel (paid); CHIA waits with no doctor yet; DIBO is a lab walk-in. */
function seed(state: MockState) {
  state.hasClinic = true;
  state.permissions = RECEPTION;
  state.org.payment_timing = "after_visit";
  // The clinic bills here (a price list is in use): every card shows its payment tag.
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.patients = [["ACHU", "Kevin"], ["BELLO", "Fictif"], ["CHIA", "Awa"], ["DIBO", "Paul"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  const visit = (id: string, patient: string, n: number, more: Partial<MockState["visits"][number]>) => state.visits.push({
    id, patient_id: patient, ticket_number: n, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "doctor", checked_in_at: ago(30 - n), called_at: null, row_version: 1, with_name: null, department_id: null,
    assigned_membership_id: null, ticket_date: siteDay(), service_label: `C-00${n}`, ...more });
  visit("v-1", "p-1", 1, { assigned_membership_id: "m-doctor" });
  visit("v-2", "p-2", 2, { status: "in_care", with_membership_id: "m-doctor", called_at: ago(10), assigned_membership_id: "m-doctor" });
  visit("v-3", "p-3", 3, {});
  visit("v-4", "p-4", 1, { visit_type: "lab_only", waiting_for: "lab", service: "lab", service_label: "L-001" });
  const bill = (visitId: string, paid: number) => state.invoices.push({
    id: `inv-${visitId}`, visit_id: visitId, invoice_number: `ESP-INV-2026-0000${state.invoices.length + 1}`,
    status: paid >= 5000 ? "paid" : "issued", total_minor: 5000, paid_minor: paid, created_at: ago(30), issued_at: ago(30),
    row_version: 2, items: [{ id: `it-${visitId}`, service_id: "svc-1", description: "Consultation générale", unit_price_minor: 5000,
      quantity: 1, line_total_minor: 5000 }],
  } as MockState["invoices"][number]);
  bill("v-1", 0);
  bill("v-2", 5000);
  bill("v-3", 2000);
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const col = (page: Page, c: string) => page.getByTestId(`board-col-${c}`);
const card = (page: Page, name: string) => page.getByTestId("queue-card").filter({ hasText: name });
const openMenu = async (page: Page, name: string) => { await card(page, name).getByTestId("card-menu").click(); };

for (const [label, size] of [["narrow", { width: 375, height: 800 }], ["wide", { width: 1440, height: 900 }]] as const) {
  test(`${label}: every card has the menu, a Pay tag and a whole ticket; no "Dr Dr"`, async ({ page }) => {
    const state = freshState();
    seed(state);
    await page.setViewportSize(size);
    await signIn(page, state);
    await page.goto("/visits");
    const tags: Record<string, [string, string]> = { Achu: ["C-001", "Non payé"], Bello: ["C-002", "Payé"], Chia: ["C-003", "Payé en partie"],
      Dibo: ["L-001", "Payé"] };
    const tabs: Record<string, RegExp> = { Achu: /^Arrivés/, Bello: /^Avec le médecin/, Chia: /^Arrivés/,
      Dibo: /^Après consultation/ };
    for (const [name, [ticket, pay]] of Object.entries(tags)) {
      if (label === "narrow") await page.getByRole("tab", { name: tabs[name] }).click();
      const c = card(page, name);
      await expect(c.getByTestId("queue-number")).toHaveText(ticket);
      await expect(c.getByTestId("pay-chip")).toHaveText(pay);
      await expect(c.getByTestId("card-menu")).toBeVisible();
      // The ticket is never covered or cut: its box is as wide as its text.
      const cut = await c.getByTestId("queue-number").evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(cut).toBe(false);
      await expect(c.getByTestId("card-meta")).not.toContainText(/Dr\.? *Dr/);
    }
    // "Vitals due" only while waiting.
    if (label === "narrow") await page.getByRole("tab", { name: /^Avec le médecin/ }).click();
    await expect(card(page, "Bello").getByTestId("tag-vitals")).toHaveCount(0);
    // The menu: the moves on every card.
    await openMenu(page, "Bello");
    for (const item of ["move-back", "move-to", "history"]) await expect(page.getByTestId(`menu-${item}`)).toBeVisible();
    await expect(page.getByTestId("menu-unpaid")).toBeVisible();
    // No stray "Done · 0" button: the Done header is the toggle.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /Terminés · \d/ })).toHaveCount(0);
  });

  test(`${label}: Move back and Move to… from the menu, each written to the history`, async ({ page }) => {
    const state = freshState();
    seed(state);
    await page.setViewportSize(size);
    await signIn(page, state);
    await page.goto("/visits");
    if (label === "narrow") await page.getByRole("tab", { name: /^Avec le médecin/ }).click();
    // Move back: With doctor → Waiting.
    await openMenu(page, "Bello");
    await page.getByTestId("menu-move-back").click();
    if (label === "narrow") await page.getByRole("tab", { name: /^Arrivés/ }).click();
    await expect(col(page, "checked_in")).toContainText("Bello Fictif");
    // Move to… With doctor again (Dr Daniel is free now).
    await openMenu(page, "Bello");
    await page.getByTestId("menu-move-to").click();
    const dialog = page.getByTestId("move-to-dialog");
    await expect(dialog.getByTestId("move-to-booked")).toHaveCount(0);
    await expect(dialog.getByTestId("move-to-waiting")).toBeDisabled();
    await dialog.getByTestId("move-to-with_doctor").click();
    if (label === "narrow") await page.getByRole("tab", { name: /^Avec le médecin/ }).click();
    await expect(col(page, "with_doctor")).toContainText("Bello Fictif");
    const moves = state.rpcCalls.filter((c) => c.name === "move_visit_to").map((c) => [c.body.p_to, c.body.p_via]);
    expect(moves).toEqual([["waiting", "menu"], ["with_doctor", "menu"]]);
    // History: who, when, from, to.
    await openMenu(page, "Bello");
    await page.getByTestId("menu-history").click();
    const history = page.getByTestId("history-dialog").getByTestId("history-move");
    await expect(history).toHaveCount(2);
    await expect(history.first()).toContainText("Avec le médecin → En attente du médecin");
    await expect(history.first()).toContainText("menu");
    await expect(history.first()).toContainText("par Aline Mbarga");
  });

  test(`${label}: a second patient for a busy doctor is refused with the doctor and the patient`, async ({ page }) => {
    const state = freshState();
    seed(state);
    await page.setViewportSize(size);
    await signIn(page, state);
    await page.goto("/visits");
    if (label === "narrow") await page.getByRole("tab", { name: /^Arrivés/ }).click();
    // Chia has no doctor: Move to… With doctor asks which; Dr Daniel is shown busy.
    await openMenu(page, "Chia");
    await page.getByTestId("menu-move-to").click();
    await page.getByTestId("move-to-dialog").getByTestId("move-to-with_doctor").click();
    await expect(page.getByTestId("call-in-dialog").getByTestId("call-in-doctor").filter({ hasText: "Dr Daniel" })).toBeDisabled();
    await page.getByTestId("call-in-dialog").getByRole("button", { name: "Annuler" }).click();
    // Achu is for Dr Daniel: refused at once, with who is in the room.
    await openMenu(page, "Achu");
    await page.getByTestId("menu-move-to").click();
    await page.getByTestId("move-to-dialog").getByTestId("move-to-with_doctor").click();
    await expect(page.getByTestId("board-toast")).toHaveText("Achu Kevin non déplacé : Dr Daniel voit déjà C-002");
    await expect(col(page, "checked_in")).toContainText("Achu Kevin");
    await expect(card(page, "Achu").getByTestId("card-error")).toHaveCount(0);
    expect(state.rpcCalls.filter((c) => c.name === "move_visit_to")).toHaveLength(0);
  });
}

test("wide: a card dragged to another column runs the same move, and a refused drop says why", async ({ page }) => {
  const state = freshState();
  seed(state);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, state);
  await page.goto("/visits");
  await expect(page.getByTestId("board-columns")).toBeVisible();
  // With doctor → Waiting by drag.
  await card(page, "Bello").dragTo(col(page, "checked_in"));
  await expect(col(page, "checked_in")).toContainText("Bello Fictif");
  expect(state.rpcCalls.filter((c) => c.name === "move_visit_to").map((c) => [c.body.p_to, c.body.p_via])).toEqual([["waiting", "drag"]]);
  // Waiting → With doctor by drag (Achu's doctor is free now).
  await card(page, "Achu").dragTo(col(page, "with_doctor"));
  await expect(col(page, "with_doctor")).toContainText("Achu Kevin");
  // A lab walk-in cannot go to the doctor.
  await card(page, "Dibo").dragTo(col(page, "checked_in"));
  await expect(page.getByTestId("board-toast")).toContainText("Dibo Paul non déplacé : Les tickets labo, pharmacie et imagerie ne vont pas chez le médecin.");
  await expect(col(page, "after")).toContainText("Dibo Paul");
  await expect(col(page, "checked_in")).not.toContainText("Dibo Paul");
  // With doctor → After consultation opens Send on, as from the menu.
  await card(page, "Achu").dragTo(col(page, "after"));
  await expect(page.getByTestId("finish-dialog").or(page.getByRole("dialog"))).toBeVisible();
});

test("Mark paid opens Take payment; Mark unpaid opens the bill; Cancel visit asks first", async ({ page }) => {
  const state = freshState();
  seed(state);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, state);
  await page.goto("/visits");
  await openMenu(page, "Achu");
  await page.getByTestId("menu-pay").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await openMenu(page, "Chia");
  await page.getByTestId("menu-cancel").click();
  const confirm = page.getByTestId("cancel-visit-dialog");
  await expect(confirm).toContainText("Annuler la visite de Chia Awa ?");
  await confirm.getByTestId("cancel-visit-yes").click();
  await expect(col(page, "checked_in")).not.toContainText("Chia Awa");
  await openMenu(page, "Bello");
  await page.getByTestId("menu-unpaid").click();
  await expect(page).toHaveURL(/\/finance\/invoices\/visits\/v-2$/);
});
