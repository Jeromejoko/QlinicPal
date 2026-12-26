import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, MY_MEMBERSHIP, type MockState } from "./mock-supabase";

// UAT batch 1, queue board (docs/feature-specs/uat-batch1-queue-board.md): Expected is the first column, always shown
// (UAT-20); one main button per card (UAT-21); "Did not come, book again" (UAT-16); the doctor's own visits to close
// (UAT-18); Today's Waiting now opens Checked in (UAT-23). Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const DOCTOR = ["patient.read", "queue.manage", "visit.assign", "visit.close_clinical", "clinical.write", "triage.record"];

// TD-297: a fixed clinic morning for the browser and the mock alike, whatever time the tests run.
const NOW_MS = CLINIC_MORNING_MS;
const ago = (minutes: number) => new Date(NOW_MS - minutes * 60_000).toISOString();
/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(NOW_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
type V = MockState["visits"][number];

/** MBALLA waits for the doctor; BELLO was booked 40 minutes ago and has not come; ACHU is with the signed-in doctor since yesterday. */
function seed(state: MockState, permissions: string[], { appointments = true } = {}) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.payment_timing = "after_visit";
  state.patients = [["ACHU", "Kevin"], ["MBALLA", "Fictive"], ["BELLO", "Fictif"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  if (appointments) {
    state.appointments = [{ id: "a-3", patient_id: "p-3", membership_id: "m-doctor", starts_at: ago(40), ends_at: ago(20),
      appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 }];
  }
  const visit = (more: Partial<V> & Record<string, unknown>) => state.visits.push({ visit_type: "consultation", priority: "normal",
    status: "checked_in", waiting_for: "doctor", called_at: null, row_version: 1, with_name: null, department_id: null,
    assigned_membership_id: "m-doctor", ticket_date: day(0), ...more } as V);
  visit({ id: "v-2", patient_id: "p-2", ticket_number: 1, checked_in_at: ago(20), service_label: "C-001" });
  visit({ id: "v-1", patient_id: "p-1", ticket_number: 4, checked_in_at: ago(26 * 60), called_at: ago(25 * 60), status: "in_care",
    with_membership_id: MY_MEMBERSHIP, with_name: "Daniel Tchoua", ticket_date: day(-1), service_label: "C-004" });
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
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

test("UAT-20 / UAT-21: Expected first, then Checked in with Call in; the main button moves the card", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page, state);
  await page.goto("/visits");
  const titles = page.getByTestId("board-columns").locator("h2");
  await expect(titles).toHaveText([/^Attendus/, /^Arrivés/, /^Avec le médecin/, /^Après consultation/]);
  await expect(col(page, "expected").getByTestId("booked-card")).toContainText("Bello Fictif");
  await expect(col(page, "checked_in").getByTestId("queue-card")).toContainText("Mballa Fictive");
  await expect(page.getByTestId("done-toggle")).toContainText("(0)");

  await card(page, "Mballa").getByTestId("card-main").click();
  await expect(col(page, "with_doctor")).toContainText("Mballa Fictive");
  expect(state.rpcCalls.filter((c) => c.name === "move_visit_to").map((c) => c.body.p_to)).toEqual(["with_doctor"]);
  // Reception does not end a consultation: no main button on the With doctor card; "…" stays.
  await expect(card(page, "Mballa").getByTestId("card-main")).toHaveCount(0);
  await expect(card(page, "Mballa").getByTestId("card-menu")).toBeVisible();
});

test("UAT-20: Expected is shown even when no one is expected", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION, { appointments: false });
  await signIn(page, state);
  await page.goto("/visits");
  await expect(col(page, "expected")).toContainText("Personne d'autre n'est attendu aujourd'hui.");
  await expect(page.getByTestId("board-count-expected")).toHaveText("0");
});

test("UAT-16: Did not come offers to book the patient again", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");
  const bello = col(page, "expected").getByTestId("booked-card").filter({ hasText: "Bello" });
  await bello.getByTestId("card-menu").click();
  await page.getByTestId("menu-no-show").click();
  await page.getByTestId("no-show-confirm").getByTestId("no-show-rebook").click();
  await expect(page).toHaveURL(/\/appointments\/book\?patient=p-3/);
  expect(state.rpcCalls.filter((c) => c.name === "mark_no_show").map((c) => c.body.p_appointment_id)).toEqual(["a-3"]);
  expect(state.appointments.find((a) => a.id === "a-3")!.status).toBe("no_show");
});

test("UAT-18: the doctor sees their own visits to close on Today and on the board, and closes one", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  const needs = page.getByTestId("today-needs").getByRole("link", { name: /Mes visites à clôturer/ });
  await expect(needs).toContainText("1");
  await needs.click();
  const dialog = page.getByTestId("earlier-dialog");
  await expect(dialog.getByRole("heading")).toHaveText("Mes visites à clôturer");
  await expect(dialog.getByTestId("earlier-visit")).toHaveCount(1);
  await expect(dialog.getByTestId("earlier-visit")).toContainText("Achu Kevin");
  await dialog.getByTestId("earlier-close").click();
  await expect(dialog).toContainText("Plus rien d'ouvert.");
  expect(state.rpcCalls.filter((c) => c.name === "close_earlier_visit").map((c) => c.body.p_visit_id)).toEqual(["v-1"]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("earlier-mine")).toHaveCount(0);
  // With the doctor today: End visit is the main button.
  await card(page, "Mballa").getByTestId("card-main").click();
  await expect(col(page, "with_doctor").getByTestId("card-main")).toHaveText("Terminer la visite");
});

test("UAT-23: Waiting now counts Checked in and opens it on a phone", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, state);
  const tile = page.getByTestId("tile-waiting");
  await expect(tile).toContainText("1");
  await tile.getByRole("link").click();
  await expect(page).toHaveURL(/\/visits$/);
  await expect(page.getByTestId("board-tab-checked_in")).toHaveAttribute("aria-selected", "true");
  await expect(col(page, "checked_in")).toContainText("Mballa Fictive");
  await expect(col(page, "expected")).toBeHidden();
});
