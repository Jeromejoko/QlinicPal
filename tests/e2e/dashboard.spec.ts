import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Today v2 (docs/feature-specs/today-v2.md): Today per role (09.01-09.05). Synthetic data only.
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

test("reception: header, the tiles they may see, every patient of the day in time order with wait and next step, activity", async ({ page }) => {
  const state = as(RECEPTION);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page).toHaveURL(/\/today$/);

  // Header: the clinic and the site from their records, the greeting by first name, the site's time, the two actions.
  const header = page.getByTestId("today-header");
  await expect(header.getByTestId("today-clinic")).toHaveText(state.org.name);
  await expect(header.getByTestId("today-branch")).toHaveText(state.facility.name);
  await expect(header.getByTestId("today-greeting")).toHaveText("Bonjour, Aline");
  await expect(header.getByTestId("today-clock")).toHaveText("10:00");
  await expect(header.getByRole("link", { name: "Enregistrer une arrivée" })).toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await expect(header.getByRole("link", { name: "Enregistrer un patient" })).toHaveAttribute("href", "/patients/new");
  await expect(page.getByTestId("today-bell")).toHaveCount(0);

  // Tiles: patients, waiting, to pay; never revenue for the front desk.
  await expect(page.getByTestId("tile-patients")).toHaveText("Patients2 / 1vus / attendus aujourd'hui");
  await expect(page.getByTestId("tile-waiting")).toHaveText("En attente3Attente la plus longue : 75 min");
  await expect(page.getByTestId("tile-toPay")).toBeVisible();
  await expect(page.getByTestId("tile-revenue")).toHaveCount(0);

  // The day in time order: the finished first visit (#1) stays first; the 09:00 appointment comes before 09:12.
  const rows = page.getByTestId("today-row");
  await expect(rows).toHaveCount(6);
  await expect(page.getByTestId("today-ticket")).toHaveText(["#1", "#2", "#4", "", "#3", "#5"]);
  await expect(rows.nth(0)).toContainText("MBALLA FICTIF");
  await expect(rows.nth(0)).toContainText("Terminé");
  await expect(rows.nth(3)).toContainText("EKANI FICTIF");
  await expect(rows.nth(3)).toContainText("Réservé");
  // Wait: minutes since check-in while waiting; amber over 30, red over 60.
  await expect(rows.nth(2).getByTestId("today-wait")).toHaveText("75 min");
  await expect(rows.nth(2).getByTestId("today-wait")).toHaveClass(/text-danger/);
  await expect(rows.nth(4).getByTestId("today-wait")).toHaveText("48 min");
  await expect(rows.nth(4).getByTestId("today-wait")).toHaveClass(/text-warning/);
  await expect(rows.nth(5).getByTestId("today-wait")).toHaveClass(/text-muted/);
  await expect(rows.nth(1).getByTestId("today-wait")).toHaveText("");
  // One next step per row, shown only to who may take it: a booked patient arrives by paying (reception-queue.md);
  // the desk calls a waiting patient in (03.08-queue-fixes.md); Send on is the doctor's.
  await expect(rows.nth(2).getByTestId("flow-next")).toHaveText("Faire entrer");
  await expect(rows.nth(3).getByRole("link", { name: "Ouvrir dans la file" })).toHaveAttribute("href", "/visits?focus=a-1");
  await expect(rows.nth(1).getByTestId("flow-next")).toHaveCount(0);
  await expect(rows.nth(0).getByTestId("flow-next")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Patients du jour" }).getByRole("link", { name: "Voir tout le planning" })).toBeVisible();

  // Activity: today's events, newest first.
  const activity = page.getByTestId("today-activity").getByRole("listitem");
  await expect(activity.first()).toHaveText("09:58BELLO FICTIVE Test est arrivé(e)");
  await expect(page.getByTestId("today-activity")).toContainText("MBALLA FICTIF Test : visite terminée");
  await expect(page.getByTestId("today-needs")).toContainText("Tout est à jour");
});

test("a doctor: Dr and the family name, Close consultation and Call in (to themselves), lab results to review", async ({ page }) => {
  const state = as(["patient.read", "clinical.read", "clinical.write", "queue.manage", "visit.close_clinical"],
    { clinical: { my_lab_ready: 2 } });
  state.roleKey = "doctor";
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page.getByTestId("today-greeting")).toHaveText("Bonjour, Dr Mbarga");
  const rows = page.getByTestId("today-row");
  await expect(rows.nth(1).getByTestId("flow-next")).toHaveText("Clôturer la consultation");
  await expect(rows.nth(2).getByTestId("flow-next")).toHaveText("Faire entrer");
  await expect(page.getByTestId("tile-waiting")).toBeVisible();
  await expect(page.getByTestId("tile-toPay")).toHaveCount(0);
  await expect(page.getByTestId("today-needs").getByRole("link", { name: /Résultats de labo à lire/ })).toContainText("2");
  // Call in from Today names no doctor: the server takes the doctor pressing it.
  await rows.nth(2).getByTestId("flow-next").click();
  await expect.poll(() => state.visits.find((v) => v.id === "v-4")!.status).toBe("in_care");
  const call = state.rpcCalls.find((c) => c.name === "start_visit")!.body;
  expect(call).toMatchObject({ p_visit_id: "v-4" });
  expect(call.p_doctor_membership_id ?? null).toBeNull();
  expect(state.visits.find((v) => v.id === "v-4")!.with_membership_id).toBe("m-owner");
});

