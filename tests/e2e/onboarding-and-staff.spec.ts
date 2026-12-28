import { expect, test } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID } from "./mock-supabase";

test("a new owner creates their clinic, then manages staff roles", async ({ page }) => {
  const state = freshState();
  await mockSupabase(page, state);

  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();

  // No clinic yet: the person is asked to create one. Only the name is asked; the web name, first site, site code and
  // language are made from it (and the screen language), and can be changed later in Settings.
  await expect(page.getByRole("heading", { name: "Créer votre clinique" })).toBeVisible();
  await expect(page.getByLabel("Nom web")).toHaveCount(0);
  await expect(page.getByLabel("Code du site")).toHaveCount(0);
  await expect(page.getByLabel("Langue de la clinique")).toHaveCount(0);
  await page.getByLabel("Nom de la clinique").fill("Clinique Espoir");
  await page.getByRole("button", { name: "Créer la clinique" }).click();

  // The clinic is created through the database command, with a request key; the owner goes on to add staff.
  await expect(page.getByRole("button", { name: "Ajouter un membre" })).toBeVisible();
  const create = state.rpcCalls.find((c) => c.name === "create_organization");
  expect(create?.body).toMatchObject({
    p_name: "Clinique Espoir", p_slug: "clinique-espoir", p_facility_name: "Clinique Espoir", p_facility_code: "ESP", p_locale: "fr-CM",
  });
  expect(String(create?.body.p_idempotency_key)).toMatch(/^[0-9a-f-]{36}$/);

  // Staff list in the approved design.
  await expect(page.getByText("Sites", { exact: true }).locator("..")).toContainText("1");
  const grace = page.getByRole("row", { name: /Grâce Fotso/ });
  await expect(grace).toContainText("Réceptionniste");
  await expect(grace).toContainText("Actif");
  await expect(page.getByRole("row", { name: /Aline Mbarga/ })).toContainText("(vous)");

  // Give Grâce the cashier role too.
  await grace.getByRole("button", { name: "Modifier les rôles" }).click();
  const dialog = page.getByRole("dialog", { name: "Rôles de Grâce Fotso" });
  await dialog.getByLabel("Caissier").check();
  // The owner can also let any staff member approve discounts, on top of their job.
  await expect(dialog.getByText("approuve les remises au-delà de la limite")).toBeVisible();
  await dialog.getByLabel("Approbation des remises").check();
  await expect(dialog.getByText("approuve les factures annulées, les remboursements")).toBeVisible();
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog).toBeHidden();
  await expect(grace).toContainText("Caissier");
  await expect(grace).toContainText("Approbation des remises");
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({
    name: "set_member_roles",
    body: { p_organization_id: ORG_ID, p_membership_id: "m-grace", p_role_keys: ["receptionist", "cashier", "discount_approver"] },
  });

  // A refusal from the database is shown in the person's language.
  state.failNextRoleChange = "LAST_OWNER";
  await page.getByRole("row", { name: /Aline Mbarga/ }).getByRole("button", { name: "Modifier les rôles" }).click();
  const ownDialog = page.getByRole("dialog", { name: "Rôles de Aline Mbarga" });
  await ownDialog.getByLabel("Propriétaire").uncheck();
  await ownDialog.getByLabel("Médecin").check();
  await ownDialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(ownDialog.getByRole("alert")).toHaveText("La clinique doit garder au moins un propriétaire actif.");
  await ownDialog.getByRole("button", { name: "Annuler" }).click();

  // Suspend Grâce (after confirming).
  page.once("dialog", (confirm) => void confirm.accept());
  await grace.getByRole("button", { name: "Suspendre" }).click();
  await expect(grace).toContainText("Suspendu");
  await expect(grace.getByRole("button", { name: "Réactiver" })).toBeVisible();
});

test("people land on the dashboard; on a phone the menu is one compact row", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["clinic.settings.manage", "staff.manage", "queue.manage"];
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("group", { name: "Clinique" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Aujourd'hui", exact: true })).toHaveAttribute("aria-current", "page");

  // On a phone the menu is one compact row, so the page itself starts on the first screen.
  await page.setViewportSize({ width: 390, height: 844 });
  const heading = await page.getByRole("heading", { name: "Aujourd'hui", level: 1 }).boundingBox();
  expect(heading && heading.y + heading.height).toBeLessThan(844);
});

test("a web name already used by another clinic gets a number, without asking", async ({ page }) => {
  const state = freshState();
  state.takenSlugs = ["clinique-espoir"];
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await page.getByLabel("Nom de la clinique").fill("Clinique Espoir");
  await page.getByRole("button", { name: "Créer la clinique" }).click();
  await expect(page.getByRole("button", { name: "Ajouter un membre" })).toBeVisible();
  const slugs = state.rpcCalls.filter((c) => c.name === "create_organization").map((c) => String(c.body.p_slug));
  expect(slugs[0]).toBe("clinique-espoir");
  expect(slugs.at(-1)).toMatch(/^clinique-espoir-\d{4}$/);
});

test("TD-201: before the error texts arrive, a refusal shows the generic message, then its own text", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await mockSupabase(page, state);
  // The error texts are held back until released.
  let release = () => undefined as void;
  const held = new Promise<void>((done) => { release = done; });
  await page.route(/\/assets\/errors\.fr-[\w-]+\.js$/, async (route) => { await held; await route.continue(); });
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
  await page.goto("/staff");
  state.failNextRoleChange = "LAST_OWNER";
  await page.getByRole("row", { name: /Aline Mbarga/ }).getByRole("button", { name: "Modifier les rôles" }).click();
  const dialog = page.getByRole("dialog", { name: "Rôles de Aline Mbarga" });
  await dialog.getByLabel("Propriétaire").uncheck();
  await dialog.getByLabel("Médecin").check();
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Une erreur est survenue. Veuillez réessayer.");
  release();
  await expect(dialog.getByRole("alert")).toHaveText("La clinique doit garder au moins un propriétaire actif.");
});
