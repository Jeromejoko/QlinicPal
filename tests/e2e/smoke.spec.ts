import { expect, test } from "@playwright/test";
import { freshState, mockSupabase } from "./mock-supabase";

test("sign-in page loads in French and switches to English", async ({ page }) => {
  await mockSupabase(page, freshState());
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Bon retour parmi nous." })).toBeVisible();
  const languages = page.getByRole("group", { name: "Langue" });
  await expect(languages.getByRole("button", { name: "Français" })).toHaveAttribute("aria-pressed", "true");
  await languages.getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await expect(page.getByText("Sign in to your clinic workspace.")).toBeVisible();
  await expect(page.getByRole("group", { name: "Language" }).getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true");
});

test("wrong password shows a clear message", async ({ page }) => {
  await mockSupabase(page, freshState());
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("wrong-password");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("alert")).toHaveText("Adresse e-mail ou mot de passe incorrect.");
});
