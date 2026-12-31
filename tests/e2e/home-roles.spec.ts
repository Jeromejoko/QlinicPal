import { expect, test, type Page } from "@playwright/test";
import { ROLES } from "../role-permissions";
import { chooseLanguage } from "./menu";
import { clinic, day, labRequest, signIn, visit } from "./many-patients";
import { freshState, type MockState } from "./mock-supabase";

// Home for each role alone (docs/feature-specs/09.15-home.md): each number is the one of the page it opens. Synthetic data only.
// The clock is Tuesday 29 December 2026, 09:00 in Douala. The signed-in person is m-owner.
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 834, height: 1112 }, laptop: { width: 1366, height: 850 } } as const;
const SHOTS = process.env.HOME_SHOTS;
const ME = "m-owner";

const count = (page: Page, key: string) => page.getByTestId(`home-number-${key}`).getByTestId("home-count");
const rows = (page: Page) => page.getByTestId("home-item");
async function numbers(page: Page, wanted: Record<string, string | RegExp>) {
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("home-numbers").getByRole("link")).toHaveCount(Object.keys(wanted).length);
  for (const [key, text] of Object.entries(wanted)) await expect(count(page, key)).toHaveText(text);
}
/** Opens a number from Home. */
async function open(page: Page, key: string) {
  await page.goto("/home");
  await page.getByTestId(`home-number-${key}`).click();
}

function as(role: keyof typeof ROLES) {
  const state = freshState();
  clinic(state, 30);
  state.permissions = ROLES[role].split(" ");
  state.roleKey = role;
  return state;
}
type Visit = MockState["visits"][number];
const waiting = (state: MockState, i: number, over: Partial<Visit> = {}) => visit(state, i, 0, { status: "checked_in", outcome: null, closed_at: null,
  left_queue_at: null, left_reason: null, gate_outcome: "covered", checked_in_at: `${day(0)}T07:${10 + i}:00.000Z`, assigned_membership_id: null, ...over } as Partial<Visit>);
/** The same person with several roles: all their permissions, in the order the database gives the roles. */
function together(state: MockState, ...roles: (keyof typeof ROLES)[]) {
  state.roleKeys = [...roles];
  state.permissions = [...new Set(roles.flatMap((r) => ROLES[r].split(" ")))];
  return state;
}
/** Four waiting (one urgent, one for another doctor), one with a doctor, three finished. */
function board(state: MockState) {
  waiting(state, 1, { assigned_membership_id: ME });
  waiting(state, 2, { assigned_membership_id: "m-doctor" });
  waiting(state, 3);
  waiting(state, 4, { priority: "urgent" });
  waiting(state, 5, { status: "in_care", with_name: "Dr Daniel", called_at: `${day(0)}T07:30:00.000Z` });
  visit(state, 6, 0, { closed_by_me: true });
  visit(state, 7, 0, { closed_by_me: true });
  visit(state, 8, 0);
}
const low = (id: string, name: string, usable: number, on_order = 0) => ({ item_id: id, item_name: name, unit: "boîte", category_name: "Médicaments", facility_id: "f-1",
  site_name: "Clinique Espoir", min_level: 20, usable, on_order });
function stock(state: MockState) {
  state.stockAlerts = {
    low: [low("item-1", "Amoxicilline 500 mg", 6), low("item-2", "Gants d'examen", 0), low("item-3", "Seringue 5 ml", 9, 100)],
    expiring: [{ lot_id: "lot-1", item_id: "item-1", item_name: "Amoxicilline 500 mg", unit: "boîte", batch_number: "AMX-7", expiry_date: day(20),
      location_id: "loc-1", location_name: "Magasin central", site_name: "Clinique Espoir", quantity: 4, expired: false }] };
}
const bill = (n: number, due: number, over: Record<string, unknown> = {}) => ({ id: `bil-${n}`, bill_number: `ESP-BIL-2026-00000${n}`, facility_id: "f-1",
  site_name: "Clinique Espoir", timezone: "Africa/Douala", supplier_id: "sup-1", supplier_name: `Fournisseur Fictif ${n}`, supplier_reference: null, category_id: "cat-1",
  category_name: "Fournitures médicales", description: "Gants et compresses", amount_minor: 50000, paid_minor: 0, currency: "XAF", bill_date: day(-30), due_date: day(due),
  status: "approved", mine: false, requested_by_name: "Ivan Inventory", requested_at: `${day(-30)}T08:00:00.000Z`, decided_by_name: "Odile Owner",
  decided_at: `${day(-29)}T08:00:00.000Z`, decision_note: null, row_version: 1, payments: [], ...over });
