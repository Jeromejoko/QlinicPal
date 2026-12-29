import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 6 (docs/feature-specs/uat-batch6-patient-record.md): the patient record and messages. Synthetic patients only.
const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "patient.read", "patient.create", "patient.update",
  "patient.merge", "audit.read", "visit.checkin"];
const NURSE = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "triage.record",
  "clinical.read", "clinical.write", "clinical.sign"];
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "patient.message"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = ["p-1", "p-2", "p-3"].map((id, i) => ({
    id, patient_number: `ESP-00000${i + 1}`, family_name: ["Ngo Testa", "Fotso", "Mbarga"][i]!, given_names: ["Hélène", "Jean", "Paul"][i]!,
    sex: i === 0 ? "female" : "male", date_of_birth: "1985-04-02", dob_is_estimated: false, phone_primary: `+23769900000${i + 1}`,
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}

const details = (page: Page) => page.getByTestId("patient-links").getByRole("link", { name: "Informations personnelles" });
const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return b.y + b.height / 2; };

test("UAT-32, 33: one question on the record, then Send message to that patient: count first, warning, and the message is listed", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await details(page).click();
  const messages = page.getByTestId("patient-messages");
  await expect(messages.getByTestId("messaging-status")).toHaveText("Pas encore demandé");
  await expect(messages).toContainText("Aucun message pour l'instant");

  // Not asked: nothing can be sent yet.
  await messages.getByTestId("send-message").click();
  await messages.getByLabel("Message", { exact: true }).fill("Journée de dépistage samedi.");
  await expect(messages.getByTestId("send-warning")).toContainText("N'écrivez jamais de résultats, de diagnostics");
  await messages.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  await expect(messages.getByTestId("news-estimate")).toContainText("Ce patient n'a pas accepté les messages");
  await expect(messages.getByRole("button", { name: /Envoyer à/ })).toHaveCount(0);
  await messages.getByRole("button", { name: "Annuler" }).click();

  // One question, one answer for reminders and clinic messages.
  await messages.getByRole("button", { name: "Demander au patient" }).click();
  await expect(messages.getByText("La clinique peut-elle vous envoyer des messages ?")).toBeVisible();
  await expect(messages.getByTestId("consent-text")).toContainText("rappels de rendez-vous et nouvelles de la clinique");
  await expect(messages.getByTestId("consent-text")).toContainText("jamais de résultats, de diagnostics");
  await messages.getByRole("radio", { name: "Oui, il accepte" }).check();
  await messages.getByRole("radio", { name: "Pas de WhatsApp" }).check();
  await messages.getByRole("button", { name: "Enregistrer" }).click();
  await expect(messages.getByTestId("messaging-status")).toHaveText("Accepte · sans WhatsApp (appeler)");
  expect(state.rpcCalls.filter((c) => c.name === "set_patient_messaging")).toHaveLength(1);

  await messages.getByTestId("send-message").click();
  await messages.getByLabel("Message", { exact: true }).fill("Journée de dépistage samedi.");
  await messages.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  await expect(messages.getByTestId("news-estimate")).toContainText("Partira à 1 patients : 0 par WhatsApp, 1 par SMS.");
  await expect(messages.getByTestId("news-estimate")).toContainText("Coût estimé : 100 FCFA");
  await messages.getByRole("button", { name: "Envoyer à 1 patients" }).click();
  const sent = messages.getByTestId("patient-message");
  await expect(sent).toHaveCount(1);
  // Only once the message is listed: right after the click, the request may not have left yet.
  expect(state.rpcCalls.find((c) => c.name === "send_news")?.body).toMatchObject({ p_filter: { patient_id: "p-1" }, p_expected_recipients: 1 });
  await expect(sent).toContainText("Message de la clinique");
  await expect(sent).toContainText("Journée de dépistage samedi.");
  await expect(sent).toContainText("En attente d'envoi");
  // No word "News" left on the screen.
  await expect(page.getByRole("main")).not.toContainText(/News|Actualités/);
});

test("UAT-33: a patient who agreed to reminders only is asked again; reception records the answer", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.details["p-2"] = { messages: { consent: "yes", channel: "none", whatsapp_phone: null, language: "fr",
    recorded_at: new Date(2026, 0, 3).toISOString(), recorded_by: "Aline Mbarga" } };
  await signIn(page, state);
  await page.goto("/patients/p-2?tab=details");
  const messages = page.getByTestId("patient-messages");
  await expect(messages.getByTestId("messaging-status")).toHaveText("A accepté les rappels seulement · redemander");
  await messages.getByRole("button", { name: "Demander au patient" }).click();
  await messages.getByRole("radio", { name: "Non", exact: true }).check();
  await messages.getByRole("button", { name: "Enregistrer" }).click();
  await expect(messages.getByTestId("messaging-status")).toHaveText("Ne veut pas de messages");
  expect(state.rpcCalls.find((c) => c.name === "set_patient_messaging")?.body).toMatchObject({ p_consent: "no" });
});

test("UAT-34: every section is one row (title, status, action), an empty one takes one line, on a laptop and at 375 px", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/patients/p-3?tab=details");
    const head = page.getByTestId("section-head").filter({ has: page.getByRole("heading", { name: "Personnes à prévenir" }) });
    const contacts = head.locator("..");
    await expect(head.getByTestId("section-status")).toHaveText("Aucune personne à prévenir enregistrée.");
    const title = head.getByRole("heading", { name: "Personnes à prévenir" });
    const edit = head.getByRole("button", { name: "Modifier" });
    // Title left, action right, the status between them; an empty section is that row alone.
    expect((await edit.boundingBox())!.x).toBeGreaterThan((await title.boundingBox())!.x);
    const box = (await contacts.boundingBox())!;
    expect(box.height).toBeLessThan(width === 375 ? 140 : 90);
    if (width === 1280) expect(Math.abs((await middle(edit)) - (await middle(title)))).toBeLessThan(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test("UAT-35: allergies come first, not asked in red with both actions on the right; once added, they show on every part of the file", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  state.clinical["p-1"] = { vitals: [], items: [], no_known_allergies: null };
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=medical");
  const card = page.getByTestId("clinical-card");
  const allergies = card.getByTestId("allergies");
  // The first part of the medical information.
  await expect(card.locator("section").first()).toHaveAttribute("data-testid", "allergies");
  const notAsked = allergies.getByTestId("allergies-not-asked");
  await expect(notAsked).toHaveText("Pas encore demandé");
  await expect(notAsked).toHaveClass(/text-danger/);
  const nka = allergies.getByRole("button", { name: "Aucune allergie connue" });
  const add = allergies.getByRole("button", { name: "Ajouter une allergie" });
  for (const b of [nka, add]) {
    expect(Math.abs((await middle(b)) - (await middle(notAsked)))).toBeLessThan(6);
    expect((await b.boundingBox())!.x).toBeGreaterThan((await notAsked.boundingBox())!.x);
  }
  await expect(page.getByTestId("allergy-banner")).toHaveCount(0);

  await add.click();
  const form = allergies.getByRole("form", { name: "Ajouter une allergie" });
  await form.getByLabel("Allergique à").fill("Pénicilline");
  await form.getByLabel("Gravité").selectOption("severe");
  await form.getByRole("button", { name: "Ajouter" }).click();
  await expect(allergies.getByTestId("item-allergy")).toContainText("Pénicilline");
  const banner = page.getByTestId("allergy-banner");
  await expect(banner).toHaveText("Allergies : Pénicilline (Grave)");
  await page.goto("/patients/p-1?tab=details");
  await expect(banner).toBeVisible();
  // On the page itself they are beside the visits, in red.
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("side-allergies")).toContainText("Pénicilline (Grave)");
  await expect(banner).toHaveCount(0);
});

test("the allergies could not be loaded: every part of the file says so instead of showing nothing", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.route("**/rest/v1/rpc/get_patient_clinical", (route) => route.abort());
  await page.goto("/patients/p-1");
  const unknown = page.getByTestId("allergies-unknown");
  await expect(unknown).toContainText("Les allergies n'ont pas pu être chargées");
  await details(page).click();
  await expect(unknown).toBeVisible();
});

test("a message sent again after a lost connection is the same send, never a second one", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await details(page).click();
  const messages = page.getByTestId("patient-messages");
  await messages.getByRole("button", { name: "Demander au patient" }).click();
  await messages.getByRole("radio", { name: "Oui, il accepte" }).check();
  await messages.getByRole("radio", { name: "Pas de WhatsApp" }).check();
  await messages.getByRole("button", { name: "Enregistrer" }).click();
  await expect(messages.getByTestId("messaging-status")).toHaveText("Accepte · sans WhatsApp (appeler)");

  const keys: string[] = [];
  await page.route("**/rest/v1/rpc/send_news", (route) => {
    keys.push((route.request().postDataJSON() as { p_idempotency_key: string }).p_idempotency_key);
    return keys.length === 1 ? route.abort() : route.fallback();
  });
  await messages.getByTestId("send-message").click();
  await messages.getByLabel("Message", { exact: true }).fill("Journée de dépistage samedi.");
  await messages.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  await messages.getByRole("button", { name: "Envoyer à 1 patients" }).click();
  await expect(messages.getByRole("alert")).toContainText("La connexion a été perdue");
  await messages.getByRole("button", { name: "Envoyer à 1 patients" }).click();
  await expect(messages.getByTestId("patient-message")).toHaveCount(1);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test("UAT-35: reception sees no medical information and no allergy line", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.clinical["p-1"] = { vitals: [], no_known_allergies: null,
    items: [{ id: "i-1", kind: "allergy", label: "Pénicilline", detail: null, year: null, status: null, allergy_type: "drug", severity: "severe", row_version: 1 }] };
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("allergy-banner")).toHaveCount(0);
  await expect(page.getByTestId("clinical-card")).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "get_patient_clinical")).toBe(false);
});

test("UAT-36: Access history and Merge are in ⋯ for the owner; the receptionist has no history; opening is still recorded", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  state.access = [{ occurred_at: new Date(CLINIC_MORNING_MS).toISOString(), actor_name: "Paul Fictif", action: "patient.open" }];
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("access-history")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: "Fusionner avec un autre dossier de la même personne" })).toHaveCount(0);
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Fusionner avec un autre dossier de la même personne" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Qui a ouvert ce dossier" }).click();
  const history = page.getByTestId("access-history");
  await expect(history).toContainText("Paul Fictif");
  // At the top of the record, above the visits.
  expect((await history.boundingBox())!.y).toBeLessThan((await page.getByTestId("visit-history").boundingBox())!.y);
  await history.getByRole("button", { name: "Fermer" }).click();
  await expect(history).toHaveCount(0);
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByRole("menuitem", { name: "Fusionner avec un autre dossier de la même personne" }).click();
  await expect(page).toHaveURL(/\/patients\/merge\?a=p-1$/);
  expect(state.rpcCalls.filter((c) => c.name === "open_patient_record").length).toBeGreaterThanOrEqual(1);
});

test("UAT-36: the receptionist's ⋯ has no access history and no merge", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Qui a ouvert ce dossier" })).toHaveCount(0);
  const menu = page.getByRole("button", { name: "Plus d'actions" });
  if (await menu.count()) {
    await menu.click();
    await expect(page.getByRole("menuitem", { name: "Qui a ouvert ce dossier" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: /Fusionner/ })).toHaveCount(0);
  }
  expect(state.rpcCalls.some((c) => c.name === "list_patient_access")).toBe(false);
});

test("UAT-37: the page holds the visits and what stands beside them; Personal details holds the rest", async ({ page }) => {
  const state = freshState();
  seed(state, [...NURSE, "appointment.manage", "patient.documents.read"]);
  state.clinical["p-1"] = { vitals: [], items: [], no_known_allergies: null };
  await signIn(page, state);
  await page.goto("/patients/p-1");
  const main = page.getByRole("main");
  await expect(page.getByTestId("visit-history")).toBeVisible();
  await expect(page.getByTestId("side-allergies")).toContainText("Pas encore demandé");
  await expect(page.getByTestId("side-medicines")).toContainText("Aucun en ce moment");
  await expect(page.getByTestId("side-appointment")).toContainText("Aucun prévu");
  for (const gone of ["Identité", "Coordonnées", "Personnes à prévenir", "Assurance", "Messages au patient"]) {
    await expect(main.getByRole("heading", { name: gone, exact: true })).toHaveCount(0);
  }
  await details(page).click();
  await expect(page).toHaveURL(/tab=details/);
  for (const shown of ["Identité", "Coordonnées", "Pièces d'identité", "Enregistrement", "Personnes à prévenir", "Assurance", "Messages au patient"]) {
    await expect(main.getByRole("heading", { name: shown, exact: true })).toBeVisible();
  }
  await expect(page.getByTestId("attachments")).toBeVisible();
  await expect(page.getByTestId("register-section")).toBeVisible();
  await expect(page.getByTestId("clinical-card")).toHaveCount(0);
  await expect(page.getByTestId("patient-appointments")).toHaveCount(0);
});

test("TD-296: the record has the shared page header: the name as title and ⋯ on the title's line", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/patients/p-1");
    const header = page.getByTestId("page-header");
    await expect(header.getByTestId("page-title")).toHaveText(/^Ngo Testa Hélène$/i);
    const more = header.getByTestId("page-action").getByRole("button", { name: "Plus d'actions" });
    await expect(more).toBeVisible();
    expect(Math.abs((await middle(more)) - (await middle(header.getByTestId("page-title"))))).toBeLessThan(24);
    const b = (await more.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(width);
  }
});

test("TD-293: reception sends a message to one patient who agreed", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.details["p-1"] = { messages: { consent: "yes", channel: "none", whatsapp_phone: null, language: "fr",
    recorded_at: new Date(CLINIC_MORNING_MS).toISOString(), recorded_by: "Aline Mbarga" },
    news: { consent: "yes", recorded_at: new Date(CLINIC_MORNING_MS).toISOString(), recorded_by: "Aline Mbarga", source: "staff" } };
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=details");
  const messages = page.getByTestId("patient-messages");
  await messages.getByTestId("send-message").click();
  await messages.getByLabel("Message", { exact: true }).fill("Votre carnet de vaccination est prêt.");
  await messages.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  await messages.getByRole("button", { name: "Envoyer à 1 patients" }).click();
  await expect.poll(() => state.rpcCalls.find((c) => c.name === "send_news")?.body).toMatchObject({ p_filter: { patient_id: "p-1" }, p_segment_id: null });
  await expect(messages.getByTestId("patient-message")).toContainText("Votre carnet de vaccination est prêt.");
});

test("TD-293: a nurse, who may record the answer, has no Send message", async ({ page }) => {
  const state = freshState();
  seed(state, NURSE);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=details");
  await expect(page.getByTestId("patient-messages").getByTestId("messaging-status")).toBeVisible();
  await expect(page.getByTestId("send-message")).toHaveCount(0);
});
