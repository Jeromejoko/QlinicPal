import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Backlog task 22: patient segments and News messages. Synthetic names and numbers only.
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

test("the owner filters patients, saves a segment and sends a News message after seeing the count and cost", async ({ page }) => {
  const state = ownerState();
  await signIn(page, state);
  await page.goto("/patients");
  await page.getByRole("navigation", { name: "Patients" }).getByRole("link", { name: "Segments" }).click();
  await expect(page.getByRole("heading", { name: "Segments de patients" })).toBeVisible();
  await expect(page.getByTestId("segment-count")).toHaveText("4 patients · 2 acceptent les actualités");

  // Town, as typed (case does not matter), applied on Enter.
  await page.getByLabel("Ville").fill("DOUALA");
  await page.getByLabel("Ville").press("Enter");
  await expect(page.getByTestId("segment-count")).toHaveText("3 patients · 2 acceptent les actualités");
  await expect(page).toHaveURL(/town=DOUALA/);
  await expect(page.getByTestId("segment-patients")).toContainText("NGO TESTA Hélène");
  await expect(page.getByTestId("segment-patients")).toContainText("Pas d'actualités");

  await page.getByLabel("Nom du segment").fill("Douala");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText("Segment enregistré.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Douala", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(state.rpcCalls.find((c) => c.name === "save_patient_segment")?.body).toMatchObject({ p_name: "Douala", p_filter: { town: "DOUALA" } });

  // The count and the cost come first; only then the send button.
  await page.getByLabel("Message", { exact: true }).fill("Journée de dépistage gratuit samedi.");
  await expect(page.getByRole("button", { name: /Envoyer à/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Voir les destinataires et le coût" }).click();
  const estimate = page.getByTestId("news-estimate");
  await expect(estimate).toContainText("Partira à 2 patients : 1 par WhatsApp, 1 par SMS.");
  await expect(estimate).toContainText("Coût estimé : 120 FCFA");
  await expect(estimate).toContainText("1 patients de la liste n'ont pas accepté les actualités et sont exclus.");
  await page.getByRole("button", { name: "Envoyer à 2 patients" }).click();
  await expect(page.getByRole("status").filter({ hasText: "En file d'attente" })).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "send_news")?.body).toMatchObject({ p_expected_recipients: 2, p_segment_id: "seg-1",
    p_body: "Journée de dépistage gratuit samedi.", p_filter: { town: "DOUALA" } });
  await expect(page.getByTestId("news-history")).toContainText("Journée de dépistage gratuit samedi.");
  await expect(page.getByTestId("news-history")).toContainText("En attente 2");
});

test("a send over the month's budget is refused before sending", async ({ page }) => {
  const state = ownerState();
  state.messageBudgetLeft = 50;
  await signIn(page, state);
  await page.goto("/patients/segments");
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
  await expect(page).toHaveURL(/\/patients\/segments\?visit=seen&from=.*&to=.*&town=Douala/);
  await expect(page.getByLabel("Visites")).toHaveValue("seen");
  await expect(page.getByTestId("segment-count")).toHaveText("3 patients · 2 acceptent les actualités");
  expect(state.rpcCalls.filter((c) => c.name === "find_segment_patients").at(-1)?.body.p_filter)
    .toMatchObject({ visit: "seen", town: "Douala", to: expect.any(String) });
});

test("people other than the owner and clinic admin have no Segments", async ({ page }) => {
  const state = ownerState();
  state.permissions = ["patient.read", "patient.create", "visit.checkin"];
  await signIn(page, state);
  await page.goto("/patients/segments");
  await expect(page).toHaveURL(/\/patients$/);
  await expect(page.getByRole("link", { name: "Segments" })).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "find_segment_patients")).toBe(false);
});