const CATEGORIES = [{ id: "cat-1", name: "Fournitures médicales", archived: false, row_version: 1 }, { id: "cat-2", name: "Transport", archived: false, row_version: 1 }];
const expense = (n: number, over: Record<string, unknown> = {}) => ({ id: `ex-${n}`, expense_number: `ESP-EXP-2026-00000${n}`, facility_id: "f-1",
  site_name: "Clinique Espoir", timezone: "Africa/Douala", category_id: "cat-2", category_name: "Transport", description: "Taxi pour la banque", amount_minor: 2500,
  currency: "XAF", spent_on: day(0), payee: null, status: "pending", mine: true, requested_by_name: "Aline Mbarga", requested_at: `${day(0)}T07:00:00.000Z`,
  decided_by_name: null, decided_at: null, decision_note: null, paid_by_name: null, paid_at: null, method: null, provider: null, reference: null, in_register: false,
  row_version: 1, paid_from: "cash", has_receipt: false, ...over });
const owes = (state: MockState, i: number) => state.invoices.push({ id: `i-${i}`, visit_id: `v-${i}`, invoice_number: `ESP-INV-2026-00000${i}`, status: "issued",
  total_minor: 5000, paid_minor: 0, created_at: `${day(0)}T07:00:00.000Z`, issued_at: `${day(0)}T07:00:00.000Z`, row_version: 1, items: [{ id: `ii-${i}`,
    service_id: "svc-1", description: "Consultation", unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 }] });
const session = (id: string, over: Record<string, unknown>) => ({ id, cashier_name: "Carine Cashier", mine: false, status: "open", opening_float_minor: 10000,
  opened_at: `${day(-1)}T07:00:00.000Z`, row_version: 1, receipts: 3, cash_in_minor: 20000, cash_out_minor: 0, live_expected_minor: 30000, ...over }) as NonNullable<MockState["cashSessions"]>[number];

