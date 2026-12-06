import { expect, test } from "@playwright/test";

test("app shell loads and switches language", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "QlinicPal" })).toBeVisible();
  await expect(page.getByText("Gestion de clinique pour l'Afrique")).toBeVisible();
  await page.getByRole("combobox").selectOption("en");
  await expect(page.getByText("Clinic management for Africa")).toBeVisible();
});
