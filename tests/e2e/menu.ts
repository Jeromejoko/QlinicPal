import type { Page } from "@playwright/test";

/** Opens the Admin group of the menu (Staff, Reports, Settings) when it is closed (UX restructure PR 5). */
export async function openAdmin(page: Page) {
  const toggle = page.getByRole("navigation", { name: "QlinicPal" }).getByRole("button", { name: "Administration" });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
}