function doctor() {
  const state = as("doctor");
  board(state);
  // Two abnormal results wait for a doctor.
  labRequest(state, 20, -1, "resulted", ["Potassium:critical"]);
  labRequest(state, 21, -1, "resulted", ["NFS:abnormal"]);
  state.myNotes = [{ note_id: "n-6", visit_id: "v-6", day: day(-2), family_name: "FOTSO", given_names: "Fictive" }];
  const at = `${day(0)}T07:15:00.000Z`;
  state.notices = { clinician: true, timezone: "Africa/Douala", unseen: 1, latest_id: null, morning_summary: true, appointments: [], notices: [], lab_to_confirm: 2,
    lab: [{ order_id: "lo-20", order_number: "KIN-LAB-2026-000020", at, flag: "critical", all_done: true, patient_name: "Haman Fictive", new: true },
      { order_id: "lo-21", order_number: "KIN-LAB-2026-000021", at, flag: null, all_done: true, patient_name: "Issa Fictif", new: false }] };
  return state;
}
function laboratory() {
  const state = as("lab_technician");
  labRequest(state, 1, 0, "requested", ["NFS"], {}, 10);
  labRequest(state, 2, 0, "requested", ["Goutte épaisse"], { urgent: true }, 40);
  labRequest(state, 3, 0, "collected", ["Glycémie à jeun"], {}, 5);
  labRequest(state, 4, 0, "resulted", ["NFS"], {}, 0);
  labRequest(state, 5, 0, "validated", ["NFS:normal"], { delivered_at: `${day(0)}T07:40:00.000Z` });
  return state;
}
function pharmacy() {
  const state = as("pharmacist");
  const location = { id: "loc-1", facility_id: "f-1", site_name: "Clinique Espoir", name: "Pharmacie", kind: "pharmacy", department_id: null, department_name: null,
    archived: false, row_version: 1 };
  state.stockSetup = { categories: [], items: [], locations: [location], departments: [], suppliers: [] };
  const rx = (i: number, over: Record<string, unknown>) => ({ note_id: `n-${i}`, visit_id: `v-${i}`, version: 1, amended: false, signed_at: `${day(0)}T07:0${i}:00.000Z`,
    doctor_name: "Dr Daniel", timezone: "Africa/Douala", ticket_number: i, service_label: `C-00${i}`, state: "open", pay_first: false,
    patient: { patient_id: `p-${i}`, patient_number: `ESP-00000${i}`, family_name: "BELLA", given_names: "Fictive", sex: "female", date_of_birth: "1990-01-01", allergies: [] },
    lines: [{ index: 0, medicine: "Paracétamol", strength: "500 mg", form: "tablet", dose: "1 comprimé", route: "oral", frequency: "si fièvre", duration_days: null,
      quantity: null, instructions: null, state: "open", given: [] }], ...over });
  state.pharmacyRx = [rx(1, {}), rx(2, { urgent: true }), rx(3, { pay_first: true })];
  stock(state);
  return state;
}
function cashier() {
  const state = as("cashier");
  for (const i of [1, 2, 3]) { waiting(state, i); owes(state, i); }
  state.trends = { payments: { today: 7, yesterday: 4 }, received: { today: 35000, yesterday: 20000 } };
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  state.expenses = [expense(1), expense(2, { mine: false, requested_by_name: "Odile Owner" }), expense(3, { requested_at: `${day(-1)}T07:00:00.000Z` })];
  state.supplierBills = [bill(1, -3), bill(2, 5), bill(3, 20), bill(4, 1, { status: "pending" })];
  state.cashSessions = [session("cs-1", { mine: true, cashier_name: "Aline Mbarga" })];
  return state;
}
function owner() {
  const state = as("owner");
  board(state);
  stock(state);
  state.expenseCategories = CATEGORIES.map((c) => ({ ...c }));
  state.expenses = [expense(1)];
  state.reports = { cash_flow: { currency: "XAF", grain: "day", rows: [{ period: day(0), in_minor: 185000, out_minor: 42500, net_minor: 142500, running_minor: 142500,
    methods: { cash: { in_minor: 185000, out_minor: 42500 } } }] } };
  state.supplierBills = [bill(1, -3)];
  state.cashSessions = [session("cs-1", {}), session("cs-2", { status: "closed", closed_at: `${day(-2)}T17:00:00.000Z`, opened_at: `${day(-2)}T07:00:00.000Z`,
    counted_minor: 28000, close_note: "Monnaie rendue en trop" })];
  return state;
}

test("doctor: mine and nobody's, results to review, seen today; Start opens the next patient", async ({ page }) => {
  const state = doctor();
  await signIn(page, state);
  // v-1 is mine; v-3 and v-4 have no doctor yet; v-2 is another doctor's.
  await numbers(page, { waiting_for_me: "3", to_review: "2", seen: "2" });
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText("Haman Fictive");
  await expect(rows(page).nth(0).getByTestId("home-late")).toHaveText("Critique");
  await expect(rows(page).nth(1)).toHaveAttribute("href", "/visits/v-6/notes");
  // My own patient before one who has no doctor yet.
  await expect(page.getByTestId("home-action-consultation")).toHaveAttribute("href", "/today/tickets/v-1");

  await open(page, "waiting_for_me");
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card")).toHaveCount(3);
  await page.getByTestId("filter-line-all").click();
  await expect(page.getByTestId("board-col-waiting").getByTestId("queue-card")).toHaveCount(4);
  await open(page, "seen");
  await expect(page.getByTestId("board-col-done").getByTestId("queue-card")).toHaveCount(2);
  await open(page, "to_review");
  await expect(page.getByTestId("lab-confirm-list").getByRole("listitem").filter({ has: page.getByTestId("lab-order") })).toHaveCount(2);
});

test("doctor on a database older than the app: the finished visits assigned to me, and never \"all caught up\"", async ({ page }) => {
  const state = doctor();
  state.oldHome = true;
  state.notices = { clinician: true, timezone: "Africa/Douala", unseen: 0, latest_id: null, morning_summary: true, appointments: [], notices: [], lab: [], lab_to_confirm: 0 };
  state.visits.find((v) => v.id === "v-8")!.assigned_membership_id = ME;
  await signIn(page, state);
  await numbers(page, { waiting_for_me: "3", to_review: "0", seen: "1" });
  await expect(page.getByTestId("home-partial")).toBeVisible();
  await expect(page.getByTestId("home-caught-up")).toHaveCount(0);
  await open(page, "seen");
  await expect(page.getByTestId("board-col-done").getByTestId("queue-card")).toHaveCount(1);
});

