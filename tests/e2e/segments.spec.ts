import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Backlog task 22: patient segments and messages (UAT-32: "Send message"). Synthetic names and numbers only.
const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "finance.reports.read", "patient.read", "stock.read"];

function ownerState(): MockState {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  const p = (id: string, family: string, given: string, sex: string, city: string | null, news: "yes" | "no" | null, whatsapp: boolean) =>
    ({ id, patient_number: `ESP-${id}`, family_name: family, given_names: given, sex, date_of_birth: "1990-05-01", city,
      last_visit: "2026-12-01", news, whatsapp });
  state.segmentPatients = [
    p("1", "Ngo Testa", "Hélène", "female", "Douala", "yes", true),
    p("2", "Mbarga", "Paul", "male", "Douala", "yes", false),
    p("3", "Essomba", "Claire", "female", "douala", "no", false),
    p("4", "Fotso", "Jean", "male", "Yaoundé", null, false),
  ];
  // The same people on the patient list (UAT-31), with their town and last visit.
  state.patients = state.segmentPatients.map((x, i) => ({ id: x.id, patient_number: x.patient_number, family_name: x.family_name,
    given_names: x.given_names, sex: x.sex, date_of_birth: x.date_of_birth, dob_is_estimated: false, phone_primary: null,
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [] }));
  state.patientInfo = Object.fromEntries(state.segmentPatients.map((x) => [x.id, { city: x.city ?? undefined, last_visit: x.last_visit ?? undefined }]));
  return state;
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the owner filters the patient list by town, saves the filter and sends a message to those patients", async ({ page }) => {
  const state = ownerState();
  await signIn(page, state);
  await page.goto("/patients");
  // UAT-31: no Segments tab; the segment filters are More filters of the same list.
  await expect(page.getByRole("navigation", { name: "Patients" })).toHaveCount(0);
  await page.getByRole("button", { name: "Plus de filtres" }).click();
  const more = page.getByTestId("more-filters");

  // Town, as typed (case does not matter), applied on Enter.
  await more.getByLabel("Ville").fill("DOUALA");
  await more.getByLabel("Ville").press("Enter");
  await expect(page).toHaveURL(/town=DOUALA/);
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table).toContainText("NGO TESTA Hélène");
  await expect(table.getByRole("columnheader", { name: "Dernière visite" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plus de filtres (1)" })).toBeVisible();
  expect(state.searches.at(-1)).toMatchObject({ p_segment: { town: "DOUALA" } });
  // The search text and the segment filters work together.
  await page.getByRole("searchbox", { name: "Rechercher un patient" }).fill("mbarga");
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.getByRole("searchbox", { name: "Rechercher un patient" }).fill("");
  await expect(table.getByRole("row")).toHaveCount(4);

  // Save this filter, and find it again next time.
  await more.getByLabel("Enregistrer ce filtre").fill("Douala");
  await more.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(more.getByText("Segment enregistré.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "save_patient_segment")?.body).toMatchObject({ p_name: "Douala", p_filter: { town: "DOUALA" } });
  await expect(more.getByLabel("Filtres enregistrés")).toHaveValue("seg-1");
  await page.goto("/patients");
  await page.getByRole("button", { name: "Plus de filtres" }).click();
  await page.getByLabel("Filtres enregistrés").selectOption({ label: "Douala" });
  await expect(page).toHaveURL(/town=DOUALA.*segment=seg-1/);
  await expect(table.getByRole("row")).toHaveCount(4);

  // UAT-32: "Send message", the count and the cost come first; only then the send button. No word "News".
  await expect(page.getByTestId("news-link")).toHaveText("Envoyer un message");
  await page.getByTestId("news-link").click();
  await expect(page.getByRole("heading", { name: "Envoyer un message", level: 1 })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(/Actualités|News/);
  await expect(page.getByTestId("segment-count")).toHaveText("3 patients · 2 acceptent les messages");
  await expect(page.getByTestId("send-warning")).toBeVisible();
  await page.getByLabel("Message", { exact: true }).fill("Journée de dépistage gratuit samedi.");
  await expect(page.getByRole("button", { name: /Envoyer à/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  const estimate = page.getByTestId("news-estimate");
  await expect(estimate).toContainText("Partira à 2 patients : 1 par WhatsApp, 1 par SMS.");
  await expect(estimate).toContainText("Coût estimé : 120 FCFA");
  await expect(estimate).toContainText("1 patients de la liste n'ont pas accepté les messages et sont exclus.");
  await page.getByRole("button", { name: "Envoyer à 2 patients" }).click();
  await expect(page.getByRole("status").filter({ hasText: "En file d'attente" })).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "send_news")?.body).toMatchObject({ p_expected_recipients: 2, p_segment_id: "seg-1",
    p_body: "Journée de dépistage gratuit samedi.", p_filter: { town: "DOUALA" } });
  await expect(page.getByTestId("news-history")).toContainText("Journée de dépistage gratuit samedi.");
  await expect(page.getByTestId("news-history")).toContainText("En attente 2");
  await page.getByRole("link", { name: "← Patients" }).click();
  await expect(page).toHaveURL(/\/patients\?.*town=DOUALA/);
});

test("a send over the month's budget is refused before sending", async ({ page }) => {
  const state = ownerState();
  state.messageBudgetLeft = 50;
  await signIn(page, state);
  await page.goto("/patients/news");
  await page.getByLabel("Message", { exact: true }).fill("Nouveaux horaires à partir de lundi.");
  await page.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  await expect(page.getByTestId("news-estimate")).toContainText("Reste du budget du mois : 50 FCFA");
  await expect(page.getByTestId("news-estimate")).toContainText("Cet envoi coûte plus que ce qui reste du budget de messages du mois.");
  await expect(page.getByRole("button", { name: /Envoyer à/ })).toHaveCount(0);
});

test("the Patients report links each count to the matching patients", async ({ page }) => {
  const state = ownerState();
  state.reports = { report_patients: { grain: "day", lapsed_after_months: 6, totals: { seen: 3, new: 1, returning: 2, lapsed: 4 },
    rows: [], by_sex: [{ key: "male", patients: 2 }], by_age: [], by_town: [{ key: "Douala", patients: 3 }] } };
  await signIn(page, state);
  await page.goto("/reports?report=patients");
  await expect(page.getByTestId("patients-view-links")).toContainText("Voir les patients");
  await page.getByRole("link", { name: "Voir les patients: Douala" }).click();
  // UAT-31: the patient list itself, with the filter open.
  await expect(page).toHaveURL(/\/patients\?visit=seen&from=.*&to=.*&town=Douala/);
  await expect(page.getByTestId("more-filters").getByLabel("Visites")).toHaveValue("seen");
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(4);
  expect(state.searches.at(-1)?.p_segment).toMatchObject({ visit: "seen", town: "Douala", to: expect.any(String) });
});

test("people other than the owner and clinic admin have no Segments", async ({ page }) => {
  const state = ownerState();
  state.permissions = ["patient.read", "patient.create", "visit.checkin"];
  await signIn(page, state);
  await page.goto("/patients/segments?town=Douala");
  await expect(page).toHaveURL(/\/patients\?town=Douala$/);
  await expect(page.getByRole("button", { name: /Plus de filtres/ })).toHaveCount(0);
  await expect(page.getByTestId("more-filters")).toHaveCount(0);
  await page.goto("/patients/news");
  await expect(page).toHaveURL(/\/patients$/);
  expect(state.rpcCalls.some((c) => c.name === "find_segment_patients")).toBe(false);
  expect(state.searches.every((b) => !b.p_segment)).toBe(true);
});

test("TD-292: More filters → To ask again lists the patients the record asks again", async ({ page }) => {
  const state = ownerState();
  state.patientInfo!["2"] = { ...state.patientInfo!["2"], ask_again: true };
  await signIn(page, state);
  await page.goto("/patients");
  await page.getByRole("button", { name: "Plus de filtres" }).click();
  await page.getByTestId("more-filters").getByLabel("Accord pour les messages").selectOption({ label: "À redemander" });
  await expect(page).toHaveURL(/msg=ask_again/);
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect.poll(() => state.searches.at(-1)).toMatchObject({ p_segment: { messages: "ask_again" } });
  await expect(table).toContainText("MBARGA Paul");
  await expect(page.getByRole("button", { name: "Plus de filtres (1)" })).toBeVisible();
});
