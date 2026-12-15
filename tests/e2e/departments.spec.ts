import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

async function signIn(page: Page, state: MockState) {
  state.hasClinic = true;
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("an owner sets up departments: suggestion, own name, rename, archive and restore", async ({ page }) => {
  const state = freshState();
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await page.getByRole("link", { name: "Départements et spécialités" }).click();

  const departments = page.locator("div.rounded-card").filter({ has: page.getByRole("heading", { name: "Départements" }) });
  await expect(departments).toContainText("Aucun département pour l'instant.");

  // One click on a suggestion, then a name of the clinic's own.
  await departments.getByRole("button", { name: "+ Laboratoire" }).click();
  await expect(departments.getByRole("listitem").filter({ hasText: "Laboratoire" })).toBeVisible();
  await expect(departments.getByRole("button", { name: "+ Laboratoire" })).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({ name: "create_department", body: { p_organization_id: ORG_ID, p_facility_id: "f-1", p_name: "Laboratoire" } });

  await departments.getByLabel("Nouveau département").fill("Échographie");
  await departments.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(departments.getByRole("listitem").filter({ hasText: "Échographie" })).toBeVisible();

  // A duplicate is refused in the person's language.
  await departments.getByLabel("Nouveau département").fill("laboratoire");
  await departments.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(departments.getByRole("alert")).toHaveText("Ce nom est déjà utilisé. Choisissez-en un autre, ou restaurez celui qui est archivé.");

  await departments.getByRole("button", { name: "Renommer Échographie" }).click();
  await departments.getByLabel("Nouveau nom pour Échographie").fill("Imagerie");
  await departments.getByRole("button", { name: "Enregistrer" }).click();
  await expect(departments.getByRole("listitem").filter({ hasText: "Imagerie" })).toBeVisible();
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({ name: "update_department", body: { p_name: "Imagerie", p_archived: false, p_row_version: 1 } });

  await departments.getByRole("button", { name: "Archiver Imagerie" }).click();
  await departments.getByRole("button", { name: "Archivés (1)" }).click();
  await departments.getByRole("button", { name: "Restaurer Imagerie" }).click();
  await expect(departments.getByRole("button", { name: "Archiver Imagerie" })).toBeVisible();
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({ name: "update_department", body: { p_archived: false, p_row_version: 3 } });
});

test("an owner adds a specialty and gives it to a doctor from the Staff page", async ({ page }) => {
  const state = freshState();
  await signIn(page, state);
  await page.goto("/settings/departments");
  const specialties = page.locator("div.rounded-card").filter({ has: page.getByRole("heading", { name: "Spécialités" }) });
  await specialties.getByRole("button", { name: "+ Pédiatrie" }).click();
  await expect(specialties.getByRole("listitem").filter({ hasText: "Pédiatrie" })).toBeVisible();

  await openAdmin(page);

  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Personnel", exact: true }).click();
  const grace = page.getByRole("row", { name: /Grâce Fotso/ });
  await grace.getByRole("button", { name: "Modifier les rôles" }).click();
  const dialog = page.getByRole("dialog", { name: "Rôles de Grâce Fotso" });
  await dialog.getByLabel("Pédiatrie").check();
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog).toBeHidden();
  await expect(grace).toContainText("Pédiatrie");
  // Roles were not changed, so only the specialties command was sent.
  expect(state.rpcCalls.filter((c) => c.name !== "list_schedules").at(-1)).toMatchObject({ name: "set_member_specialties", body: { p_membership_id: "m-grace", p_specialty_ids: ["s-1"] } });
  expect(state.rpcCalls.some((c) => c.name === "set_member_roles")).toBe(false);
});