test("nurse: the board in three numbers, urgent patients, and vital signs for the next patient", async ({ page }) => {
  const state = as("nurse");
  board(state);
  await signIn(page, state);
  await numbers(page, { waiting: "4", with_doctor: "1", done: "3" });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByTestId("home-late")).toHaveText("Urgent");
  // The urgent patient is the next one.
  await expect(page.getByTestId("home-action-vitals")).toHaveAttribute("href", "/today/tickets/v-4");
  for (const [key, n] of [["waiting", 4], ["with_doctor", 1], ["done", 3]] as const) {
    await open(page, key);
    await expect(page.getByTestId(`board-col-${key}`).getByTestId("queue-card")).toHaveCount(n);
  }
});

test("lab technician: to do, in progress, done today; urgent first, then the oldest", async ({ page }) => {
  await signIn(page, laboratory());
  await numbers(page, { lab_to_do: "2", lab_in_progress: "2", lab_done: "1" });
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0)).toContainText("Goutte épaisse");
  await expect(rows(page).nth(1)).toContainText("NFS");
  await expect(page.getByTestId("home-action-result")).toHaveAttribute("href", "/lab/orders/lo-3");
  await open(page, "lab_to_do");
  await expect(page.getByTestId("board-count-requested")).toHaveText("2");
  await open(page, "lab_in_progress");
  await expect(page.getByTestId("board-count-in_lab")).toHaveText("2");
  await open(page, "lab_done");
  await expect(page.getByLabel("Du", { exact: true })).toHaveValue(day(0));
  await expect(page.getByRole("main")).toContainText("KIN-LAB-2026-000005");
});

test("pharmacist: to give, low stock and expiring soon; what is on order is not to reorder", async ({ page }) => {
  await signIn(page, pharmacy());
  await numbers(page, { to_dispense: "2", low_stock: "3", expiring: "1" });
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText("Gants d'examen");
  await expect(rows(page).nth(0).getByTestId("home-late")).toHaveText("Rupture");
  await expect(page.getByTestId("home-action-dispense")).toHaveAttribute("href", "/pharmacy/rx/n-2");
  await open(page, "to_dispense");
  await expect(page.getByTestId("board-count-give")).toHaveText("2");
  await open(page, "low_stock");
  await expect(page.getByTestId("low-stock").locator("tbody tr")).toHaveCount(3);
  await expect(page.getByTestId("expiring")).toHaveCount(0);
  await page.getByTestId("filter-line-all").click();
  await expect(page.getByTestId("expiring")).toBeVisible();
  await open(page, "expiring");
  await expect(page.getByTestId("expiring").locator("tbody tr")).toHaveCount(1);
  await expect(page.getByTestId("low-stock")).toHaveCount(0);
});

test("storekeeper: open orders, and items to reorder", async ({ page }) => {
  const state = as("inventory_officer");
  stock(state);
  const order = (n: number, status: string) => ({ id: `po-${n}`, order_number: `ESP-PO-2026-00000${n}`, facility_id: "f-1", site_name: "Clinique Espoir",
    timezone: "Africa/Douala", supplier_id: "sup-1", supplier_name: "Pharma Distribution SARL", status, expected_date: null, note: null, currency: "XAF", total_minor: 1000,
    created_by_name: "Ivan", created_at: `${day(-2)}T08:00:00.000Z`, ordered_by_name: null, ordered_at: null, ended_by_name: null, ended_at: null, end_note: null,
    row_version: 1, lines: [], receipts: [] });
  state.stockSetup = { categories: [], items: [], locations: [], departments: [], suppliers: [{ id: "sup-1", name: "Pharma Distribution SARL" }] };
  state.purchaseOrders = [order(1, "ordered"), order(2, "draft"), order(3, "received")];
  await signIn(page, state);
  await numbers(page, { low_stock: "3", expiring: "1", open_orders: "2" });
  await expect(rows(page).nth(0)).toHaveAttribute("href", "/stock/orders");
  await expect(page.getByTestId("home-action-receive")).toBeVisible();
  await open(page, "open_orders");
  await expect(page.getByRole("region", { name: /^ESP-PO-/ })).toHaveCount(2);
});

