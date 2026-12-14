import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Backlog task 17: Settings → Messages (sending settings, test message, message log). Fake sends, synthetic numbers.
async function openMessages(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Messages" }).click();
  await expect(page.getByRole("heading", { name: "Envoi de SMS et WhatsApp" })).toBeVisible();
}

test("the owner sets the sender name, WhatsApp number and budget", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await openMessages(page, state);
  const month = page.getByTestId("messaging-month");
  await expect(month).toContainText("Sans limite");
  await expect(month).toContainText("SMS 100 FCFA · WhatsApp 20 FCFA");

  const form = page.getByRole("form", { name: "Envoi de SMS et WhatsApp" });
  await form.getByLabel("Nom d'expéditeur SMS").fill("ESP@IR");
  await form.getByRole("button", { name: "Enregistrer" }).click();
  await expect(form.getByRole("alert")).toBeVisible();

  await form.getByLabel("Nom d'expéditeur SMS").fill("ESPOIR");
  await form.getByLabel("Numéro WhatsApp de la clinique").fill("+237 677 00 11 22");
  await form.getByLabel("Budget mensuel (FCFA)").fill("5000");
  await form.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Modifications enregistrées." })).toBeVisible();
  expect(state.rpcCalls.filter((c) => c.name === "save_messaging_settings").at(-1)!.body).toMatchObject({
    p_organization_id: ORG_ID, p_row_version: 0, p_sms_sender_name: "ESPOIR", p_whatsapp_sender: "+237 677 00 11 22",
    p_monthly_budget_minor: 5000,
  });
  await expect(month).toContainText("5 000 FCFA");
  await expect(page.getByLabel("Numéro WhatsApp de la clinique")).toHaveValue("+237677001122");
});

test("a test message is sent, logged with a hidden number, and stops when the budget is used up", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.messaging = { sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: 150, row_version: 1, spent_minor: 0, log: [] };
  await openMessages(page, state);

  const test = page.getByRole("form", { name: "Envoyer un message de test" });
  await test.getByLabel("Canal").selectOption("sms");
  await test.getByLabel("Numéro de téléphone").fill("+237 677 00 11 22");
  await test.getByRole("button", { name: "Envoyer le test" }).click();
  await expect(page.getByText("Message de test envoyé.")).toBeVisible();
  expect(state.functionCalls.at(-1)).toMatchObject({ name: "send-test-message",
    body: { organizationId: ORG_ID, channel: "sms", phone: "+237677001122" } });

  const log = page.getByTestId("message-log");
  await expect(log).toContainText("Message de test");
  await expect(log).toContainText("+2376******22");
  await expect(log).toContainText("Envoyé");
  await expect(log).toContainText("100 FCFA");
  await expect(log).not.toContainText("677001122");
  await expect(page.getByTestId("message-log-total")).toContainText("1 message(s) : 1 envoyé(s), 0 remis, 0 en échec · 100 FCFA");

  // 100 of 150 spent: a second SMS would go over the budget.
  await test.getByRole("button", { name: "Envoyer le test" }).click();
  await expect(page.getByText("Non envoyé : le budget de messages du mois est épuisé.")).toBeVisible();
  await expect(log).toContainText("Budget épuisé");

  await page.getByLabel("Canal").last().selectOption("whatsapp");
  await expect(page.getByText("Aucun message sur cette période.")).toBeVisible();
});

test("people who do not manage the clinic settings have no Messages tab", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["service.catalog.manage", "invoice.read"];
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.goto("/settings/messages");
  await expect(page.getByRole("heading", { name: "Envoi de SMS et WhatsApp" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Messages", exact: true })).toHaveCount(0);
});

test("backlog task 18: the owner switches automatic reminders on and off", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await openMessages(page, state);
  const auto = page.getByRole("checkbox", { name: /Envoyer les rappels automatiquement/ });
  await expect(auto).not.toBeChecked();
  await expect(page.getByText("Désactivé")).toBeVisible();
  await auto.check();
  await expect(page.getByText("Activé", { exact: true })).toBeVisible();
  await expect(auto).toBeChecked();
  expect(state.rpcCalls.filter((c) => c.name === "set_auto_reminders").at(-1)!.body).toMatchObject({ p_organization_id: ORG_ID, p_on: true });
  await auto.uncheck();
  await expect(page.getByText("Désactivé")).toBeVisible();
});
