import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Backlog task 23: the read-only roles grid and the "Can / Can't" lines under each role. Synthetic data only.
async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  // Wait for the sign-in to finish before navigating, or a slow runner lands on /staff signed out.
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("a manager opens the roles grid from Staff and sees what each role can do", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await page.goto("/staff");
  await page.getByRole("link", { name: "Ce que chaque rôle peut faire" }).click();
  await expect(page).toHaveURL(/\/staff\/roles$/);
  await expect(page.getByRole("heading", { name: "Rôles", exact: true })).toBeVisible();

  const grid = page.getByTestId("roles-grid");
  // One row per area, one column per role.
  await expect(grid.getByRole("row")).toHaveCount(14);
  // UAT-50: the lab technician keeps the test list (tests, normal values, units); prices stay with Lab prices.
  await expect(grid.getByRole("row", { name: /Liste des examens/ })).toBeVisible();
  const dispense = grid.getByRole("row", { name: /Délivrer et vendre/ });
  await expect(dispense).toContainText("Oui");
  await expect(grid.getByRole("row", { name: /^Factures et paiements/ })).toContainText("Ventes au comptoir");
  await expect(grid.getByRole("row", { name: /^Messages aux patients/ })).toContainText("Rappels seulement");
  // The owner's clinical cells point to the footnote.
  await expect(page.getByText("Le propriétaire ne voit ni notes médicales")).toBeVisible();

  // A card per role, and the two add-on roles.
  await expect(page.getByTestId("role-pharmacist")).toContainText("Peut :");
  await expect(page.getByTestId("role-pharmacist")).toContainText("Ne peut pas :");
  await expect(page.getByTestId("role-discount_approver")).toBeVisible();
  await expect(page.getByTestId("role-refund_approver")).toBeVisible();
  // Read-only: nothing to save.
  await expect(page.getByRole("button", { name: "Enregistrer" })).toHaveCount(0);
});

test("the roles dialog shows Can and Can't under each role", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await page.goto("/staff");
  await page.getByRole("row", { name: /Grâce Fotso/ }).getByRole("button", { name: "Modifier les rôles" }).click();
  const dialog = page.getByRole("dialog", { name: "Rôles de Grâce Fotso" });
  const nurse = dialog.locator("#hint-nurse");
  await expect(nurse).toContainText("Peut : inscrire et accueillir");
  await expect(nurse).toContainText("Ne peut pas : rédiger consultations");
  await expect(dialog.getByLabel("Infirmier")).toHaveAttribute("aria-describedby", "hint-nurse");
});

test("people who do not manage staff cannot open the roles grid", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["patient.read", "visit.checkin"];
  await signIn(page, state);
  await page.goto("/staff/roles");
  await expect(page).toHaveURL(/\/today$/);
});