test("cashier: counts and never the day's amount; the register left open first, then the bills due", async ({ page }) => {
  const answers: string[] = [];
  page.on("response", (r) => { if (r.url().includes("/rpc/")) answers.push(r.url().split("/rpc/")[1]!); });
  await signIn(page, cashier());
  await numbers(page, { to_collect: "3", payments: "7", my_expenses: "1" });
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toContainText("Fournisseur Fictif 1");
  await expect(rows(page).nth(0).getByTestId("home-late")).toHaveText("3 jours de retard");
  await expect(rows(page).nth(1)).toHaveAttribute("href", "/finance/cash");
  await expect(rows(page).nth(2)).toContainText("Fournisseur Fictif 2");
  // Blind count (07.05).
  await expect(page.getByRole("main")).not.toContainText("35 000");
  expect(answers).not.toContain("cash_flow");
  await expect(page.getByTestId("home-actions").getByRole("link")).toHaveText(["Encaisser", "Enregistrer une dépense"]);

  await open(page, "to_collect");
  await expect(page.getByTestId("unpaid-invoice")).toHaveCount(3);
  await open(page, "payments");
  await expect(page.getByTestId("cash-payments-today")).toContainText("7");
  await open(page, "my_expenses");
  await expect(page.getByRole("article", { name: /^ESP-EXP-/ })).toHaveCount(1);
  await page.getByTestId("filter-line-all").click();
  await expect(page.getByRole("article", { name: /^ESP-EXP-/ })).toHaveCount(3);
});

test("owner: patients, money in and money out as in the reports; bills, cash differences and stock to follow up", async ({ page }) => {
  await signIn(page, owner());
  await numbers(page, { patients_today: "8", money_in: /185\s000/, money_out: /42\s500/ });
  await expect(page.getByTestId("home-actions").getByRole("link")).toHaveText(["Enregistrer une dépense"]);
  // By day: the bill (3 days late), the difference, the open register; then stock.
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).nth(0)).toContainText("Fournisseur Fictif 1");
  await expect(rows(page).nth(1)).toHaveAttribute("href", "/finance/sessions/cs-2");
  await expect(rows(page).nth(2)).toHaveAttribute("href", "/finance/sessions/cs-1");
  await expect(rows(page).nth(3)).toContainText("Gants d'examen");
  await open(page, "money_in");
  await expect(page.getByRole("main")).toContainText(/185\s000/);
  await expect(page.getByLabel("Du", { exact: true })).toHaveValue(day(0));
  await open(page, "patients_today");
  let shown = 0;
  for (const s of ["waiting", "with_doctor", "done"]) shown += Number(await page.getByTestId(`board-count-${s}`).textContent());
  expect(shown).toBe(8);
});

test("phone: an owner's amounts in millions stay inside their cards", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const state = owner();
  const row = (state.reports!.cash_flow as { rows: Record<string, unknown>[] }).rows[0]!;
  Object.assign(row, { in_minor: 12500000, out_minor: 11425000 });
  await signIn(page, state);
  await expect(count(page, "money_in")).toHaveText(/12\s500\s000/);
  const over = await page.getByTestId("home-numbers").getByRole("link").evaluateAll((cards) => cards.filter((c) => {
    const range = document.createRange();
    range.selectNodeContents(c);
    return range.getBoundingClientRect().right > c.getBoundingClientRect().right - 8;
  }).length);
  expect(over).toBe(0);
});

test("clinic admin: patients, expected and low stock, no money", async ({ page }) => {
  const state = as("clinic_admin");
  board(state);
  stock(state);
  await signIn(page, state);
  await numbers(page, { patients_today: "8", expected: "0", low_stock: "3" });
  await expect(page.getByTestId("home-actions").getByRole("link")).toHaveText(["Enregistrer l'arrivée"]);
  await expect(page.getByTestId("home-caught-up")).toBeVisible();
});

