import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// 11.03 part 3: reminders sent by hand from the clinic's WhatsApp, the call list, the owner's sending log.
// Synthetic patients and numbers only.
async function signIn(page: Page, state: MockState) {
  state.hasClinic = true;
  await mockSupabase(page, state);
  // The wa.me page itself is never opened for real in tests.
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ status: 200, body: "WhatsApp" }));
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const item = (id: string, o: Record<string, unknown>) => ({
  id, status: "scheduled", error_code: null, done_by: null, patient_id: "p-1", patient_number: "ESP-000001",
  family_name: "Ngo Testa", given_names: "Hélène Synthia", first_name: "Hélène", language: "fr", ...o,
});
const RECEPTION = ["patient.read", "patient.update", "visit.checkin", "appointment.manage"];

test("reception sends a due reminder on WhatsApp, in the patient's language, then undoes it", async ({ page }) => {
  const state = freshState();
  state.permissions = RECEPTION;
  state.toSend = { clinic_name: "Clinique Espoir", site_phone: "+237233000111", done: [], due: [
    item("n-1", { type: "appointment_day_before", channel: "whatsapp", target_at: "2027-03-16T13:30:00Z", phone: "+237677001122" }),
    item("n-2", { type: "appointment_confirmation", channel: "whatsapp", target_at: "2027-03-17T08:00:00Z", phone: "+237699112233",
      patient_id: "p-2", patient_number: "ESP-000002", family_name: "Mbarga", given_names: "Paul", first_name: "Paul", language: "en" }),
  ] };
  await signIn(page, state);
  await page.goto("/appointments");
  await page.getByRole("button", { name: /Rappels à envoyer/ }).click();
  await expect(page.getByRole("button", { name: /Rappels à envoyer/ })).toContainText("2");

  const cards = page.getByTestId("reminder-to-send");
  await expect(cards).toHaveCount(2);
  // The staff see the full name; the message uses the first name, in the patient's language, in the clinic's voice.
  await expect(cards.nth(0)).toContainText("NGO TESTA Hélène Synthia");
  await expect(cards.nth(0).getByLabel("Message")).toHaveText(
    "Bonjour, ici Clinique Espoir. Rappel : Hélène a rendez-vous le mardi 16 mars à 14:30. Questions : appelez le +237 233 00 01 11.");
  await expect(cards.nth(1).getByLabel("Message")).toHaveText(
    "Hello, this is Clinique Espoir. The appointment for Paul is booked for Wednesday 17 March at 09:00. To change it, call +237 233 00 01 11.");
  const send = cards.nth(0).getByRole("link", { name: "Envoyer sur WhatsApp" });
  await expect(send).toHaveAttribute("href", /^https:\/\/wa\.me\/237677001122\?text=Bonjour%2C%20ici%20Clinique%20Espoir/);

  const popup = page.waitForEvent("popup");
  await send.click();
  await (await popup).close();
  await expect(cards).toHaveCount(1);
  expect(state.rpcCalls.filter((c) => c.name === "mark_message_sent").map((c) => c.body)).toEqual([
    expect.objectContaining({ p_notification_id: "n-1", p_outcome: "sent" })]);
  const done = page.getByTestId("reminders-done");
  await expect(done).toContainText("Envoyé par Aline Mbarga");

  await done.getByRole("button", { name: "Annuler" }).click();
  await expect(cards).toHaveCount(2);
  expect(state.rpcCalls.at(-1)).toMatchObject({ name: "undo_message_sent", body: { p_notification_id: "n-1" } });
});

test("the call list: called or no answer; a reminder done by someone else refreshes the list", async ({ page }) => {
  const state = freshState();
  state.permissions = RECEPTION;
  state.toSend = { clinic_name: "Clinique Espoir", site_phone: null, done: [], due: [
    item("n-3", { type: "appointment_day_before", channel: "call", target_at: "2027-03-16T13:30:00Z", phone: "+237699000123" }),
    item("n-4", { type: "follow_up_recall", channel: "call", target_at: "2027-04-19T23:00:00Z", phone: "+237699000124",
      family_name: "Mbarga", given_names: "Paul", first_name: "Paul" }),
  ] };
  await signIn(page, state);
  await page.goto("/appointments?view=reminders");

  await expect(page.getByText("Ce site n'a pas de numéro de téléphone")).toBeVisible();
  const calls = page.getByTestId("reminder-to-call");
  await expect(calls.nth(0)).toContainText("Rappel la veille");
  await expect(calls.nth(0).getByRole("link", { name: /Appeler/ })).toHaveAttribute("href", "tel:+237699000123");
  await expect(calls.nth(1)).toContainText("Rappel de suivi");
  await calls.nth(1).getByRole("button", { name: "Pas de réponse" }).click();
  await expect(page.getByTestId("reminders-done")).toContainText("Pas de réponse · Aline Mbarga");
  expect(state.rpcCalls.at(-1)).toMatchObject({ name: "mark_message_sent", body: { p_notification_id: "n-4", p_outcome: "no_answer" } });

  // Someone else called the first patient meanwhile.
  state.toSend.due = [];
  await calls.nth(0).getByRole("button", { name: "Appelé" }).click();
  await expect(page.getByText("Ce rappel a été modifié par quelqu'un d'autre")).toBeVisible();
  await expect(page.getByText("Aucun rappel à envoyer pour le moment.")).toBeVisible();
});

test("once reminders go out automatically, the Appointments page has no reminders tab (reception flow C)", async ({ page }) => {
  const state = freshState();
  state.permissions = RECEPTION;
  state.messaging = { sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: null, row_version: 1, spent_minor: 0, log: [],
    auto_send: true };
  state.toSend = { clinic_name: "Clinique Espoir", site_phone: null, done: [], due: [
    item("n-1", { type: "appointment_day_before", channel: "whatsapp", target_at: "2027-03-16T13:30:00Z", phone: "+237677001122" })] };
  await signIn(page, state);
  await page.goto("/appointments?view=reminders");
  await expect(page.getByRole("button", { name: /Suivis à planifier/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Rappels à envoyer/ })).toHaveCount(0);
  await expect(page.getByTestId("reminder-to-send")).toHaveCount(0);
});

test("doctors without appointment rights see no reminders tab", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read", "visit.assign"];
  await signIn(page, state);
  await page.goto("/appointments?view=reminders");
  await expect(page.getByRole("button", { name: "Calendrier" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Rappels à envoyer/ })).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name.includes("message"))).toBe(false);
});

test("the owner reads the sending log: counts, no delivery rate yet, failures in words", async ({ page }) => {
  const state = freshState();
  state.messageLog = { today: { whatsapp: 4, called: 2, failed: 1, missed: 1, waiting: 3 },
    month: { manual: 37, platform: 0, clinic: 0, called: 9, failed: 2 }, delivery_rate: null,
    failures: [{ id: "n-9", type: "follow_up_recall", channel: "call", at: "2027-03-16T09:15:00Z", error_code: "no_answer", timezone: "Africa/Douala" }] };
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();

  const log = page.getByTestId("message-log");
  await expect(page.getByRole("heading", { name: "Journal d'envoi" })).toBeVisible();
  await expect(log.getByRole("region", { name: "Aujourd'hui" })).toContainText("WhatsApp envoyés4");
  await expect(log.getByRole("region", { name: "Ce mois-ci" })).toContainText("Envoyés par l'équipe37");
  await expect(log.getByRole("region", { name: "Ce mois-ci" })).toContainText("Taux de réception—");
  await expect(log.getByRole("region", { name: "Échecs récents" })).toContainText("Rappel de suivi · Pas de réponse à l'appel");
});
