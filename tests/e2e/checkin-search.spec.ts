import { expect, test, type Locator, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 4 (docs/feature-specs/uat-batch4-search-checkin.md): the check-in dialog and the shared search. Synthetic
// patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign"];

function seed(state: MockState, permissions = RECEPTION) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [["NKEMELU", "Grace", "+237677000001"], ["NKEMELU", "Gracia", null], ["BELLO", "Fictif", "+237699112233"]]
    .map(([family, given, phone], i) => ({
      id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i === 2 ? "male" : "female",
      date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: phone ?? null, created_at: new Date(2026, 0, i + 1).toISOString(),
      status: "active", ids: [],
    }));
}

async function signIn(page: Page, state: MockState, language: "fr" | "en" = "fr") {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  if (language === "en") {
    await page.getByRole("group", { name: "Langue" }).getByRole("button", { name: "English" }).click();
    await page.getByLabel("Email", { exact: true }).fill("aline@example.test");
    await page.getByLabel("Password", { exact: true }).fill("correct-horse");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible();
    return;
  }
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

async function openCheckIn(page: Page) {
  await page.goto("/today");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await expect(dialog.getByLabel("Trouver le patient")).toBeVisible();
  return dialog;
}

const box = async (l: Locator) => (await l.boundingBox())!;

/** Each service's name on one line: never cut in the middle of a word ("Consultatio-n"). */
async function oneLineNames(dialog: Locator) {
  for (const name of await dialog.getByTestId("service-grid").locator("label > span:first-of-type").all()) {
    expect((await box(name)).height).toBeLessThan(28);
  }
}

/** Nothing sticks out of the dialog and the page never scrolls sideways (UAT-08). */
async function fits(page: Page, dialog: Locator) {
  const d = await box(dialog);
  for (const el of await dialog.locator("button, input, label, li[role=option], [data-testid=dialog-footer]").all()) {
    if (!(await el.isVisible())) continue;
    const b = await box(el);
    expect(b.x).toBeGreaterThanOrEqual(d.x - 1);
    expect(b.x + b.width).toBeLessThanOrEqual(d.x + d.width + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("UAT-01, 03, 06, 07: one full-width search field, a quiet + New patient row, Cancel in the footer, services on one row", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  const dialog = await openCheckIn(page);
  const field = dialog.getByLabel("Trouver le patient");
  // UAT-10: the cursor starts in the search field.
  await expect(field).toBeFocused();
  // UAT-01: no Search button; the field takes the width of the dialog, with its icon inside.
  await expect(dialog.getByRole("button", { name: "Rechercher" })).toHaveCount(0);
  const results = dialog.getByTestId("patient-results");
  // UAT-03: before any search, one quiet full-width row.
  await expect(results.getByRole("option")).toHaveCount(1);
  const newRow = results.getByTestId("new-patient");
  await expect(newRow).toHaveText("+ Nouveau patient");
  expect(Math.abs((await box(newRow)).width - (await box(field)).width)).toBeLessThanOrEqual(2);
  // UAT-06: Cancel in a footer, bottom right, under a line.
  const footer = dialog.getByTestId("dialog-footer");
  const cancel = footer.getByRole("button", { name: "Annuler" });
  await expect(cancel).toBeVisible();
  expect((await box(cancel)).x + (await box(cancel)).width).toBeGreaterThan((await box(dialog)).x + (await box(dialog)).width - 40);
  await expect(dialog.getByRole("button", { name: "Annuler" })).toHaveCount(1);
  // UAT-07: the services on one row, in equal widths.
  const services = await dialog.getByTestId("service-grid").locator("label").all();
  expect(services).toHaveLength(2);
  const sizes = await Promise.all(services.map(box));
  expect(new Set(sizes.map((s) => Math.round(s.y))).size).toBe(1);
  expect(Math.max(...sizes.map((s) => s.width)) - Math.min(...sizes.map((s) => s.width))).toBeLessThan(2);
  await oneLineNames(dialog);
});

test("UAT-02, 04, 10: matches while typing with sex, age, phone and number; + New patient last; arrows and Enter; Esc closes", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  const dialog = await openCheckIn(page);
  const field = dialog.getByLabel("Trouver le patient");
  await field.fill("Grace");
  const results = dialog.getByTestId("patient-results");
  // UAT-02: no click needed; each match shows name, sex, age, phone and patient number.
  const grace = results.getByTestId("patient-match").first();
  await expect(grace).toContainText("NKEMELU Grace");
  await expect(grace).toContainText("Femme");
  await expect(grace).toContainText("ans");
  await expect(grace).toContainText("677");
  await expect(grace).toContainText("ESP-000001");
  // UAT-04: the matches first, "+ New patient" the last row of the same list, rows of one width and height.
  const rows = results.getByRole("option");
  await expect(rows.last()).toHaveText("+ Nouveau patient");
  const [a, b] = [await box(rows.first()), await box(rows.last())];
  expect(Math.abs(a.width - b.width)).toBeLessThan(2);
  expect(Math.abs(a.height - b.height)).toBeLessThan(2);
  // UAT-10: nothing is highlighted until the arrows move; Enter then picks that row.
  await expect(rows.first()).toHaveAttribute("aria-selected", "false");
  await field.press("ArrowDown");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await field.press("ArrowUp");
  await expect(rows.last()).toHaveAttribute("aria-selected", "true");
  await field.press("ArrowDown");
  await field.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("board-toast")).toContainText("Grace");

  // Esc closes the dialog.
  await page.getByTestId("board-check-in").click();
  const again = page.getByTestId("walk-in-dialog");
  await expect(again.getByLabel("Trouver le patient")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(again).toHaveCount(0);
});

test("UAT-05: nobody found: a message, one main button to register what was typed, Add from register as a link", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  const dialog = await openCheckIn(page);
  await dialog.getByLabel("Trouver le patient").fill("zzqx");
  await expect(dialog.getByTestId("no-patient-message")).toHaveText("Aucun patient trouvé");
  const register = dialog.getByRole("button", { name: "Enregistrer « zzqx » comme nouveau patient" });
  await expect(register).toBeVisible();
  // The main (blue) button; "Add from register" is a text link under it; the plain "+ New patient" is hidden.
  await expect(register).toHaveClass(/bg-brand/);
  await expect(dialog.getByTestId("import-from-register")).toHaveClass(/underline/);
  expect((await box(dialog.getByTestId("import-from-register"))).y).toBeGreaterThan((await box(register)).y);
  await expect(dialog.getByTestId("new-patient")).toHaveCount(0);
  await register.click();
  await expect(dialog.getByTestId("quick-form")).toBeVisible();
});

test("UAT-08, 09: at 375 px and in French nothing is cut off, no sideways scroll, every button and row at least 44 px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const state = freshState();
  seed(state);
  await signIn(page, state);
  const dialog = await openCheckIn(page);
  // UAT-07 on a phone: two on a row (Consultation and Laboratory: ADR 0012).
  const services = await Promise.all((await dialog.getByTestId("service-grid").locator("label").all()).map(box));
  expect(new Set(services.map((s) => Math.round(s.y))).size).toBe(1);
  await oneLineNames(dialog);
  await fits(page, dialog);
  for (const state of ["Grace", "zzqx"]) {
    await dialog.getByLabel("Trouver le patient").fill(state);
    await expect(dialog.getByTestId(state === "zzqx" ? "no-patient" : "patient-results").first()).toBeVisible();
    await fits(page, dialog);
    for (const el of await dialog.locator("button, li[role=option], input[type=search]").all()) {
      if (await el.isVisible()) expect((await box(el)).height).toBeGreaterThanOrEqual(44);
    }
  }
});