test("a role that only approves or only adds a right: no numbers, its own action", async ({ page }) => {
  const state = as("cashier");
  state.roleKey = "discount_approver";
  state.permissions = ["discount.approve", "invoice.read"];
  await signIn(page, state);
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("home-numbers")).toHaveCount(0);
  await expect(page.getByTestId("home-action-approvals")).toHaveAttribute("href", "/finance/invoices?view=approvals");
  state.roleKey = "lab_payments";
  state.permissions = ["lab.payment.record"];
  await page.goto("/home");
  await expect(page.getByTestId("home-menu")).toBeVisible();
});

/** Reception and cashier: three waiting who owe, one expected, one missed, two bills due and the register left open. */
function desk() {
  const state = together(cashier(), "cashier", "receptionist");
  for (const [i, n, status] of [[11, 0, "booked"], [12, -2, "no_show"]] as const) {
    state.appointments.push({ id: `b-${i}`, patient_id: `p-${i}`, membership_id: "m-doctor", starts_at: `${day(n)}T10:00:00.000Z`, ends_at: `${day(n)}T10:20:00.000Z`,
      appointment_type: "consultation", note: null, status, cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 } as MockState["appointments"][number]);
  }
  return state;
}
/** A doctor who also runs the clinic. */
function doctorOwner() {
  const state = together(Object.assign(owner(), { notices: doctor().notices, myNotes: doctor().myNotes }), "owner", "doctor");
  labRequest(state, 20, -1, "resulted", ["Potassium:critical"]);
  labRequest(state, 21, -1, "resulted", ["NFS:abnormal"]);
  return state;
}
const actions = (page: Page) => page.getByTestId("home-actions").getByRole("link");

test("reception and cashier: one Home, reception first; both roles' actions and follow-ups", async ({ page }) => {
  await signIn(page, desk());
  await numbers(page, { expected: "1", waiting: "3", to_collect: "3" });
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(actions(page)).toHaveText(["Enregistrer l'arrivée", "Encaisser", "Prendre rendez-vous"]);
  await expect(page.getByRole("main").locator("a.bg-brand, button.bg-brand")).toHaveCount(1);
  await page.getByTestId("home-actions").getByRole("button", { name: "Plus" }).click();
  await page.getByRole("menuitem", { name: "Enregistrer une dépense" }).click();
  await expect(page).toHaveURL(/\/finance\/expenses\/new$/);
  await page.goto("/home");
  // The oldest first, whichever role it comes from.
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0)).toContainText("Fournisseur Fictif 1");
  await expect(rows(page).nth(1)).toContainText("Rendez-vous manqué");
  await expect(rows(page).nth(2)).toContainText("Votre caisse");
  await open(page, "to_collect");
  await expect(page.getByTestId("unpaid-invoice")).toHaveCount(3);
});

test("the main role leads: its numbers and its button first, the same actions and follow-ups", async ({ page }) => {
  const state = desk();
  state.mainRoles = { [ME]: "cashier" };
  await signIn(page, state);
  await numbers(page, { to_collect: "3", payments: "7", expected: "1" });
  await expect(page.getByTestId("home-numbers").getByRole("link").first()).toHaveAttribute("data-testid", "home-number-to_collect");
  await expect(actions(page)).toHaveText(["Encaisser", "Enregistrer l'arrivée", "Enregistrer une dépense"]);
  await expect(rows(page)).toHaveCount(4);
});

test("several roles on a database older than the app, or when the main role cannot be read: the usual order", async ({ page }) => {
  const state = desk();
  state.oldHome = true;
  await signIn(page, state);
  await numbers(page, { expected: "1", waiting: "3", to_collect: "3" });
});

test("doctor and manager: the doctor's day first, then the clinic; as main role the manager's money leads", async ({ page }) => {
  const state = doctorOwner();
  await signIn(page, state);
  await numbers(page, { waiting_for_me: "3", to_review: "2", patients_today: "8" });
  await expect(actions(page)).toHaveText(["Commencer la consultation", "Enregistrer une dépense"]);
  await expect(rows(page).nth(0)).toContainText("Haman Fictive");
  await expect(page.getByTestId("home-see-all")).toBeVisible();
  state.mainRoles = { [ME]: "owner" };
  await page.goto("/home");
  await numbers(page, { patients_today: "8", money_in: /185\s000/, waiting_for_me: "3" });
  await expect(actions(page)).toHaveText(["Enregistrer une dépense", "Commencer la consultation"]);
});

