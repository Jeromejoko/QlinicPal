import { expect, test, type Page } from "@playwright/test";
import { chooseLanguage } from "./menu";
import { clinic, day, followUp, signIn, visit } from "./many-patients";
import { freshState, type MockState } from "./mock-supabase";

// Home (docs/feature-specs/09.15-home.md): greeting, three numbers, quick actions, what to follow up. Synthetic data only.
// The clock is Tuesday 29 December 2026, 09:00 in Douala.
const RECEPTION = ["patient.read", "patient.read_basic", "patient.create", "visit.checkin", "queue.manage", "appointment.read", "appointment.manage", "invoice.read"];
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 834, height: 1112 }, laptop: { width: 1366, height: 850 } } as const;
const SHOTS = process.env.HOME_SHOTS;

const count = (page: Page, key: string) => page.getByTestId(`home-number-${key}`).getByTestId("home-count");

function booking(state: MockState, i: number, n: number, status: string) {
  state.appointments.push({ id: `b-${i}`, patient_id: `p-${i}`, membership_id: "m-doctor", starts_at: `${day(n)}T10:00:00.000Z`, ends_at: `${day(n)}T10:20:00.000Z`,
    appointment_type: "consultation", note: null, status, cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 } as MockState["appointments"][number]);
}
/** Someone in Waiting, who owes 5 000 or not. */
function waiting(state: MockState, i: number, owes: boolean) {
  visit(state, i, 0, { status: "checked_in", outcome: null, closed_at: null, left_queue_at: null, left_reason: null, gate_outcome: owes ? "pay_later" : "covered",
    checked_in_at: `${day(0)}T07:${10 + i}:00.000Z` } as Partial<MockState["visits"][number]>);
  if (owes) state.invoices.push({ id: `i-${i}`, visit_id: `v-${i}`, invoice_number: `ESP-INV-2026-00000${i}`, status: "issued", total_minor: 5000, paid_minor: 0,
    created_at: `${day(0)}T07:00:00.000Z`, issued_at: `${day(0)}T07:00:00.000Z`, row_version: 1, items: [{ id: `ii-${i}`, service_id: "svc-1",
      description: "Consultation", unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 }] });
}
function reception(permissions = RECEPTION) {
  const state = freshState();
  clinic(state, 20);
  state.permissions = permissions;
  state.roleKey = "receptionist";
  return state;
}
/** Three expected (one is a follow-up due today), three waiting (two owe), and six things to follow up. */
function busy() {
  const state = reception();
  for (const i of [1, 2]) booking(state, i, 0, "booked");
  followUp(state, 3, 0);
  for (const i of [4, 5, 6]) waiting(state, i, i !== 5);
  booking(state, 7, -1, "no_show");
  booking(state, 8, -4, "no_show");
  // Missed, but booked again since: nothing to do.
  booking(state, 9, -3, "no_show");
  state.appointments.push({ ...state.appointments.at(-1)!, id: "b-9b", starts_at: `${day(3)}T10:00:00.000Z`, ends_at: `${day(3)}T10:20:00.000Z`, status: "booked" });
  followUp(state, 10, -12);
  followUp(state, 11, -1);
  followUp(state, 12, 6);
  followUp(state, 13, 20);
  return state;
}

