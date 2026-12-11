import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

async function openSettings(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paramètres" })).toBeVisible();
}

test("an owner changes the clinic's name, language and currency", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await openSettings(page, state);

  const clinic = page.locator("form").first();
  await expect(page.getByLabel("Nom web")).toHaveValue("clinique-espoir");
  await page.getByLabel("Nom de la clinique").fill("Clinique Espoir Bonapriso");
  await page.getByLabel("Devise").selectOption("XOF");
  await page.getByLabel("Langue de la clinique").selectOption("en-CM");
  await clinic.getByRole("button", { name: "Enregistrer" }).click();

  // This person never chose a language themselves, so the app follows the clinic's new language.
  await expect(page.getByRole("status").filter({ hasText: "Changes saved." })).toBeVisible();
  expect(state.rpcCalls.at(-1)).toMatchObject({
    name: "update_clinic_profile",
    body: { p_organization_id: ORG_ID, p_row_version: 1, p_name: "Clinique Espoir Bonapriso", p_default_locale: "en-CM", p_default_currency: "XOF" },
  });
  await expect(page.getByTestId("shell-clinic")).toHaveText("Clinique Espoir Bonapriso");
  await expect(page.getByLabel("Clinic name")).toHaveValue("Clinique Espoir Bonapriso");
});

test("a save that conflicts with someone else's shows their version", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await openSettings(page, state);
  state.failNextSettings = "CONFLICT";
  await page.getByLabel("Nom de la clinique").fill("My version");
  await page.locator("form").first().getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("alert")).toContainText("Quelqu'un d'autre a enregistré ces paramètres en même temps.");
  await expect(page.getByLabel("Nom de la clinique")).toHaveValue("Saved by someone else");
});

test("an owner updates the site's code, time zone and contacts", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await openSettings(page, state);

  const code = page.getByLabel("Code du site");
  await expect(code).toHaveValue("ESP");
  await code.fill("esp2");
  await expect(code).toHaveValue("ESP2");
  await expect(page.getByText("Les nouveaux numéros ressembleront à ESP2-000124.")).toBeVisible();
  await page.getByLabel("Fuseau horaire").selectOption("Africa/Lagos");
  await page.getByLabel("Téléphone").fill("+237 699 00 00 00");
  await page.getByLabel("Adresse", { exact: true }).fill("Rue 1.234, Bonapriso, Douala");

  page.once("dialog", (confirm) => {
    expect(confirm.message()).toContain("de ESP en ESP2");
    void confirm.accept();
  });
  await page.locator("div.rounded-card").filter({ has: page.getByRole("heading", { name: "Site", exact: true }) })
    .getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Modifications enregistrées." })).toBeVisible();
  expect(state.rpcCalls.at(-1)).toMatchObject({
    name: "update_facility",
    body: { p_facility_id: "f-1", p_row_version: 1, p_code: "ESP2", p_timezone: "Africa/Lagos",
            p_phone: "+237 699 00 00 00", p_address: "Rue 1.234, Bonapriso, Douala", p_email: null },
  });
});

test("an owner adds and removes the clinic logo", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await openSettings(page, state);

  // Too big: refused before anything is sent.
  await page.getByLabel("Ajouter un logo").setInputFiles({ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(2 * 1024 * 1024) });
  await expect(page.getByRole("alert")).toHaveText("Utilisez une image PNG, JPEG ou WebP de 1 Mo maximum.");
  expect(state.uploads).toHaveLength(0);

  await page.getByLabel("Ajouter un logo").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.alloc(2000) });
  await expect(page.getByRole("img", { name: "Logo de Clinique Espoir" })).toBeVisible();
  // The private file is shown through a short-lived link, and the picture really loads.
  await expect.poll(() => page.getByRole("img", { name: "Logo de Clinique Espoir" })
    .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(state.uploads[0]).toMatch(new RegExp(`^org/${ORG_ID}/branding/logo-[0-9a-f-]+\\.png$`));
  expect(state.rpcCalls.at(-1)).toMatchObject({ name: "set_clinic_logo", body: { p_logo_path: state.uploads[0] } });

  await page.getByRole("button", { name: "Supprimer" }).click();
  await expect(page.getByText("Aucun logo")).toBeVisible();
  expect(state.removed).toEqual([state.uploads[0]]);
});

test("staff without the settings permission do not see Settings", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["staff.manage"];
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Paramètres", exact: true })).toHaveCount(0);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
});