test("the lab: its tile and its open requests; no finance and no patient list", async ({ page }) => {
  const state = as(LAB);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page.getByTestId("tile-lab")).toHaveText("Résultats de labo en attente0");
  await expect(page.getByTestId("tile-toPay")).toHaveCount(0);
  await expect(page.getByTestId("tile-revenue")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Patients du jour" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Demandes d'examens" })).toContainText("Aucune demande en cours sur ce site.");
  await page.getByTestId("tile-lab").click();
  await expect(page).toHaveURL(/\/lab$/);
});

test("the owner: revenue split cash / mobile money, stock in red, what needs action with links", async ({ page }) => {
  const state = as([...OWNER, "invoice.read"], { management: { stock: { low: 3, expiring: 0 } }, approvals: { expenses: 2 } });
  day(state);
  state.receipts.push({ id: "r-1", receipt_number: "ESP-REC-2026-000001", invoice_id: "i-x", total_minor: 5000, received_at: at("08:30"),
    parts: [{ method: "cash", provider: null, reference: null, amount_minor: 3000 },
      { method: "mobile_money", provider: "mtn", reference: "MP2612110001", amount_minor: 2000 }], invoice_after: {} });
  await fixClock(page, state);
  await signIn(page, state);
  await expect(page.getByTestId("tile-revenue")).toContainText(/5\s000\sFCFA/);
  await expect(page.getByTestId("tile-revenue")).toContainText(/Espèces 3\s000\sFCFA · Mobile 2\s000\sFCFA/);
  await expect(page.getByTestId("tile-stock").locator(".text-danger")).toHaveText("3");
  const needs = page.getByTestId("today-needs");
  await expect(needs.getByRole("link", { name: /Stock sous le minimum/ })).toContainText("3");
  await needs.getByRole("link", { name: /Dépenses à approuver/ }).click();
  await expect(page).toHaveURL(/\/finance\/expenses$/);
});

test("phone (375 px): the tiles sit two per row and the patients become cards", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const state = as(RECEPTION);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  const tiles = page.getByTestId("today-numbers").getByRole("listitem");
  const [a, b, c] = await Promise.all([0, 1, 2].map((i) => tiles.nth(i).boundingBox()));
  expect(Math.round(a!.y)).toBe(Math.round(b!.y));
  expect(c!.y).toBeGreaterThan(a!.y);
  expect(a!.width).toBeLessThan(375 / 2);
  // No sideways scrolling.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(page.getByTestId("today-row").first()).toContainText("MBALLA FICTIF");
});

test("ADR 0006: the owner also runs the front desk: register a patient and check one in from Today", async ({ page }) => {
  await signIn(page, as([...OWNER, "patient.read", "patient.create", "visit.checkin", "queue.manage", "appointment.manage"]));
  const main = page.getByRole("main");
  // Checking in is the main (filled) button; registering stays secondary (backlog task 3).
  const checkIn = main.getByRole("link", { name: "Enregistrer une arrivée" });
  await expect(checkIn).toHaveAttribute("href", "/visits?arrive=walk-in");
  await expect(checkIn).toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await expect(main.getByRole("link", { name: "Enregistrer un patient" })).not.toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await main.getByRole("link", { name: "Enregistrer un patient" }).click();
  await expect(page).toHaveURL(/\/patients\/new$/);
});

test("ADR 0006: without the front-desk permissions the owner's Today has no action buttons", async ({ page }) => {
  await signIn(page, as(OWNER));
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Voir les rapports" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Enregistrer un patient" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Enregistrer une arrivée" })).toHaveCount(0);
});

// Greeting actions (UAT-38): Check in on the greeting's line, on the right; Register and Book on the line below.
// The patients card keeps only "View full schedule".
const ACTIONS = ["Enregistrer un patient", "Prendre rendez-vous"];
/** The links of the header, in reading order: the main button first, then the line below. */
const headerLinks = (page: Page) => page.getByTestId("today-header").getByTestId("page-header").getByRole("link");

