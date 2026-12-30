import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, TOTP_CODE, type MockState } from "./mock-supabase";

/*
 * 01.05: second sign-in factor (optional since ADR 0004) and automatic sign-out.
 * docs/feature-specs/01.05-second-factor-idle-sign-out.md, docs/feature-specs/01.05-optional-second-factor.md
 */

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
}

const dashboard = (page: Page) => expect(page.getByTestId("name-menu")).toBeVisible();

test("by default the owner signs in with a password only: no authenticator app is asked for", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.aal = "aal1";
  await signIn(page, state);
  await dashboard(page);
  await expect(page.getByRole("heading", { name: "Protégez votre compte par un code" })).toHaveCount(0);
});

test("in a clinic that requires it, the owner sets up an authenticator app at the first sign-in, then confirms each sign-in with a code", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.aal = "aal1";
  state.org.require_second_factor = true;
  await signIn(page, state);

  await expect(page.getByRole("heading", { name: "Protégez votre compte par un code" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Code QR/ })).toBeVisible();
  await expect(page.getByTestId("totp-secret")).toHaveText("JBSWY3DPEHPK3PXP");
  const confirm = page.getByRole("button", { name: "Valider" });
  await expect(confirm).toBeDisabled();

  await page.getByLabel("Code à 6 chiffres").fill("000000");
  await confirm.click();
  await expect(page.getByRole("alert")).toContainText("Ce code n'est pas bon");
  await expect(page.getByTestId("name-menu")).toHaveCount(0);

  await page.getByLabel("Code à 6 chiffres").fill(TOTP_CODE);
  await confirm.click();
  await dashboard(page);
  expect(state.factors).toEqual([{ id: "factor-1", status: "verified" }]);

  // The next sign-in asks only for the code.
  state.aal = "aal1";
  await page.getByTestId("name-menu").click();
  await page.getByRole("button", { name: "Se déconnecter" }).click();
  // Settings has an "Adresse e-mail" box too: wait until the sign-in page is there.
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Saisissez votre code" })).toBeVisible();
  await expect(page.getByTestId("totp-secret")).toHaveCount(0);
  await page.getByLabel("Code à 6 chiffres").fill(TOTP_CODE);
  await page.getByRole("button", { name: "Valider" }).click();
  await dashboard(page);
});

test("an abandoned set-up is replaced by a fresh one", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.aal = "aal1";
  state.factors = [{ id: "factor-old", status: "unverified" }];
  state.org.require_second_factor = true;
  await signIn(page, state);
  await expect(page.getByTestId("totp-secret")).toBeVisible();
  expect(state.factors.map((f) => f.id)).not.toContain("factor-old");
});

test("staff without sensitive permissions are not asked for a code, even when the clinic requires it", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.aal = "aal1";
  state.org.require_second_factor = true;
  state.permissions = ["patient.read", "queue.manage", "clinical.read", "clinical.write"];
  await signIn(page, state);
  await dashboard(page);
});

test("after 15 minutes without activity the person is warned, then signed out", async ({ page }) => {
  await page.clock.install();
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await dashboard(page);

  await page.clock.fastForward("14:05");
  const warning = page.getByRole("alertdialog");
  await expect(warning).toContainText("Vous serez déconnecté dans");
  await warning.getByRole("button", { name: "Rester connecté" }).click();
  await expect(warning).toHaveCount(0);

  await page.clock.fastForward("10:00");
  await expect(warning).toHaveCount(0);
  await dashboard(page);

  await page.clock.fastForward("05:30");
  await expect(page.getByText("Vous avez été déconnecté après 15 minutes sans activité.")).toBeVisible();
  await expect(page.getByLabel("Mot de passe")).toBeVisible();
});

/** The session is renewed by itself, as it is about once an hour. Waits until the app holds the new one. */
async function renewSession(page: Page) {
  const renewed = page.waitForResponse((r) => r.url().includes("grant_type=refresh_token"));
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("-auth-token"))!;
    const session = JSON.parse(localStorage.getItem(key)!) as { expires_at: number };
    localStorage.setItem(key, JSON.stringify({ ...session, expires_at: Math.floor(Date.now() / 1000) + 5 }));
  });
  await page.clock.fastForward("00:31"); // Supabase looks every 30 seconds whether to renew
  await renewed;
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("-auth-token"))!;
    return (JSON.parse(localStorage.getItem(key)!) as { expires_at: number }).expires_at - Date.now() / 1000;
  })).toBeGreaterThan(600);
}