test("a receptionist lands on Home: each number is the one of the list it opens", async ({ page }) => {
  await signIn(page, busy());
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bonjour Aline Mbarga");
  await expect(page.getByTestId("home-date")).toHaveText("Mardi 29 décembre 2026");
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(menu.getByRole("link")).toHaveText(["Clinique Espoir", "Accueil", "Aujourd'hui", "Rendez-vous", "Patients"]);
  await expect(menu.getByRole("link", { name: "Accueil" })).toHaveAttribute("aria-current", "page");

  await expect(count(page, "expected")).toHaveText("3");
  await expect(count(page, "waiting")).toHaveText("3");
  await expect(count(page, "unpaid")).toHaveText("2");
  await page.getByTestId("home-number-expected").click();
  await expect(page.getByTestId("board-count-expected")).toHaveText("3");
  await expect(page).toHaveURL(/\/today$/);
  // The logo goes back to Home.
  await menu.getByRole("link", { name: "Clinique Espoir" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.getByTestId("home-number-waiting").click();
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card")).toHaveCount(3);
  await menu.getByRole("link", { name: "Accueil" }).click();
  await page.getByTestId("home-number-unpaid").click();
  // Unpaid opens Waiting with its filter on; All shows everyone again.
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card")).toHaveCount(2);
  await expect(page).toHaveURL(/\/today$/);
  await page.getByTestId("filter-waiting").getByRole("button", { name: /^Tout/ }).click();
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card")).toHaveCount(3);
});

test("quick actions: Check in opens its window, Book the booking page; one solid button", async ({ page }) => {
  await signIn(page, busy());
  const actions = page.getByTestId("home-actions");
  await expect(actions.getByRole("link")).toHaveText(["Enregistrer l'arrivée", "Prendre rendez-vous"]);
  await expect(page.getByRole("main").locator("a.bg-brand, button.bg-brand")).toHaveCount(1);
  await page.getByTestId("home-action-check_in").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/home");
  await page.getByTestId("home-action-book").click();
  await expect(page).toHaveURL(/\/appointments\/book$/);
});

test("To follow up: five at most, the longest overdue first, each with its fix; See all has the rest", async ({ page }) => {
  await signIn(page, busy());
  const rows = page.getByTestId("home-item");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("Suivi à programmer pour le jeu. 17 déc.");
  await expect(rows.nth(0).getByTestId("home-late")).toHaveText("12 jours de retard");
  await expect(rows.nth(1)).toContainText("Haman Fictive Rendez-vous manqué le ven. 25 déc.");
  await expect(rows.nth(1)).toHaveAttribute("href", /\/appointments\/book\?patient=p-8&/);
  await expect(page.getByTestId("home-follow-ups")).not.toContainText("Issa");
  await expect(page.getByTestId("home-see-all")).toHaveText("Tout voir (6)");
  await page.getByTestId("home-see-all").click();
  await expect(page).toHaveURL(/\/home\/follow-ups$/);
  await expect(rows).toHaveCount(6);
  await rows.nth(0).click();
  await expect(page).toHaveURL(/\/appointments\?view=followups$/);
  await expect(page.getByTestId("follow-up")).toHaveCount(5);
});

test("nothing to follow up says so; a list that cannot be read never does, and the numbers stay", async ({ page }) => {
  const state = reception();
  await signIn(page, state);
  await expect(page.getByTestId("home-caught-up")).toHaveText("Tout est à jour.");
  await expect(count(page, "expected")).toHaveText("0");
  await chooseLanguage(page, "en");
  await expect(page.getByTestId("home-caught-up")).toHaveText("You're all caught up.");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good morning, Aline Mbarga");

  let broken = true;
  await page.route("**/rest/v1/rpc/list_calendar_range", (route) => (broken ? route.fulfill({ status: 500, json: { message: "down" } }) : route.fallback()));
  await page.reload();
  const part = page.getByTestId("home-follow-ups");
  await expect(part.getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("home-caught-up")).toHaveCount(0);
  await expect(count(page, "waiting")).toHaveText("0");
  broken = false;
  await part.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("home-caught-up")).toBeVisible();
});

test("without the right to book: no Book button", async ({ page }) => {
  await signIn(page, reception(RECEPTION.filter((p) => p !== "appointment.manage")));
  await expect(page.getByTestId("home-actions").getByRole("link")).toHaveText(["Enregistrer l'arrivée"]);
});

test("someone with several roles still lands where they did, also from /home, and has no Home in the menu", async ({ page }) => {
  const state = reception();
  state.roleKeys = ["receptionist", "cashier"];
  await signIn(page, state);
  await expect(page).toHaveURL(/\/today$/);
  for (const [roles, permissions, url] of [
    [["doctor", "owner"], ["patient.read", "queue.manage", "visit.close_clinical"], /\/today$/],
    [["lab_technician", "lab_payments"], ["lab.worklist.read"], /\/lab$/],
    [["pharmacist", "inventory_officer"], ["pharmacy.dispense", "stock.read"], /\/pharmacy$/],
  ] as const) {
    state.roleKeys = [...roles];
    state.permissions = [...permissions];
    for (const from of ["/home", "/home/follow-ups", "/"]) {
      await page.goto(from);
      await expect(page).toHaveURL(url);
    }
    await expect(page.getByRole("link", { name: "Accueil" })).toHaveCount(0);
  }
});

for (const [name, size] of Object.entries(SIZES)) {
  test(`${name}: everything fits, and what can be tapped is at least 44 px high`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page, busy());
    await expect(page.getByTestId("home-item")).toHaveCount(5);
    await expect(count(page, "unpaid")).toHaveText("2");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const link of await page.getByRole("main").getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    if (SHOTS) {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${SHOTS}/home-${name}-fr.png`, fullPage: true });
      await chooseLanguage(page, "en");
      await expect(page.getByTestId("home-date")).toHaveText("Tuesday 29 December 2026");
      await page.screenshot({ path: `${SHOTS}/home-${name}-en.png`, fullPage: true });
    }
  });
}
test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });
