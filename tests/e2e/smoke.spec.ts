import { expect, test } from "@playwright/test";
import { freshState, mockSupabase } from "./mock-supabase";

test("sign-in page loads in French and switches to English", async ({ page }) => {
  await mockSupabase(page, freshState());
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Connexion" })).toBeVisible();
  await page.getByLabel("Langue").selectOption("en");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("wrong password shows a clear message", async ({ page }) => {
  await mockSupabase(page, freshState());
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("wrong-password");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("alert")).toHaveText("Adresse e-mail ou mot de passe incorrect.");
});