test("renewing the session does not count as activity: an unattended computer still signs out after 15 minutes", async ({ page }) => {
  await page.clock.install();
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await dashboard(page);

  await page.clock.fastForward("10:00");
  await renewSession(page);
  await page.clock.fastForward("03:40");
  await expect(page.getByRole("alertdialog")).toContainText("Vous serez déconnecté dans");
  await page.clock.fastForward("01:00");
  await expect(page.getByText("Vous avez été déconnecté après 15 minutes sans activité.")).toBeVisible();
});

test("without a connection, an unattended computer still signs out after 15 minutes", async ({ page }) => {
  await page.clock.install();
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await dashboard(page);

  await page.route("**/auth/v1/logout**", (route) => route.abort("internetdisconnected"));
  await page.clock.fastForward("15:05");
  await expect(page.getByText("Vous avez été déconnecté après 15 minutes sans activité.")).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.endsWith("-auth-token")))).toEqual([]);
});

test("anyone can turn the authenticator app on in My account; sign-in then asks for the code; it can be turned off", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.aal = "aal1";
  await signIn(page, state);
  await dashboard(page);

  await page.getByTestId("name-menu").click();
  await page.getByRole("link", { name: "Mon compte" }).click();
  await expect(page.getByRole("heading", { name: "Mon compte" })).toBeVisible();
  await expect(page.getByTestId("authenticator-status")).toHaveText("Désactivée : vous vous connectez avec votre mot de passe seulement.");
  expect(state.factors ?? []).toEqual([]); // nothing is set up before the person asks
  await page.getByRole("button", { name: "Activer" }).click();
  await expect(page.getByTestId("totp-secret")).toHaveText("JBSWY3DPEHPK3PXP");
  await page.getByLabel("Code à 6 chiffres").fill(TOTP_CODE);
  await page.getByRole("button", { name: "Valider" }).click();
  await expect(page.getByTestId("authenticator-status")).toHaveText("Activée : chaque connexion demande un code de votre application.");

  // The next sign-in asks for the code, though the clinic does not require it.
  state.aal = "aal1";
  await page.getByTestId("name-menu").click();
  await page.getByRole("button", { name: "Se déconnecter" }).click();
  // Settings has an "Adresse e-mail" box too: wait until the sign-in page is there.
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Saisissez votre code" })).toBeVisible();
  await page.getByLabel("Code à 6 chiffres").fill(TOTP_CODE);
  await page.getByRole("button", { name: "Valider" }).click();
  await dashboard(page);

  await page.goto("/account");
  await page.getByRole("button", { name: "Désactiver" }).click();
  await page.getByRole("button", { name: "La désactiver" }).click();
  await expect(page.getByTestId("authenticator-status")).toHaveText("Désactivée : vous vous connectez avec votre mot de passe seulement.");
  expect(state.factors).toEqual([]);
});

test("when the clinic requires it, an owner who has the app cannot turn it off", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.org.require_second_factor = true;
  state.factors = [{ id: "factor-1", status: "verified" }];
  await signIn(page, state);
  await dashboard(page); // signed in before moving on
  await page.goto("/account");
  await expect(page.getByText("Votre clinique l'exige pour votre rôle")).toBeVisible();
  await expect(page.getByRole("button", { name: "Désactiver" })).toHaveCount(0);
});

test("the owner can require the authenticator app for sensitive roles in Settings", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await dashboard(page);
  await page.goto("/settings");
  const box = page.getByLabel("Exiger l'application d'authentification pour les rôles sensibles");
  await expect(box).not.toBeChecked();
  await box.check();
  await box.locator("xpath=ancestor::form").getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Modifications enregistrées")).toBeVisible();
  expect(state.org.require_second_factor).toBe(true);
});
