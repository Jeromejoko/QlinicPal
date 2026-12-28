import { expect, type Locator, type Page } from "@playwright/test";

/** Opens a ticket's page from the board: every action that is not its one button is there (ADR 0012). */
export async function openTicket(page: Page, ticket: Locator) {
  await ticket.getByTestId("card-name").click();
  await expect(page.getByTestId("ticket-sheet")).toBeVisible();
}
/** Opens a ticket and presses one of its actions (/today/tickets/…). */
export async function ticketAction(page: Page, ticket: Locator, action: string) {
  await openTicket(page, ticket);
  await page.getByTestId(`ticket-${action}`).click();
}