test("UAT-09: in English the same dialog", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state, "en");
  await page.goto("/today");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByLabel("Find the patient").fill("zzqx");
  await expect(dialog.getByTestId("no-patient-message")).toHaveText("No patient found");
  await expect(dialog.getByRole("button", { name: "Register 'zzqx' as new patient" })).toBeVisible();
  await expect(dialog.getByTestId("dialog-footer").getByRole("button", { name: "Cancel" })).toBeVisible();
});

test("UAT-52: on a slow connection an older answer never replaces a newer one", async ({ page }) => {
  const state = freshState();
  seed(state);
  state.slowSearches = { Nk: 1500 };
  await signIn(page, state);
  const dialog = await openCheckIn(page);
  const field = dialog.getByLabel("Trouver le patient");
  await field.fill("Nk");
  // Wait for the slow question to be asked, then type on.
  await expect.poll(() => state.searches.some((s) => s.p_query === "Nk")).toBe(true);
  await field.fill("Bello");
  const results = dialog.getByTestId("patient-results");
  await expect(results.getByTestId("patient-match")).toHaveCount(1);
  await expect(results.getByTestId("patient-match")).toContainText("BELLO Fictif");
  // The slow answer for "Nk" (two NKEMELU) arrives later and is ignored.
  await page.waitForTimeout(1800);
  await expect(results.getByTestId("patient-match")).toHaveCount(1);
  await expect(results.getByTestId("patient-match")).toContainText("BELLO Fictif");
});

test("UAT-11: a button that goes with one field is on the field's line, not level with its hint", async ({ page }) => {
  const state = freshState();
  seed(state, ["service.catalog.manage", "price.manage", "invoice.read"]);
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  await signIn(page, state);
  await page.goto("/settings/services");
  await page.getByRole("button", { name: "Changer le prix" }).first().click();
  const row = page.getByTestId("field-row");
  const input = row.locator("input");
  const save = row.getByRole("button", { name: "Enregistrer" });
  const [i, s] = [await box(input), await box(save)];
  // Centred on the input, whatever the hint under it.
  expect(Math.abs((i.y + i.height / 2) - (s.y + s.height / 2))).toBeLessThan(3);
});
