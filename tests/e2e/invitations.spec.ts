import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID } from "./mock-supabase";
import { openAdmin } from "./menu";

async function signIn(page: Page) {
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
}

test("an owner invites a staff member by email, then cancels another invitation", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await mockSupabase(page, state);
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Personnel", exact: true }).click();

  await page.getByRole("button", { name: "Ajouter un membre" }).click();
  const dialog = page.getByRole("dialog", { name: "Inviter un membre du personnel" });
  // Required details are checked before anything is sent.
  await dialog.getByRole("button", { name: "Envoyer l'invitation" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Saisissez une adresse e-mail valide.");
  expect(state.functionCalls).toHaveLength(0);

  await dialog.getByLabel("Adresse e-mail").fill("samuel@example.test");
  await dialog.getByLabel("Nom complet").fill("Samuel Tchoua");
  await dialog.getByLabel("Fonction (facultatif)").fill("Infirmier chef");
  await dialog.getByLabel("Infirmier").check();
  await dialog.getByRole("button", { name: "Envoyer l'invitation" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByRole("status").filter({ hasText: "Invitation envoyée à samuel@example.test" })).toBeVisible();
  const samuel = page.getByRole("row", { name: /Samuel Tchoua/ });
  await expect(samuel).toContainText("Invité");
  await expect(samuel).toContainText("Infirmier chef");

  // Sent to the server function with the person's own token, never a service key.
  const call = state.functionCalls[0]!;
  expect(call.body).toMatchObject({
    organization_id: ORG_ID, email: "samuel@example.test", full_name: "Samuel Tchoua",
    role_keys: ["nurse"], job_title: "Infirmier chef",
  });
  expect(String(call.body.redirect_to)).toMatch(/\/welcome$/);
  expect(call.authorization).toMatch(/^Bearer /);

  // A refusal is shown in the person's language.
  state.failNextInvite = "ALREADY_INVITED";
  await page.getByRole("button", { name: "Ajouter un membre" }).click();
  const again = page.getByRole("dialog", { name: "Inviter un membre du personnel" });
  await again.getByLabel("Adresse e-mail").fill("samuel@example.test");
  await again.getByLabel("Nom complet").fill("Samuel Tchoua");
  await again.getByLabel("Infirmier").check();
  await again.getByRole("button", { name: "Envoyer l'invitation" }).click();
  await expect(again.getByRole("alert")).toHaveText("Cette personne a déjà été invitée.");
  await again.getByRole("button", { name: "Annuler" }).click();

  // Cancel the invitation (after confirming).
  page.once("dialog", (confirm) => void confirm.accept());
  await samuel.getByRole("button", { name: "Annuler l'invitation" }).click();
  await expect(samuel).toBeHidden();
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({ name: "set_member_status", body: { p_status: "removed" } });
});

test("an invited person accepts an invitation and lands in the clinic", async ({ page }) => {
  const state = freshState();
  state.invitations = [{ id: "m-inv", clinic: "Clinique Espoir", roles: ["nurse", "cashier"] }];
  await mockSupabase(page, state);
  await signIn(page);

  await expect(page.getByRole("heading", { name: "Vos invitations" })).toBeVisible();
  const card = page.getByRole("region", { name: "Clinique Espoir" });
  await expect(card).toContainText("Caissier");
  await expect(card).toContainText("Infirmier");
  await card.getByRole("button", { name: "Accepter" }).click();

  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({ name: "respond_to_invitation", body: { p_membership_id: "m-inv", p_accept: true } });
});

test("a new staff member chooses a password from the invitation link", async ({ page }) => {
  const state = freshState();
  state.invitations = [{ id: "m-inv", clinic: "Clinique Espoir", roles: ["doctor"] }];
  await mockSupabase(page, state);
  await signIn(page); // stands in for the session the email link creates
  await expect(page.getByRole("heading", { name: "Vos invitations" })).toBeVisible(); // signed in before moving on
  await page.goto("/welcome");
  await expect(page.getByRole("heading", { name: "Bienvenue Aline Mbarga" })).toBeVisible();
  const password = page.getByLabel("Nouveau mot de passe");
  const repeat = page.getByLabel("Confirmez le mot de passe");
  await password.fill("short");
  await repeat.fill("short");
  await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
  await expect(page.getByRole("alert")).toHaveText("Le mot de passe doit comporter au moins 8 caractères.");
  // The password is typed twice, and can be shown to check it.
  await password.fill("a-good-long-password");
  await repeat.fill("a-good-long-pasword");
  await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
  await expect(page.getByRole("alert")).toHaveText("Les deux mots de passe ne sont pas identiques.");
  await expect(repeat).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Afficher" }).nth(1).click();
  await expect(repeat).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Masquer" }).click();
  await expect(repeat).toHaveAttribute("type", "password");
  await repeat.fill("a-good-long-password");
  await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
  await expect(page.getByRole("heading", { name: "Vos invitations" })).toBeVisible();
  expect(state.passwordSet).toBe("a-good-long-password");
});

test("a suspended person sees why they cannot enter", async ({ page }) => {
  const state = freshState();
  state.suspended = true;
  await mockSupabase(page, state);
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Accès suspendu" })).toBeVisible();
});
