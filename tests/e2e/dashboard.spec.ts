import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Today is the board of the day (docs/feature-specs/screen-standard-phase-2.md, ADR 0012); the setup list is in Settings.
// Synthetic data only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "appointment.manage", "invoice.read"];
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "stock.read"];
const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "finance.reports.read", "stock.read",
  "expense.approve", "discount.approve", "invoice.void", "refund.issue", "stock.adjust.approve", "cash_session.reconcile"];

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

function as(permissions: string[], dashboard: MockState["dashboard"] = {}) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.dashboard = dashboard;
  return state;
}

// The page's clock and the mock's "now": 10:00 in Douala, so the day's times and wait minutes are fixed.
const NOW = "2026-12-11T09:00:00Z";
const at = (hhmm: string) => `2026-12-11T${hhmm}:00Z`;

async function fixClock(page: Page, state: MockState) {
  state.clockNow = NOW;
  await page.clock.setFixedTime(new Date(NOW));
}

/** Six synthetic patients and a day at the site: finished, in consultation, three waiting, one appointment still expected. */
const day = (state: MockState) => {
  state.patients = ["MBALLA FICTIF", "NGO FICTIVE", "ESSOMBA FICTIF", "ATANGANA FICTIF", "BELLO FICTIVE", "EKANI FICTIF"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: "Test",
    sex: i % 2 ? "female" : "male", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null,
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
  const visit = (n: number, status: string, checkedIn: string, over: Partial<MockState["visits"][number]> = {}) => ({
    id: `v-${n}`, patient_id: `p-${n}`, ticket_number: n, visit_type: "consultation", priority: "normal", status, waiting_for: "doctor",
    checked_in_at: at(checkedIn), called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: null,
    ticket_date: "2026-12-11", ...over });
  state.visits = [
    visit(1, "clinically_closed", "07:05", { called_at: at("07:10"), closed_at: at("07:30"), left_queue_at: at("07:31") }),
    visit(2, "in_care", "07:40", { called_at: at("07:50"), with_name: "Dr Daniel" }),
    visit(3, "checked_in", "08:12", { priority: "urgent" }),
    visit(4, "checked_in", "07:45"),
    visit(5, "checked_in", "08:58"),
  ];
  state.appointments.push({ id: "a-1", patient_id: "p-6", membership_id: "m-doctor", starts_at: at("08:00"), ends_at: at("08:15"),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
};

const names = (page: Page, step: string) => page.getByTestId(`board-col-${step}`).getByTestId("card-name");

test("reception: Today is the board of the day, with Check in as the one solid button; nothing else on the page", async ({ page }) => {
  const state = as(RECEPTION);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page).toHaveURL(/\/today$/);
  await expect(names(page, "expected")).toHaveText(["Ekani Fictif Test"]);
  // Urgent first, then in order of arrival.
  await expect(names(page, "waiting")).toHaveText(["Essomba Fictif Test", "Atangana Fictif Test", "Bello Fictive Test"]);
  await expect(page.getByTestId("board-col-waiting").getByTestId("ticket-side")).toHaveText(["48 min", "1 h 15", "2 min"]);
  await expect(names(page, "with_doctor")).toHaveText(["Ngo Fictive Test"]);
  await expect(names(page, "done")).toHaveText(["Mballa Fictif Test"]);
  // One solid button: Check in. The tickets' buttons are soft.
  await expect(page.getByTestId("board-check-in")).toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await expect(page.getByTestId("board-columns").locator("button.bg-brand")).toHaveCount(0);
  // ADR 0012: no number cards, greeting, clock, activity, Register or Book on Today.
  const main = page.getByRole("main");
  await expect(main).not.toContainText(/Bonjour|Activité|Attente la plus longue/);
  await expect(main.getByRole("link", { name: /Enregistrer un patient|Prendre rendez-vous/ })).toHaveCount(0);
  await expect(page.getByTestId("today-needs")).toHaveCount(0);
});

test("a doctor: Finish and Start on the board; what needs action is one small line", async ({ page }) => {
  const state = as(["patient.read", "clinical.read", "clinical.write", "queue.manage", "visit.close_clinical"],
    { clinical: { my_lab_ready: 2 } });
  state.roleKey = "doctor";
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page.getByTestId("board-col-with_doctor").getByTestId("card-main")).toHaveText("Terminer");
  await expect(page.getByTestId("board-col-waiting").getByTestId("card-main").first()).toHaveText("Commencer");
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  await expect(page.getByTestId("need-labReview")).toHaveText("Résultats de labo à lire 2");
});

test("the lab follows the day's patients without buttons; the storekeeper has no board, and Today says so", async ({ page }) => {
  const state = as(LAB);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page.getByTestId("today-board")).toBeVisible();
  await expect(page.getByTestId("today-board").getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  state.permissions = ["stock.read"];
  await page.reload();
  await expect(page.getByTestId("today-no-board")).toBeVisible();
  await expect(page.getByTestId("today-board")).toHaveCount(0);
});

test("the owner: what needs action, with links; no revenue on Today", async ({ page }) => {
  const state = as([...OWNER, "invoice.read"], { management: { stock: { low: 3, expiring: 0 } }, approvals: { expenses: 2 } });
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  const needs = page.getByTestId("today-needs");
  await expect(needs.getByRole("link", { name: /Stock sous le minimum/ })).toContainText("3");
  await expect(page.getByRole("main")).not.toContainText("FCFA");
  await needs.getByRole("link", { name: /Dépenses à approuver/ }).click();
  await expect(page).toHaveURL(/\/finance\/expenses$/);
});

test("phone (375 px): one step at a time, no sideways scrolling, on the board and on a ticket's page", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const state = as(RECEPTION);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await page.getByTestId("board-tab-waiting").click();
  await expect(names(page, "waiting").first()).toBeVisible();
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await width()).toBeLessThanOrEqual(375);
  await names(page, "waiting").first().click();
  await expect(page.getByTestId("ticket-sheet")).toBeVisible();
  expect(await width()).toBeLessThanOrEqual(375);
});

