import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// 11.03 part 1: message consent and clinic message settings. Synthetic patients and numbers only.
async function signIn(page: Page, state: MockState) {
  state.hasClinic = true;
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const patient = { id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
  date_of_birth: "1990-02-03", dob_is_estimated: false, phone_primary: "+237699000001", created_at: new Date().toISOString(),
  status: "active", ids: [] };

test("registration asks for consent: the consent text names QlinicPal, the WhatsApp number comes from the phone", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read", "patient.create", "patient.update"];
  await signIn(page, state);
  await page.goto("/patients/new");

  const card = page.getByRole("heading", { name: "Messages au patient" }).locator("..");
  await expect(card.getByTestId("consent-text")).toContainText("J'accepte de recevoir de Clinique Espoir des rappels de rendez-vous sur WhatsApp. Ils sont envoyés par QlinicPal");

  await page.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await page.getByLabel("Prénoms").fill("Hélène Synthia");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByLabel("Téléphone", { exact: true }).fill("699 00 00 01");
  await page.getByRole("radio", { name: "Oui, il accepte" }).check();
  // D1: the main phone fills in the WhatsApp number.
  await expect(page.getByLabel("Numéro WhatsApp")).toHaveValue("699 00 00 01");
  await expect(page.getByLabel("Langue des messages")).toHaveValue("fr");

  // A landline is refused before anything is sent.
  await page.getByLabel("Numéro WhatsApp").fill("222 34 56 78");
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByText("Saisissez un numéro mobile camerounais")).toBeVisible();
  expect(state.rpcCalls.filter((c) => c.name === "register_patient")).toHaveLength(0);

  await page.getByLabel("Numéro WhatsApp").fill("677 00 11 22");
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByTestId("patient-number")).toHaveText("ESP-000001");
  expect(state.rpcCalls.map((c) => c.name).filter((n) => n !== "find_similar_patients"))
    .toEqual(["register_patient", "set_patient_message_consent"]);
  expect(state.rpcCalls.at(-1)!.body).toMatchObject({ p_organization_id: ORG_ID, p_patient_id: "p-1", p_row_version: 1,
    p_consent: "yes", p_channel: "whatsapp", p_whatsapp_phone: "+237677001122", p_language: "fr" });
  await expect(page.getByText("son choix pour les messages n'a pas été enregistré")).toHaveCount(0);

  await page.getByRole("link", { name: "Ouvrir le dossier" }).click();
  const section = page.getByTestId("message-consent");
  await expect(section).toContainText("Accepte · WhatsApp");
  await expect(section).toContainText("+237 677 00 11 22");
  await expect(section).toContainText("Enregistré le");
});

test("on the patient file: not asked yet, then no WhatsApp (call), then refused; the access log names the change", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read", "patient.update", "audit.read"];
  state.patients = [{ ...patient }];
  await signIn(page, state);
  await page.goto("/patients/p-1");

  const section = page.getByRole("heading", { name: "Messages au patient" }).locator("..").locator("..");
  await expect(page.getByTestId("message-consent")).toContainText("Pas encore demandé");
  await section.getByRole("button", { name: "Modifier" }).click();
  // On the file there is no "ask later": the person records an answer.
  await expect(page.getByRole("radio", { name: "Demander plus tard" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Oui, il accepte" }).check();
  await page.getByRole("radio", { name: "Pas de WhatsApp" }).check();
  await expect(page.getByText("L'accueil appellera le patient au lieu d'envoyer un message.")).toBeVisible();
  await page.getByLabel("Langue des messages").selectOption("en");
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByTestId("message-consent")).toContainText("Accepte · sans WhatsApp (appeler)");
  await expect(page.getByTestId("message-consent")).toContainText("English");
  const consentCalls = () => state.rpcCalls.filter((c) => c.name === "set_patient_message_consent");
  expect(consentCalls().at(-1)).toMatchObject({ name: "set_patient_message_consent",
    body: { p_row_version: 1, p_consent: "yes", p_channel: "none", p_whatsapp_phone: null, p_language: "en" } });
  await expect(page.getByText("a modifié l'accord pour les messages")).toBeVisible();

  await section.getByRole("button", { name: "Modifier" }).click();
  await page.getByRole("radio", { name: "Non", exact: true }).check();
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByTestId("message-consent")).toContainText("Ne veut pas de messages");
  expect(consentCalls().at(-1)!.body).toMatchObject({ p_row_version: 2, p_consent: "no", p_channel: null, p_whatsapp_phone: null });
});

test("an owner chooses the reminders and the evening time, and sees the sender", async ({ page }) => {
  const state = freshState();
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();

  const form = page.getByRole("heading", { name: "Messages aux patients" }).locator("..");
  await expect(form.getByRole("checkbox", { name: /Rappel 1 heure avant/ })).toBeChecked();
  await expect(form.getByLabel("Heure du rappel de la veille")).toHaveValue("18:00");
  await form.getByRole("checkbox", { name: /Rappel 1 heure avant/ }).uncheck();
  await form.getByLabel("Heure du rappel de la veille").selectOption("19:30");
  await form.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Modifications enregistrées." })).toBeVisible();
  expect(state.rpcCalls.at(-1)).toMatchObject({ name: "update_message_settings", body: { p_organization_id: ORG_ID,
    p_confirmation: true, p_day_before: true, p_hour_before: false, p_recall: true, p_evening_time: "19:30" } });
  await expect(form.getByLabel("Heure du rappel de la veille")).toHaveValue("19:30");
  await expect(form.getByRole("checkbox", { name: /Rappel 1 heure avant/ })).not.toBeChecked();

  // The QlinicPal number by default; "Contact us" writes to QlinicPal with the clinic's name in the subject.
  const sender = page.getByTestId("sender-section");
  await expect(sender).toContainText("QlinicPal pour Clinique Espoir");
  await expect(sender.getByRole("link", { name: "Nous contacter pour la mise en place" })).toHaveAttribute("href",
    `mailto:hello@qlinicpal.com?subject=${encodeURIComponent("Numéro WhatsApp propre pour Clinique Espoir")}`);
});

