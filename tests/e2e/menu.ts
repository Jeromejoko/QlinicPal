import type { Page } from "@playwright/test";

/** Changes the app's language: it is under the person's name (screen standard, phase 5). */
export async function chooseLanguage(page: Page, locale: "fr" | "en") {
  await page.getByTestId("name-menu").click();
  await page.getByRole("combobox", { name: /^(Langue|Language)$/ }).selectOption(locale);
  await page.keyboard.press("Escape");
}
