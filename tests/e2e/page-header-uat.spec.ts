import { expect, test, type Locator, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 7 (docs/feature-specs/uat-batch7-page-header.md): one shared header on every page of the menu. Synthetic data only.
const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "reports.financial.read", "patient.read", "patient.create",
  "patient.update", "audit.read", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage", "lab.worklist.read", "lab.walk_in",
  "lab.price.manage", "stock.read", "stock.movement.post", "pharmacy.dispense", "invoice.create", "payment.record", "cash.session.manage"];

async function signIn(page: Page, state: MockState) {
  state.hasClinic = true;
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}
const box = async (l: Locator) => (await l.boundingBox())!;
const middle = async (l: Locator) => { const b = await box(l); return b.y + b.height / 2; };

/** Title left, the action right on the same line, the controls (if any) under that line, nothing past the screen edge. */
async function checkHeader(page: Page, width: number) {
  const header = page.getByTestId("page-header").first();
  await expect(header).toBeVisible();
  const line = header.getByTestId("page-header-line");
  const title = line.locator("h1:not(.sr-only), [data-testid=date-title], [data-testid=calendar-header]").first();
  const action = line.getByTestId("page-action");
  if (await action.count()) {
    expect(Math.abs((await middle(action)) - (await middle(title)))).toBeLessThan(24);
    expect((await box(action)).x).toBeGreaterThan((await box(title)).x);
    const a = await box(action);
    expect(a.x + a.width).toBeLessThanOrEqual(width);
  }
  const controls = header.getByTestId("page-controls");
  if (await controls.count()) {
    const l = await box(line);
    expect((await box(controls)).y).toBeGreaterThanOrEqual(l.y + l.height - 1);
  }
}

for (const width of [1280, 375]) {
  test(`UAT-38: every page in the menu has the same header at ${width} px`, async ({ page }) => {
    test.setTimeout(90_000);
    const state = freshState();
    state.permissions = OWNER;
    await signIn(page, state);
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/today", "/appointments", "/visits", "/patients", "/lab", "/pharmacy", "/stock", "/finance", "/reports", "/staff", "/settings"]) {
      await page.goto(path);
      await checkHeader(page, width);
    }
  });
}

test("UAT-38: the main buttons named in the test notes sit on the title's line, top right", async ({ page }) => {
  const state = freshState();
  state.permissions = OWNER;
  await signIn(page, state);
  for (const [path, name] of [["/lab", "+ Nouvelle demande"], ["/patients", "Enregistrer un patient"], ["/visits", "Enregistrer une arrivée"],
    ["/today", "Enregistrer une arrivée"], ["/staff", "Ajouter un membre"]] as const) {
    await page.goto(path);
    const action = page.getByTestId("page-action");
    await expect(action.getByRole(name.startsWith("+") || path === "/patients" || path === "/today" ? "link" : "button", { name })).toBeVisible();
    // Patients: the only button on the title's line (it was last of four).
    await expect(action.locator("a, button")).toHaveCount(1);
  }
});

test("UAT-39: Appointments: date, search and + New on line 1; arrows, Day / Week / Month and the doctor on line 2; one not-bookable tag", async ({ page }) => {
  const state = freshState();
  state.permissions = OWNER;
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "08:00", end: "18:00" })) });
  state.clinicians.push({ membership_id: "m-sage", full_name: "Sara Fictive", roles: ["midwife"] });
  await signIn(page, state);
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/appointments");
    const line = page.getByTestId("page-header-line");
    const date = line.getByTestId("date-title");
    const search = line.getByTestId("search-open");
    const add = line.getByRole("link", { name: "Nouveau rendez-vous" });
    // + New never drops to a line of its own on a laptop.
    for (const l of [search, add]) expect(Math.abs((await middle(l)) - (await middle(date)))).toBeLessThan(8);
    const controls = page.getByTestId("page-controls");
    await expect(controls.getByRole("button", { name: "Jour suivant" })).toBeVisible();
    await expect(controls.getByRole("group", { name: "Vue du calendrier" })).toBeVisible();
    await expect(controls.getByLabel("Médecin ou infirmier")).toBeVisible();
    const tag = controls.getByTestId("not-bookable-tag");
    await expect(tag).toHaveCount(1);
    await expect(tag).toHaveText("⚠Non réservables : 2");
  }
  await page.getByTestId("not-bookable-tag").click();
  const list = page.getByTestId("not-bookable");
  await expect(page.getByRole("dialog", { name: "Non réservables : 2" })).toContainText("Aucune heure de travail définie");
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list.getByRole("link", { name: "Sara Fictive : pas réservable, définir les heures" })).toHaveAttribute("href", "/staff/m-sage");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  // On a phone: the date, search and + New still share line 1.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/appointments");
  const line = page.getByTestId("page-header-line");
  const add = line.getByRole("link", { name: "Nouveau rendez-vous" });
  expect(Math.abs((await middle(add)) - (await middle(line.getByTestId("date-title"))))).toBeLessThan(8);
  const a = await box(add);
  expect(a.x + a.width).toBeLessThanOrEqual(375);
});
