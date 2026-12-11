import { expect, test } from "@playwright/test";
import { freshState, mockSupabase } from "./mock-supabase";
import { openAdmin } from "./menu";

/* TD-016: an answer the app cannot explain is reported, cleaned. docs/feature-specs/td-016-error-monitoring.md */

test("an unexpected server answer is reported without names, emails or numbers", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paramètres" })).toBeVisible();

  state.failNextSettings = 'value "Clinique Ngono" for aline@example.test 677123456 is not allowed';
  await page.getByLabel("Nom de la clinique").fill("Clinique Ngono");
  await page.locator("form").first().getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("alert")).toBeVisible();

  await expect.poll(() => state.rpcCalls.filter((c) => c.name === "report_client_error").length).toBe(1);
  const sent = state.rpcCalls.find((c) => c.name === "report_client_error")!.body;
  expect(sent).toMatchObject({
    p_kind: "unexpected_answer",
    p_message: 'value "…" for [email] # is not allowed',
    p_route: "/settings",
    p_app_version: expect.stringMatching(/^[a-z0-9]{1,7}$/) as unknown,
    p_browser: expect.stringMatching(/^Chrome \d+$/) as unknown,
  });
  expect(JSON.stringify(sent)).not.toMatch(/Ngono|aline|677123456/);
});
