import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Prototype plan PR 2 (ADR 0005): the menu in four groups, the clinic at the top, and a patient search in the header.
// Synthetic data only.
async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Tableau de bord" })).toBeVisible();
}

function as(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  return state;
}

test("the owner sees the menu in groups, in the order of a patient's journey, with the clinic at the top", async ({ page }) => {
  await signIn(page, as(["clinic.settings.manage", "staff.manage", "patient.read", "patient.create", "queue.manage",
    "appointment.manage", "invoice.read", "finance.reports.read", "stock.read", "lab.catalog.manage", "reports.operational.read",
    "clinical.write"]));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(page.getByTestId("shell-clinic")).toHaveText("Clinique Espoir");
  const groups = menu.getByRole("group");
  await expect(groups).toHaveCount(4);
  const linksOf = (name: string) => menu.getByRole("group", { name }).getByRole("link");
  await expect(linksOf("Parcours patient")).toHaveText(["Tableau de bord", "Rendez-vous", "Visites et file d'attente", "Patients", "Suivi chronique"]);
  await expect(linksOf("Soins annexes")).toHaveText(["Stock et pharmacie"]); // Laboratory is the lab's worklist
  await expect(linksOf("Finances")).toHaveText(["Finances"]);
  await expect(linksOf("Gestion")).toHaveText(["Rapports", "Personnel", "Paramètres"]);
  // The page you are on is marked.
  await expect(menu.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");

  await page.getByRole("combobox", { name: "Langue" }).selectOption("en");
  await expect(menu.getByRole("group", { name: "Clinical flow" }).getByRole("link", { name: "Visits & queue" })).toBeVisible();
});

test("a group with nothing for the role is not shown", async ({ page }) => {
  await signIn(page, as(["patient.read", "patient.create", "queue.manage", "appointment.manage", "invoice.read"]));
  const menu = page.getByRole("navigation", { name: "QlinicPal" });
  await expect(menu.getByRole("group", { name: "Soins annexes" })).toHaveCount(0);
  // A receptionist has no finance work: no Finance; Settings opens on the service price list, read-only.
  await expect(menu.getByRole("group", { name: "Finances" })).toHaveCount(0);
  await menu.getByRole("link", { name: "Paramètres" }).click();
  await expect(page).toHaveURL(/\/settings\/services$/);
  await expect(page.getByRole("navigation", { name: "Paramètres" }).getByRole("link")).toHaveText(["Services et tarifs"]);
});

test("the header search opens the patient list with the search filled in, and is not repeated on that list", async ({ page }) => {
  await signIn(page, as(["patient.read", "patient.create", "queue.manage"]));
  const quick = page.getByRole("searchbox", { name: "Recherche rapide de patient" });
  await quick.fill("ebode");
  await quick.press("Enter");
  await expect(page).toHaveURL(/\/patients\?q=ebode$/);
  await expect(page.getByRole("searchbox", { name: "Rechercher un patient" })).toHaveValue("ebode");
  await expect(quick).toHaveCount(0);
});

test("people who may not read patients have no header search", async ({ page }) => {
  await signIn(page, as(["lab.worklist.read"]));
  await expect(page.getByRole("searchbox", { name: "Recherche rapide de patient" })).toHaveCount(0);
});