test("a clinic with its own WhatsApp number: the consent text and settings name the clinic only", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read", "patient.create", "patient.update", "clinic.settings.manage"];
  state.sender = { kind: "own", display_name: "Clinique Espoir Akwa", own_status: "active" };
  await signIn(page, state);
  await page.goto("/patients/new");
  const text = page.getByTestId("consent-text");
  await expect(text).toContainText("J'accepte de recevoir de Clinique Espoir Akwa des rappels de rendez-vous sur WhatsApp.");
  await expect(text).not.toContainText("QlinicPal");

  await page.goto("/settings");
  await expect(page.getByTestId("sender-section")).toContainText("Clinique Espoir Akwa (votre propre numéro WhatsApp)");
});

test("the patient file lists the planned reminders, the call list and why one was cancelled", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read", "patient.update"];
  state.patients = [{ ...patient }];
  const row = (id: string, type: string, channel: string, status: string, target: string, scheduled: string, reason: string | null = null) =>
    ({ id, type, channel, sender: channel === "whatsapp" ? "platform" : null, status, target_at: target, scheduled_at: scheduled,
       sent_at: null, cancelled_at: reason ? scheduled : null, cancel_reason: reason, timezone: "Africa/Douala", sent_by: null });
  state.notifications = { "p-1": [
    row("n-3", "follow_up_recall", "call", "scheduled", "2027-04-20T23:00:00Z", "2027-04-13T08:00:00Z"),
    row("n-2", "appointment_day_before", "whatsapp", "scheduled", "2027-03-13T08:00:00Z", "2027-03-12T17:00:00Z"),
    row("n-1", "appointment_hour_before", "whatsapp", "cancelled", "2027-03-11T08:00:00Z", "2027-03-11T07:00:00Z", "appointment_moved"),
  ] };
  await signIn(page, state);
  await page.goto("/patients/p-1");

  const list = page.getByTestId("patient-reminders");
  await expect(list.getByRole("heading", { name: "Rappels" })).toBeVisible();
  const items = list.getByRole("listitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Rappel de suivi");
  await expect(items.nth(0)).toContainText("Appeler le patient");
  await expect(items.nth(0)).toContainText("Prévu");
  await expect(items.nth(1)).toContainText("Rappel la veille");
  await expect(items.nth(1)).toContainText("WhatsApp");
  await expect(items.nth(1)).toContainText("18:00"); // clinic time
  await expect(items.nth(2)).toContainText("Rappel 1 heure avant");
  await expect(items.nth(2)).toContainText("Annulé");
  await expect(items.nth(2)).toContainText("rendez-vous déplacé");
  expect(state.rpcCalls.some((c) => c.name === "list_patient_notifications")).toBe(false); // read-only, not recorded
});

test("a patient with nothing planned shows an empty reminders list", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read"];
  state.patients = [{ ...patient }];
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("patient-reminders")).toContainText("Aucun rappel prévu.");
});

// Backlog task 20: News and campaigns, its own consent beside appointment reminders.
test("news and campaigns is a consent of its own; a STOP reply shows as the patient's choice", async ({ page }) => {
  const state = freshState();
  state.permissions = ["patient.read", "patient.update"];
  state.patients = [{ ...patient }];
  state.details["p-1"] = { messages: { consent: "yes", channel: "whatsapp", whatsapp_phone: "+237677001122", language: "fr",
    recorded_at: new Date().toISOString(), recorded_by: "Aline Mbarga", text_version: "v1" } };
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByRole("heading", { name: "Rappels de rendez-vous" })).toBeVisible();
  const news = page.getByTestId("news-consent");
  await expect(news.getByRole("heading", { name: "Actualités et campagnes" })).toBeVisible();
  await expect(news).toContainText("Pas encore demandé");

  await news.getByRole("button", { name: "Le patient accepte les actualités" }).click();
  await expect(news).toContainText("Accepte les actualités");
  await expect(page.getByTestId("message-consent")).toContainText("Accepte · WhatsApp"); // reminders unchanged
  expect(state.rpcCalls.find((c) => c.name === "set_patient_news_consent")?.body).toMatchObject({
    p_organization_id: ORG_ID, p_patient_id: "p-1", p_row_version: 1, p_consent: "yes" });

  // After a STOP reply.
  state.details["p-1"].news = { consent: "no", recorded_at: new Date().toISOString(), recorded_by: null, source: "stop_reply" };
  await page.reload();
  await expect(page.getByTestId("news-consent")).toContainText("Le patient a répondu STOP le");
});
