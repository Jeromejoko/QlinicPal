import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// 10.06: what staff see when the connection drops, and that pressing again is safe. Synthetic data only.
async function signIn(page: Page, state: MockState) {
  state.hasClinic = true;
  state.permissions = ["queue.manage", "patient.read", "patient.create", "patient.update", "reports.operational.read"];
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}

test("losing the connection is said at once, and a screen that cannot be downloaded offers a reload", async ({ page, context }) => {
  const state = freshState();
  await signIn(page, state);
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  const banner = page.getByText("Pas de connexion Internet. Rien ne peut être enregistré avant son retour.", { exact: false });
  await expect(banner).toHaveCount(0);

  await context.setOffline(true);
  await expect(banner).toBeVisible();
  // The Patients screen was never opened, so it must be downloaded now, which fails.
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Cet écran n'a pas pu être téléchargé." })).toBeVisible();
  // The menu still works.
  await expect(page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true })).toBeVisible();

  await context.setOffline(false);
  await expect(banner).toHaveCount(0);
  await page.getByRole("button", { name: "Recharger la page" }).click();
  await expect(page.getByRole("heading", { name: "Patients", exact: true })).toBeVisible();
});

test("when the answer is lost, the person is told it may not be saved, and pressing again sends the same request", async ({ page }) => {
  const state = freshState();
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await page.getByLabel("Prénoms").fill("Hélène Synthia");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByRole("radio", { name: "Seul l'âge est connu" }).check();
  await page.getByLabel("Âge en années").fill("34");
  await page.getByLabel("Téléphone", { exact: true }).fill("699 00 00 01");

  // The first registration reaches the server, but its answer never comes back.
  const keys: unknown[] = [];
  await page.route("http://supabase.test/rest/v1/rpc/register_patient", async (route) => {
    keys.push((route.request().postDataJSON() as { p_idempotency_key: unknown }).p_idempotency_key);
    if (keys.length === 1) return route.abort("internetdisconnected");
    return route.fallback();
  });
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "La connexion a été perdue avant la réponse" })).toBeVisible();
  // What was typed is kept.
  await expect(page.getByLabel("Nom", { exact: true })).toHaveValue("Ngo Testa");

  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByTestId("patient-number")).toHaveText("ESP-000001");
  // Both presses carried the same request key, so the server records the patient once (tests/db/retry-safety.test.ts).
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});
