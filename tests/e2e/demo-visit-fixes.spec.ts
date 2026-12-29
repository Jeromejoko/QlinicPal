import { expect, test, type Page } from "@playwright/test";
import { CLINIC_MORNING_MS, fixClinicClock, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { chooseLanguage } from "./menu";

// The first demo visit (docs/feature-specs/demo-visit-fixes.md, ADR 0016): one check-in for a walk-in, "Pay later" that stays
// so without a price and is found again in Finance, a colleague's unsigned note, Settings tabs in reach. Synthetic data only.
const DESK = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage", "invoice.read",
  "invoice.create", "payment.record", "visit.close_clinical"];
const DOCTOR = ["patient.read", "clinical.read", "clinical.write", "clinical.sign", "visit.close_clinical", "queue.manage"];
const at = (minutes: number) => new Date(CLINIC_MORNING_MS + minutes * 60_000).toISOString();

function seed(state: MockState, permissions: string[], priced = true) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.checkInServices = priced ? { consultation: "svc-1" } : {};
  state.patients = [["ACHU", "Kevin"], ["BELLO", "Fictif"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: at(-9000), status: "active", ids: [],
  }));
}
async function signIn(page: Page, state: MockState, language: "fr" | "en" = "fr") {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
  if (language === "en") await chooseLanguage(page, "en");
}
const col = (page: Page, c: string) => page.getByTestId(`board-col-${c}`);
async function checkIn(page: Page, find: string, option: RegExp) {
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel(/^(Trouver le|Find the) patient$/).fill(find);
  await dialog.getByRole("option", { name: option }).click();
}

test("someone expected today, found in the Check in window, is checked in on their own appointment", async ({ page }) => {
  const state = freshState();
  seed(state, DESK);
  state.appointments = [{ id: "a-1", patient_id: "p-1", membership_id: "m-doctor", starts_at: at(30), ends_at: at(50),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 }];
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByTestId("booked-card")).toHaveCount(1);
  await checkIn(page, "Achu", /ACHU Kevin/);
  await expect(col(page, "payment").getByTestId("queue-card")).toContainText("Achu Kevin");
  await expect(page.getByTestId("booked-card")).toHaveCount(0);
  await expect(page.getByTestId("queue-card")).toHaveCount(1);
  expect(state.appointments[0]!.status).toBe("checked_in");
  expect(state.rpcCalls.some((c) => c.name === "add_walk_in_card")).toBe(false);
});

test("no price linked: Emergency from the same window, Pay later on the ticket, then found and billed in Finance", async ({ page }) => {
  const state = freshState();
  seed(state, DESK, false);
  await signIn(page, state, "en");
  await page.goto("/today");
  await checkIn(page, "Bello", /BELLO Fictif/);
  const ask = page.getByTestId("no-price-dialog");
  await expect(ask).toContainText("No price linked to Consultation");
  await ask.getByTestId("no-price-free").click();
  const why = page.getByTestId("emergency-dialog");
  await why.getByTestId("reason-text").fill("Hand injury");
  await why.getByTestId("reason-confirm").click();
  const ticket = col(page, "waiting").getByTestId("queue-card");
  await expect(ticket).toContainText("Bello Fictif");
  await expect(ticket.getByTestId("gate-badge")).toHaveText("Pay later");

  await page.goto("/finance/invoices?view=unpaid");
  const row = page.getByTestId("unbilled-visit");
  await expect(page.getByRole("heading", { name: "No bill yet (1)" })).toBeVisible();
  await expect(row).toContainText("BELLO Fictif");
  await expect(row).toContainText("Reason: Hand injury");
  await row.getByRole("link", { name: /^Open the bill/ }).click();
  await expect(page.getByTestId("gate-decision")).toContainText("Emergency, pay later");
  await expect(page.getByTestId("gate-reason")).toContainText("Hand injury");
});

test("closing the No price message leaves the walk-in in Expected", async ({ page }) => {
  const state = freshState();
  seed(state, DESK, false);
  await signIn(page, state);
  await page.goto("/today");
  await checkIn(page, "Bello", /BELLO Fictif/);
  await expect(page.getByTestId("no-price-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("no-price-dialog")).toHaveCount(0);
  await expect(col(page, "expected").getByTestId("booked-card")).toContainText("Bello Fictif");
});

test("nothing due and nothing received reads Nothing to pay; paid in advance reads Paid", async ({ page }) => {
  const state = freshState();
  seed(state, DESK);
  for (const [i, prepaid] of [[1, false], [2, true]] as const) {
    state.visits.push({ id: `v-${i}`, patient_id: `p-${i}`, ticket_number: i, visit_type: "follow_up", priority: "normal", status: "checked_in",
      waiting_for: "doctor", checked_in_at: at(-20), called_at: null, row_version: 1, with_name: null, department_id: null,
      assigned_membership_id: null, service_label: `C-00${i}`, gate_outcome: "covered", gate_at: at(-20), prepaid } as MockState["visits"][number]);
  }
  await signIn(page, state);
  await page.goto("/today");
  await expect(page.getByTestId("queue-card").filter({ hasText: "Achu" }).getByTestId("gate-badge")).toHaveText("Rien à payer");
  await expect(page.getByTestId("queue-card").filter({ hasText: "Bello" }).getByTestId("gate-badge")).toHaveText("Payé");
});

test("a colleague's unsigned consultation note: who and since when, never its text", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: at(-60), called_at: at(-5), row_version: 3, with_name: "Aline Mbarga", department_id: null,
    assigned_membership_id: null, service_label: "C-001" } as MockState["visits"][number]);
  state.notes.push({ id: "n-1", visit_id: "v-1", kind: "consultation", author_name: "Daniel Tchoua", mine: false, status: "draft",
    late_entry: false, started_at: at(-45), current_version: 0, row_version: 2, draft: { complaint: "Texte du brouillon" },
    amend_reason: null, versions: [] });
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation");
  const notice = page.getByTestId("unsigned-note");
  await expect(notice).toContainText("Note de consultation non signée de Dr Daniel Tchoua, commencée le");
  await expect(page.getByText("Texte du brouillon")).toHaveCount(0);
  await expect(page.getByTestId("consultation-line")).toBeVisible();
});

for (const [name, width, language] of [["laptop", 1280, "fr"], ["small laptop", 1024, "fr"], ["phone", 375, "en"]] as const) {
  test(`every Settings tab is in view without scrolling sideways (${name})`, async ({ page }) => {
    const state = freshState();
    seed(state, [...DESK, "clinic.settings.manage", "service.catalog.manage", "price.manage", "lab.catalog.manage", "patient.import_bulk",
      "gov_report.manage", "lab.worklist.read"]);
    await signIn(page, state, language);
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/settings/services");
    const nav = page.getByRole("navigation", { name: language === "fr" ? "Paramètres" : "Settings", exact: true }).filter({ has: page.locator('a[href="/staff"]') });
    const tabs = nav.getByRole("link");
    await expect(nav.locator('a[href="/settings/messages"]')).toBeVisible();
    expect(await tabs.count()).toBeGreaterThanOrEqual(7);
    for (const tab of await tabs.all()) {
      const b = (await tab.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
    }
    expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}