test("all roles together: three numbers, one main button, nothing twice", async ({ page }) => {
  const state = together(Object.assign(doctorOwner(), { cashSessions: [session("cs-1", { mine: true, cashier_name: "Aline Mbarga" })] }),
    ...(Object.keys(ROLES) as (keyof typeof ROLES)[]));
  await signIn(page, state);
  await numbers(page, { waiting_for_me: "3", to_review: "2", waiting: "4" });
  await expect(actions(page)).toHaveCount(3);
  await expect(page.getByRole("main").locator("a.bg-brand, button.bg-brand")).toHaveCount(1);
  await page.getByTestId("home-see-all").click();
  await expect(page).toHaveURL(/\/home\/follow-ups$/);
  await expect(page.getByTestId("home-date")).toHaveCount(0);
  await expect.poll(() => rows(page).count()).toBeGreaterThan(5);
  const links = await rows(page).evaluateAll((all) => all.map((a) => `${a.getAttribute("href")} ${a.textContent}`));
  expect(new Set(links).size).toBe(links.length);
  // My own register is in the cashier's and in the manager's list: once, and with the page that closes it.
  expect(links.filter((l) => l.includes("Caisse restée ouverte"))).toHaveLength(1);
  expect(links.find((l) => l.includes("Caisse restée ouverte"))).toContain("/finance/cash ");
});