test("ADR 0006: the owner also runs the front desk: Check in is there with its permission, and only then", async ({ page }) => {
  const state = as(OWNER);
  await signIn(page, state);
  await expect(page.getByTestId("board-check-in")).toHaveCount(0);
  state.permissions = [...OWNER, "patient.read", "patient.create", "visit.checkin", "queue.manage", "appointment.manage"];
  await page.reload();
  await page.getByTestId("board-check-in").click();
  await expect(page.getByTestId("walk-in-dialog")).toBeVisible();
});

test("01.02: the owner sees what is left to set up, follows a step, and can hide the list", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["prices"] };
  state.facility.phone = "+237 600 000 000";
  await signIn(page, state);
  // In Settings, no longer on Today (ADR 0012).
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  await page.goto("/settings");
  const list = page.getByTestId("setup-checklist");
  // Folded into one small button until clicked (backlog task 5).
  await expect(list.getByRole("heading", { name: "Configurez votre clinique" })).toHaveCount(0);
  await list.getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await expect(list.getByRole("heading", { name: "Configurez votre clinique" })).toBeVisible();
  // Phone set + prices marked + the mock's team: 3 done.
  await expect(list).toContainText("3 sur 9 terminées");
  await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  // Done steps are ticked, not links; open steps open their page.
  await expect(list.getByRole("link", { name: /Fixer le prix/ })).toHaveCount(0);
  await list.getByRole("link", { name: /Définir les horaires des médecins/ }).click();
  await expect(page).toHaveURL(/\/staff$/);

  await page.goto("/settings");
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Replier" }).click();
  await expect(page.getByRole("heading", { name: "Configurez votre clinique" })).toHaveCount(0);
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Masquer cette liste" }).click();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "dismiss_setup_checklist")).toHaveLength(1);
  await page.reload();
  await expect(page.getByTestId("queue-services-form")).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is hidden once everything is done", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["clinic_details", "departments", "prices", "medicine_prices", "reagents", "team", "opening_hours", "first_patient", "first_visit"] };
  const answered = page.waitForResponse((r) => r.url().endsWith("/rpc/setup_progress"));
  await signIn(page, state);
  await page.goto("/settings");
  await answered;
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is never shown to roles that cannot manage the clinic", async ({ page }) => {
  await signIn(page, as(RECEPTION, { reception: { waiting_triage: 0, waiting_doctor: 0, urgent_waiting: 0, in_care: 0, new_patients: 0,
    appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 } } }));
  await expect(page.getByTestId("today-board")).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});
