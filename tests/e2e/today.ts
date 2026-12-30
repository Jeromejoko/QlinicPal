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

export type UnpaidReason = "Urgent" | "Assurance" | "Payer plus tard" | "Autre";
/** ADR 0019: "Payment not received", then Continue unpaid with a reason. Without a reason, the one selected first is kept. */
export async function continueUnpaid(page: Page, reason?: UnpaidReason) {
  const sheet = page.getByTestId("check-in-sheet");
  await sheet.getByTestId("sheet-unpaid").click();
  if (reason) await sheet.getByLabel(reason, { exact: true }).check();
  await sheet.getByTestId("reason-confirm").click();
  await expect(sheet).toHaveCount(0);
}
/** ADR 0019: Take payment in cash, opening the register first; from the check-in sheet, or on a ticket already checked in. */
export async function takePayment(page: Page, amount: RegExp, from: "check-in" | "ticket" = "check-in") {
  const sheet = page.getByTestId("check-in-sheet");
  if (from === "check-in") await sheet.getByTestId("sheet-pay").click();
  await expect(sheet.getByTestId("register-closed")).toBeVisible();
  await sheet.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await sheet.getByRole("button", { name: "Ouvrir la caisse" }).click();
  await sheet.getByRole("button", { name: amount }).click();
}