test("greeting actions: Check in on the greeting's line, Register and Book below; Book opens the booking flow; the patients card has no Book button", async ({ page }) => {
  const state = as(RECEPTION);
  day(state);
  await fixClock(page, state);
  await signIn(page, state);
  const actions = page.getByTestId("today-actions");
  await expect(actions.getByRole("link")).toHaveText(ACTIONS);
  await expect(actions.getByRole("link", { name: "Enregistrer un patient" })).not.toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await expect(actions.getByRole("link", { name: "Prendre rendez-vous" })).not.toHaveClass(/(^|\s)bg-brand(\s|$)/);
  const main = page.getByTestId("page-action").getByRole("link", { name: "Enregistrer une arrivée" });
  await expect(main).toHaveClass(/(^|\s)bg-brand(\s|$)/);
  // Right-aligned on the greeting's line: it ends where the header's content ends.
  const header = (await page.getByTestId("today-header").boundingBox())!;
  const last = (await main.boundingBox())!;
  expect(Math.abs(header.x + header.width - 2 * 2 - 20 - (last.x + last.width))).toBeLessThanOrEqual(2);
  const greeting = (await page.getByTestId("today-greeting").boundingBox())!;
  expect(Math.abs(last.y + last.height / 2 - (greeting.y + greeting.height / 2))).toBeLessThan(24);
  expect((await actions.boundingBox())!.y).toBeGreaterThan(last.y + last.height - 1);

  const patients = page.getByRole("region", { name: "Patients du jour" });
  await expect(patients.getByRole("link", { name: "Prendre rendez-vous" })).toHaveCount(0);
  await expect(patients.getByRole("link", { name: "Voir tout le planning" })).toHaveAttribute("href", "/appointments");

  await actions.getByRole("link", { name: "Prendre rendez-vous" }).click();
  await expect(page).toHaveURL(/\/appointments\/book$/);
  await expect(page.getByRole("form", { name: "Prendre rendez-vous" })).toBeVisible();
});

test("greeting actions: no patient yet, the sentence links to booking and to check-in", async ({ page }) => {
  await signIn(page, as(RECEPTION));
  const empty = page.getByTestId("today-patients-empty");
  await expect(empty).toHaveText("Aucun patient pour l'instant aujourd'hui. Prenez un rendez-vous ou enregistrez l'arrivée d'un patient sans rendez-vous.");
  await expect(empty.getByRole("link", { name: "enregistrez l'arrivée d'un patient sans rendez-vous" })).toHaveAttribute("href", "/visits?arrive=walk-in");
  await empty.getByRole("link", { name: "Prenez un rendez-vous" }).click();
  await expect(page).toHaveURL(/\/appointments\/book$/);
});

test("greeting actions in English: the three labels and the empty sentence", async ({ page }) => {
  await mockSupabase(page, as(RECEPTION));
  await page.goto("/sign-in");
  await page.getByRole("group", { name: "Langue" }).getByRole("button", { name: "English" }).click();
  await page.getByLabel("Email", { exact: true }).fill("aline@example.test");
  await page.getByLabel("Password", { exact: true }).fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(headerLinks(page)).toHaveText(["Check a patient in", "Register a patient", "Book appointment"]);
  await expect(page.getByTestId("today-patients-empty")).toHaveText("No patient yet today. Book an appointment or check a walk-in in.");
});

test("greeting actions: each button only with its permission", async ({ page }) => {
  // Check-in only: one button, and the empty sentence offers only check-in.
  await signIn(page, as(["patient.read", "visit.checkin", "queue.manage"]));
  await expect(headerLinks(page)).toHaveText(["Enregistrer une arrivée"]);
  await expect(page.getByTestId("today-actions")).toHaveCount(0);
  await expect(page.getByTestId("today-patients-empty")).toHaveText(
    "Aucun patient pour l'instant aujourd'hui. Enregistrez l'arrivée d'un patient sans rendez-vous.");
});

test("greeting actions: the lab technician sees none of the three", async ({ page }) => {
  await signIn(page, as(LAB));
  await expect(headerLinks(page)).toHaveCount(0);
});

test("greeting actions at 375 px: Check in still on the greeting's line, the two others below", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, as(RECEPTION));
  const main = (await page.getByTestId("page-action").getByRole("link", { name: "Enregistrer une arrivée" }).boundingBox())!;
  const greeting = (await page.getByTestId("today-greeting").boundingBox())!;
  expect(main.x).toBeGreaterThan(greeting.x);
  expect(main.x + main.width).toBeLessThanOrEqual(375);
  const actions = page.getByTestId("today-actions");
  for (const name of ACTIONS) expect((await actions.getByRole("link", { name }).boundingBox())!.y).toBeGreaterThan(main.y + main.height - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("01.02: the owner sees what is left to set up, follows a step, and can hide the list", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["prices"] };
  state.facility.phone = "+237 600 000 000";
  await signIn(page, state);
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

  await page.getByRole("link", { name: "Aujourd'hui" }).first().click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Replier" }).click();
  await expect(page.getByRole("heading", { name: "Configurez votre clinique" })).toHaveCount(0);
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Masquer cette liste" }).click();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "dismiss_setup_checklist")).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is hidden once everything is done", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["clinic_details", "departments", "prices", "medicine_prices", "reagents", "team", "opening_hours", "first_patient", "first_visit"] };
  const answered = page.waitForResponse((r) => r.url().endsWith("/rpc/setup_progress"));
  await signIn(page, state);
  await answered;
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is never shown to roles that cannot manage the clinic", async ({ page }) => {
  await signIn(page, as(RECEPTION, { reception: { waiting_triage: 0, waiting_doctor: 0, urgent_waiting: 0, in_care: 0, new_patients: 0,
    appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 } } }));
  await expect(page.getByRole("region", { name: "Patients du jour" })).toBeVisible();
  // The tiles show even at 0.
  await expect(page.getByTestId("tile-waiting")).toContainText("0");
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});
