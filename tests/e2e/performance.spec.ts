import { expect, test, type Page } from "@playwright/test";
import { chooseLanguage } from "./menu";
import { freshState, mockSupabase } from "./mock-supabase";

// 10.07: slow connections. The browser is slowed to a weak 3G line (400 kbit/s each way, 400 ms delay) with an empty
// cache, as on a first visit from a phone in a rural clinic. Synthetic data only.
const SLOW_3G = { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 };

async function slowNetwork(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", SLOW_3G);
}

/** The app's own script files the page asked for, by name without the content hash. */
function scripts(page: Page): string[] {
  const names: string[] = [];
  page.on("request", (r) => {
    const m = /\/assets\/([A-Za-z]+)-[\w-]+\.js$/.exec(new URL(r.url()).pathname);
    if (m) names.push(m[1]!);
  });
  return names;
}

const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "patient.read", "queue.manage"];

test("on slow 3G, a first visit can sign in within 10 seconds and downloads only what that needs", async ({ page }) => {
  test.setTimeout(60000);
  await mockSupabase(page, freshState());
  const fetched = scripts(page);
  await slowNetwork(page);
  const start = Date.now();
  await page.goto("/");
  await expect(page.getByLabel("Adresse e-mail")).toBeEditable({ timeout: 30000 });
  const seconds = (Date.now() - start) / 1000;
  test.info().annotations.push({ type: "sign-in ready on slow 3G", description: `${seconds.toFixed(1)} s` });
  expect(seconds).toBeLessThan(10);
  // The app and French only: no English, no screens of the signed-in app.
  expect(fetched).toContain("fr");
  expect(fetched).not.toContain("en");
  // "rolldown" is the bundler's shared helper (under 1 kB), split out of the entry when lazy screens share it.
  expect(fetched.filter((n) => !["index", "fr", "rolldown"].includes(n))).toEqual([]);
});

test("on slow 3G, each screen is fetched when first opened, and English only when chosen", async ({ page }) => {
  test.setTimeout(90000);
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  await mockSupabase(page, state);
  const fetched = scripts(page);
  await slowNetwork(page);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  const start = Date.now();
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible({ timeout: 30000 });
  expect((Date.now() - start) / 1000).toBeLessThan(10);
  await expect(page.getByTestId("home-date")).toBeVisible({ timeout: 30000 });
  expect(fetched).toContain("HomePage");
  expect(fetched).not.toContain("TodayPage");
  expect(fetched).not.toContain("PatientsPage");

  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Patients", exact: true })).toBeVisible({ timeout: 30000 });
  expect(fetched).toContain("PatientsPage");

  expect(fetched).not.toContain("en");
  await chooseLanguage(page, "en");
  await expect(page.getByRole("heading", { name: "Patients", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Today" })).toBeVisible({ timeout: 30000 });
  expect(fetched).toContain("en");
});