test("Staff: the main role is offered with two jobs or more, saved apart from the roles, and orders Home", async ({ page }) => {
  const state = as("owner");
  await signIn(page, state);
  await page.goto("/staff");
  const edit = async (name: string) => {
    await page.getByRole("row", { name: new RegExp(name) }).getByRole("button", { name: "Modifier les rôles" }).click();
    return page.getByRole("dialog");
  };
  let dialog = await edit("Grâce Fotso");
  const main = dialog.getByLabel("Rôle principal");
  await expect(main).toHaveCount(0);
  // A role added to a job is not a second job.
  await dialog.getByLabel("Approbation des remises").check();
  await expect(main).toHaveCount(0);
  await dialog.getByLabel("Caissier").check();
  await expect(main.locator("option")).toHaveText(["Ordre habituel (Réceptionniste en premier)", "Réceptionniste", "Caissier"]);
  expect((await main.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await main.selectOption("Caissier");
  if (SHOTS) {
    await main.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/main-role-fr.png` });
  }
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const calls = () => state.rpcCalls.filter((c) => c.name === "set_member_main_role").map((c) => c.body.p_role_key);
  expect(calls()).toEqual(["cashier"]);

  // Kept when nothing else changes; cleared when that role is taken away.
  dialog = await edit("Grâce Fotso");
  await expect(dialog.getByLabel("Rôle principal")).toHaveValue("cashier");
  await dialog.getByLabel("Caissier").uncheck();
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(calls()).toEqual(["cashier", null]);
});

test("Staff on a database older than the app: the roles are edited as before, without a main role", async ({ page }) => {
  const state = as("owner");
  state.oldHome = true;
  await signIn(page, state);
  await page.goto("/staff");
  await page.getByRole("row", { name: /Grâce Fotso/ }).getByRole("button", { name: "Modifier les rôles" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Caissier").check();
  await expect(dialog.getByLabel("Rôle principal")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "set_member_roles")).toBe(true);
  expect(state.rpcCalls.some((c) => c.name === "set_member_main_role")).toBe(false);
});

const PHOTO = { name: "recu.png", mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") };

test("Record expense: short, waits for approval; a photo that fails is sent again without a second expense", async ({ page }) => {
  const state = cashier();
  await signIn(page, state);
  await page.getByTestId("home-action-expense").click();
  await expect(page).toHaveURL(/\/finance\/expenses\/new$/);
  const form = page.getByRole("form", { name: "Enregistrer une dépense" });
  await form.getByRole("button", { name: "Envoyer pour approbation" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await form.getByLabel("Montant").fill("4500");
  await form.getByLabel("Pour quoi").selectOption("Transport");
  await form.getByText("Mobile money").click();
  await page.getByTestId("receipt-photo").setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(form.getByRole("alert")).toContainText("Choisissez une photo");
  await page.getByTestId("receipt-photo").setInputFiles(PHOTO);
  state.failNextUpload = true;
  await form.getByRole("button", { name: "Envoyer pour approbation" }).click();
  const sent = page.getByTestId("expense-sent");
  await expect(sent).toContainText("envoyée pour approbation");
  await expect(sent).toContainText("sa photo n'est pas partie");
  await sent.getByRole("button", { name: "Renvoyer la photo" }).click();
  await expect(sent.getByRole("alert")).toHaveCount(0);
  const calls = state.rpcCalls.filter((c) => c.name === "record_expense");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.body).toMatchObject({ p_category_id: "cat-2", p_description: "Transport", p_amount_minor: 4500, p_paid_from: "mobile_money" });
  expect(state.uploads.filter((u) => /^org\/[^/]+\/expenses\/ex-4\/[0-9a-f-]+\.(png|jpg|webp)$/.test(u))).toHaveLength(1);

  // It counts on Home, and Expenses says how it is to be paid.
  await open(page, "my_expenses");
  await expect(page.getByRole("article", { name: /^ESP-EXP-/ })).toHaveCount(2);
  const card = page.getByRole("article", { name: "ESP-EXP-2026-000004" });
  await expect(card.getByTestId("expense-paid-from")).toContainText("À payer avec");
  await expect(card.getByTestId("expense-receipt")).toBeVisible();
});

test("Record expense on a database older than the app: recorded, and it says what was not kept", async ({ page }) => {
  const state = cashier();
  state.oldHome = true;
  await signIn(page, state);
  await page.goto("/finance/expenses/new");
  await page.getByLabel("Montant").fill("4500");
  await page.getByLabel("Pour quoi").selectOption("Transport");
  await page.getByTestId("receipt-photo").setInputFiles(PHOTO);
  await page.getByRole("button", { name: "Envoyer pour approbation" }).click();
  await expect(page.getByTestId("expense-sent")).toContainText("ne sont pas encore gardés");
  expect(state.uploads).toHaveLength(0);
  expect(state.rpcCalls.find((c) => c.name === "create_expense")!.body).toMatchObject({ p_spent_on: day(0), p_amount_minor: 4500 });
});

test("Record expense is only for who may record one", async ({ page }) => {
  await signIn(page, as("nurse"));
  await page.goto("/finance/expenses/new");
  await expect(page).not.toHaveURL(/expenses\/new/);
});

const PICTURES = { doctor, lab_technician: laboratory, pharmacist: pharmacy, cashier, owner, "reception-cashier": desk, "doctor-owner": doctorOwner } as const;
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
for (const [name, size] of Object.entries(SIZES)) {
  for (const [role, make] of Object.entries(PICTURES)) {
    test(`${name}, ${role}: everything fits, and what can be tapped is at least 44 px high`, async ({ page }) => {
      await page.setViewportSize(size);
      await signIn(page, make());
      await expect(page.getByTestId("home-count")).toHaveCount(3);
      for (const n of await page.getByTestId("home-count").all()) await expect(n).toHaveText(/[1-9]/);
      await expect(rows(page).first()).toBeVisible();
      await fits(page);
      const cut = () => page.getByTestId("home-numbers").getByRole("link").evaluateAll((cards) => cards.some((c) => {
        const range = document.createRange();
        range.selectNodeContents(c);
        return range.getBoundingClientRect().right > c.getBoundingClientRect().right - 8;
      }));
      expect(await cut()).toBe(false);
      await expect(page.getByRole("main").locator("a.bg-brand, button.bg-brand")).toHaveCount(1);
      for (const link of await page.getByRole("main").getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (!SHOTS) return;
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${SHOTS}/${role}-${name}-fr.png`, fullPage: true });
      await chooseLanguage(page, "en");
      await expect(page.getByTestId("home-date")).toHaveText("Tuesday 29 December 2026");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.screenshot({ path: `${SHOTS}/${role}-${name}-en.png`, fullPage: true });
    });
  }
  test(`${name}, Record expense: everything fits`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page, cashier());
    for (const [language, amount, what] of [["fr", "Montant", "Pour quoi"], ["en", "Amount", "What for"]] as const) {
      await page.goto("/finance/expenses/new");
      if (language === "en") await chooseLanguage(page, "en");
      await page.getByLabel(amount).fill("4500");
      await page.getByLabel(what).selectOption("Transport");
      await fits(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/expense-${name}-${language}.png`, fullPage: true });
    }
  });
}
test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });
