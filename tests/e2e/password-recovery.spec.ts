import { expect, test } from "@playwright/test";
import { freshState, mockSupabase } from "./mock-supabase";

test("a person who forgot their password asks for a reset link", async ({ page }) => {
  const state = freshState();
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Mot de passe oublié ?" }).click();
  await expect(page.getByRole("heading", { name: "Réinitialiser votre mot de passe" })).toBeVisible();
  await page.getByLabel("Adresse e-mail").fill("grace@example.test");
  await page.getByRole("button", { name: "Envoyer le lien" }).click();

  // The same answer whether or not the account exists.
  await expect(page.getByText("Si un compte existe pour grace@example.test")).toBeVisible();
  expect(state.resetRequestedFor).toBe("grace@example.test");
  expect(state.resetRedirect).toMatch(/\/reset-password$/);
  await page.getByRole("link", { name: "Retour à la connexion" }).click();
  await expect(page.getByRole("heading", { name: "Bon retour parmi nous." })).toBeVisible();
});

test("the reset link lets the person choose a new password", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await mockSupabase(page, state);
  // Signing in stands in for the session the reset link creates.
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();

  await page.goto("/reset-password");
  await expect(page.getByRole("heading", { name: "Choisissez un nouveau mot de passe" })).toBeVisible();
  await page.getByLabel("Nouveau mot de passe").fill("a-new-long-password");
  await page.getByLabel("Confirmez le mot de passe").fill("a-different-one");
  await page.getByRole("button", { name: "Enregistrer le mot de passe" }).click();
  await expect(page.getByRole("alert")).toHaveText("Les deux mots de passe ne sont pas identiques.");

  await page.getByLabel("Confirmez le mot de passe").fill("a-new-long-password");
  await page.getByRole("button", { name: "Enregistrer le mot de passe" }).click();
  await expect(page.getByRole("heading", { name: "Mot de passe modifié" })).toBeVisible();
  expect(state.passwordSet).toBe("a-new-long-password");
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
});

test("an expired reset link asks for a new one", async ({ page }) => {
  await mockSupabase(page, freshState());
  await page.goto("/reset-password#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
  await expect(page.getByRole("heading", { name: "Ce lien ne fonctionne plus" })).toBeVisible();
  await page.getByRole("link", { name: "Obtenir un nouveau lien" }).click();
  await expect(page.getByRole("heading", { name: "Réinitialiser votre mot de passe" })).toBeVisible();
});
