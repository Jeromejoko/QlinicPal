import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// A simpler queue board (docs/feature-specs/03.08c-queue-simplify.md, 03.08d-payment-gate-and-boards.md): tickets show
// their code, name, arrival and wait, sex · age and a few tags; every tag opens the right page; a failed step leaves the
// card where it was, with a toast; a service with no price asks what to do; earlier days are off the board. Synthetic patients only.
const STAFF = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage",
  "payment.record", "invoice.read", "triage.record", "lab.worklist.read", "pharmacy.dispense", "clinic.settings.manage"];
const siteDay = (n = 0) => new Date(CLINIC_MORNING_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const ago = (minutes: number) => new Date(CLINIC_MORNING_MS - minutes * 60_000).toISOString();
type V = MockState["visits"][number];

function seed(state: MockState, { priced = true } = {}) {
  state.hasClinic = true;
  state.permissions = STAFF;
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.checkInServices = priced ? { consultation: "svc-1" } : {};
  state.patients = [["ACHU", "Kevin"], ["BELLO", "Fictif"], ["CHIA", "Awa"], ["DIBO", "Paul"], ["EKANE", "Rose"], ["FOMBA", "Ali"],
    ["GWAN", "Tita"], ["HAMAN", "Joel"], ["ISSA", "Fictive"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: `19${70 + i * 3}-03-01`, dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  const visit = (id: string, patient: string, n: number, label: string, more: Partial<V> & Record<string, unknown>) => state.visits.push({
    id, patient_id: patient, ticket_number: n, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "doctor", checked_in_at: ago(60 - n), called_at: null, row_version: 1, with_name: null, department_id: null,
    assigned_membership_id: null, ticket_date: siteDay(), service_label: label, ...more } as V);
  visit("v-1", "p-1", 1, "C-001", { status: "in_care", with_membership_id: "m-doctor", called_at: ago(12), assigned_membership_id: "m-doctor" });
  visit("v-2", "p-2", 2, "C-002", { assigned_membership_id: "m-doctor" });
  visit("v-3", "p-3", 3, "C-003", {});
  visit("v-4", "p-4", 4, "C-004", { waiting_for: "triage" });
  visit("v-5", "p-5", 1, "L-001", { visit_type: "lab_only", waiting_for: "lab", service: "lab" });
  visit("v-6", "p-6", 5, "C-005", { status: "clinically_closed", closed_at: ago(5), after_pharmacy: true, rx_note_id: "n-6",
    next_stop: "pharmacy", assigned_membership_id: "m-doctor" });
  visit("v-7", "p-7", 6, "C-006", { status: "clinically_closed", closed_at: ago(20), left_queue_at: ago(15), left_reason: "finished" });
  // An earlier day's visit never closed: off today's board.
  visit("v-9", "p-9", 1, "C-001", { ticket_date: siteDay(-1), checked_in_at: ago(26 * 60) });
  const bill = (visitId: string, total: number, paid: number) => state.invoices.push({
    id: `inv-${visitId}`, visit_id: visitId, invoice_number: `ESP-INV-2026-0000${state.invoices.length + 1}`,
    status: paid >= total ? "paid" : paid > 0 ? "partially_paid" : "issued", total_minor: total, paid_minor: paid, created_at: ago(30),
    issued_at: ago(30), row_version: 2, items: [{ id: `it-${visitId}`, service_id: "svc-1", description: "Consultation générale",
      unit_price_minor: total, quantity: 1, line_total_minor: total }],
  } as MockState["invoices"][number]);
  bill("v-1", 5000, 5000);
  bill("v-2", 5000, 0);
  bill("v-3", 5000, 2000);
  bill("v-4", 5000, 5000);
  bill("v-5", 8000, 8000);
  bill("v-6", 5000, 5000);
  bill("v-7", 5000, 5000);
  state.labOrders = [{ id: "lo-5", order_number: "ESP-LAB-2026-000001", visit_id: "v-5", source: "walk_in", urgent: false,
    clinical_info: null, prescriber: null, requested_by_me: false, created_at: ago(30), row_version: 1,
    items: [{ id: "li-5", test_id: "lt-nfs", test_name: "NFS", note: null, status: "requested", price_minor: 8000, billing: "paid",
      cancel_reason: null, row_version: 1 }] }] as MockState["labOrders"];
  // The request's test exists, so opening the request (the Lab tag) never trips the mock.
  state.labTests = [{ id: "lt-nfs", name: "NFS", code: null, section: "haematology", sample_type: "blood", turnaround_hours: 2,
    service_id: null, archived: false, row_version: 1, parameters: [{ key: "hb", name: "Hémoglobine", kind: "text" }] }];
  (state.clinical["p-4"] ??= { vitals: [], items: [], no_known_allergies: null } as unknown as MockState["clinical"][string]).vitals.push({
    id: "vs-4", visit_id: "v-4", recorded_at: ago(10), struck_at: null } as never);
  // ACHU, already with the doctor, also has an appointment today: one card only.
  state.appointments.push({ id: "a-1", patient_id: "p-1", membership_id: "m-doctor", starts_at: ago(-60), ends_at: ago(-90),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
  // HAMAN, a walk-in at the desk, not yet checked in.
  (state.walkIns ??= []).push({ id: "wi-1", patient_id: "p-8", created_at: ago(3), visit_id: null, removed: false });
}

async function open(page: Page, state: MockState) {
  await page.setViewportSize({ width: 1600, height: 900 });
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.goto("/visits");
  await expect(page.getByTestId("queue-card").first()).toBeVisible();
}
const col = (page: Page, c: string) => page.getByTestId(`board-col-${c}`);
const card = (page: Page, name: string) => page.getByTestId("queue-card").filter({ hasText: name });
const TAGS = "[data-testid=gate-badge], [data-testid=tag-vitals], [data-testid=tag-lab], [data-testid=tag-pharmacy]";

test("a ticket shows its code, name, arrival and wait, sex · age and its tags; one card per patient", async ({ page }) => {
  const state = freshState();
  seed(state);
  await open(page, state);
  // 03.08d: Expected, Payment, Waiting for doctor, With doctor, Done, each with its count.
  for (const [c, n] of [["expected", 1], ["payment", 0], ["waiting", 3], ["with_doctor", 1], ["done", 2]] as const) {
    await expect(page.getByTestId(`board-count-${c}`)).toHaveText(String(n));
  }
  const bello = card(page, "Bello Fictif");
  await expect(col(page, "waiting").getByTestId("queue-card").first()).toContainText("Bello Fictif");
  await expect(bello.getByTestId("queue-number")).toHaveText("C-002");
  await expect(bello.getByTestId("card-meta").first()).toHaveText(/^Arrivé à \d\d:\d\d · \d+ min$/);
  await expect(bello.getByTestId("card-meta").last()).toHaveText(/^F · \d+ ans · Dr Daniel$/);
  await expect(bello.getByTestId("tag-vitals")).toHaveText("Constantes à prendre");
  // The name, the tag, the "…" menu and one main button: nothing else on a ticket.
  await expect(bello.getByRole("button")).toHaveCount(3);
  await expect(bello.getByTestId("card-main")).toHaveText("Faire entrer");
  // In order of arrival.
  await expect(col(page, "waiting").getByTestId("queue-card").nth(1)).toContainText("Chia Awa");
  await expect(card(page, "Dibo Paul").getByTestId("tag-vitals")).toHaveText("Constantes ✓");
  const achu = card(page, "Achu Kevin");
  await expect(achu.getByTestId("card-meta").last()).toHaveText(/^H · \d+ ans · Dr Daniel$/);
  await expect(achu.getByTestId("tag-vitals")).toHaveCount(0);
  // No tags in Done.
  await expect(card(page, "Gwan Tita").locator(TAGS)).toHaveCount(0);
  await expect(card(page, "Fomba Ali").locator(TAGS)).toHaveCount(0);
  for (const gone of ["1er dans la file", "À clôturer", "Pas de facture", "Orienter"]) {
    await expect(page.getByTestId("board-columns")).not.toContainText(gone);
  }
  // Achu has an appointment today but is already on the board: listed once. Haman, not yet arrived, is Expected.
  await expect(page.getByTestId("board-columns").getByText("Achu Kevin")).toHaveCount(1);
  await expect(page.getByTestId("booked-card")).toContainText("Haman Joel");
  // An earlier day's visit is not on today's board; the lab walk-in is on the Laboratory tab.
  await expect(page.getByTestId("board-columns")).not.toContainText("Issa Fictive");
  await expect(page.getByTestId("board-columns")).not.toContainText("Ekane Rose");
});

test("every tag is a button to the right page; the bill is in the menu", async ({ page }) => {
  const state = freshState();
  seed(state);
  const achu = state.visits.find((v) => v.id === "v-1")!;
  achu.rx_note_id = "n-1";
  state.labOrders.push({ id: "lo-1", order_number: "ESP-LAB-2026-000002", visit_id: "v-1", source: "consultation", urgent: false,
    clinical_info: null, prescriber: null, requested_by_me: false, created_at: ago(5), row_version: 1, gate_outcome: null,
    sent_to_payment_at: null, items: [{ id: "li-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "requested",
      price_minor: null, billing: "no_price", cancel_reason: null, row_version: 1 }] });
  await open(page, state);
  // Vitals due: the vital-signs form.
  await card(page, "Bello Fictif").getByTestId("tag-vitals").click();
  await expect(page.getByTestId("vitals-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const goesTo = async (name: string, tag: string, url: RegExp) => {
    await card(page, name).getByTestId(tag).click();
    await expect(page).toHaveURL(url);
    await page.goto("/visits");
    await expect(card(page, name)).toBeVisible();
  };
  await goesTo("Dibo Paul", "tag-vitals", /\/patients\/p-4#vitals$/);
  await expect(card(page, "Achu Kevin").getByTestId("tag-lab")).toHaveText("Labo : Demandé");
  await goesTo("Achu Kevin", "tag-pharmacy", /\/pharmacy\?tab=queue&note=n-1$/);
  await goesTo("Achu Kevin", "tag-lab", /\/lab\/orders\/lo-1$/);
  await card(page, "Achu Kevin").getByTestId("card-menu").click();
  await page.getByTestId("menu-bill").click();
  await expect(page).toHaveURL(/\/finance\/invoices\/visits\/v-1$/);
});

test("a step that fails leaves the card where it was, with a short toast", async ({ page }) => {
  const state = freshState();
  seed(state);
  await open(page, state);
  const toast = page.getByTestId("board-toast");
  // Dr Daniel already has Achu: Bello (his patient) cannot go in.
  await card(page, "Bello Fictif").getByTestId("card-main").click();
  await expect(toast).toHaveText("Bello Fictif non déplacé : Dr Daniel voit déjà C-001");
  await expect(col(page, "waiting")).toContainText("Bello Fictif");
  await expect(toast).toBeHidden({ timeout: 5_000 });
  // A colleague changed Achu first: the server refuses, the board is read again and says so.
  state.visits.find((v) => v.id === "v-1")!.row_version = 9;
  await card(page, "Achu Kevin").getByTestId("card-menu").click();
  await page.getByTestId("menu-back").click();
  await page.getByTestId("reason-text").fill("Mauvais patient");
  await page.getByTestId("reason-confirm").click();
  await expect(toast).toContainText("Un collègue a mis à jour ce patient");
  await expect(col(page, "with_doctor")).toContainText("Achu Kevin");
  // The same step works once the board is fresh.
  await expect(toast).toBeHidden({ timeout: 5_000 });
  await card(page, "Achu Kevin").getByTestId("card-menu").click();
  await page.getByTestId("menu-back").click();
  await page.getByTestId("reason-text").fill("Mauvais patient");
  await page.getByTestId("reason-confirm").click();
  await expect(col(page, "waiting")).toContainText("Achu Kevin");
});

test("a service with no price asks: Set price, or Emergency check-in (with a reason); closing leaves the patient expected", async ({ page }) => {
  const state = freshState();
  seed(state, { priced: false });
  await open(page, state);
  const haman = page.getByTestId("booked-card").filter({ hasText: "Haman Joel" });
  await haman.getByTestId("booked-next").click();
  const dialog = page.getByTestId("no-price-dialog");
  await expect(dialog).toContainText("ne peut pas être facturé");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(haman).toBeVisible();
  await expect(page.getByTestId("board-columns").getByTestId("queue-card").filter({ hasText: "Haman" })).toHaveCount(0);
  await haman.getByTestId("booked-next").click();
  await dialog.getByTestId("no-price-free").click();
  await page.getByTestId("emergency-dialog").getByTestId("reason-text").fill("Blessure à la main");
  await page.getByTestId("emergency-dialog").getByTestId("reason-confirm").click();
  // Urgent: straight to the doctor's line, first, with its ticket; nothing to pay (no price).
  const ticket = card(page, "Haman Joel");
  await expect(col(page, "waiting").getByTestId("queue-card").first()).toContainText("Haman Joel");
  await expect(ticket.getByTestId("queue-number")).toHaveText(/^C-\d{3}$/);
  await expect(ticket.getByTestId("badge-urgent")).toBeVisible();
  await expect(page.getByTestId("booked-card")).toHaveCount(0);
});

test("Set price opens Settings → Services", async ({ page }) => {
  const state = freshState();
  seed(state, { priced: false });
  await open(page, state);
  await page.getByTestId("booked-next").click();
  await page.getByTestId("no-price-set").click();
  await expect(page).toHaveURL(/\/settings\/services$/);
});

test("visits left open from earlier days are listed apart and closed one by one; their bill stays due", async ({ page }) => {
  const state = freshState();
  seed(state);
  await open(page, state);
  await page.getByTestId("earlier-open").click();
  const dialog = page.getByTestId("earlier-dialog");
  await expect(dialog.getByTestId("earlier-visit")).toHaveCount(1);
  await expect(dialog.getByTestId("earlier-visit")).toContainText("Issa Fictive");
  await dialog.getByRole("button", { name: "Clôturer C-001 · Issa Fictive" }).click();
  await expect(dialog).toContainText("Plus rien d'ouvert.");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("earlier-open")).toHaveCount(0);
  // Not yet seen: cancelled as "left before being seen", never closed silently.
  expect(state.visits.find((v) => v.id === "v-9")).toMatchObject({ status: "cancelled", left_reason: "left_before_seen" });
  expect(state.rpcCalls.filter((c) => c.name === "close_earlier_visit")).toHaveLength(1);
});
