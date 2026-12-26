import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

/* 11.13: one patient's record as a FHIR R4 file and a referral summary; the clinic's read-only FHIR API switch. Synthetic data only. */
const EXPORTER = ["patient.read", "clinical.read", "clinical.write", "audit.read", "patient.record.export", "data.export"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  const at = new Date(CLINIC_MORNING_MS).toISOString();
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1980-03-01", dob_is_estimated: false, phone_primary: "+237699000111", created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  state.visits.push({ id: "00000000-0000-4000-8000-0000000000e1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation",
    priority: "normal", status: "clinically_closed", waiting_for: "doctor", checked_in_at: at, called_at: at, row_version: 5,
    with_name: "Dr Daniel", department_id: null, assigned_membership_id: null, outcome: "home", closed_at: at });
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the export asks the reason, downloads a FHIR Bundle and prints a referral summary", async ({ page }) => {
  const state = freshState();
  seed(state, EXPORTER);
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByTestId("menu-fhir").click();
  await expect(page.getByRole("heading", { name: "Export FHIR", level: 1 })).toBeVisible();

  const prepare = page.getByRole("button", { name: "Préparer l'export" });
  await expect(prepare).toBeDisabled();
  await page.getByRole("radio", { name: "Transfert vers un autre médecin ou établissement" }).check();
  await prepare.click();
  await expect(page.getByTestId("fhir-ready")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "export_patient_fhir")!.body).toMatchObject({ p_patient_id: "p-1", p_reason: "transfer_of_care" });

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("fhir-download").click()]);
  expect(download.suggestedFilename()).toBe("ESP-000001-fhir.json");
  const bundle = JSON.parse(await readFile((await download.path())!, "utf8")) as { resourceType: string; type: string; entry: { resource: { resourceType: string } }[] };
  expect(bundle).toMatchObject({ resourceType: "Bundle", type: "collection" });
  expect(bundle.entry.map((e) => e.resource.resourceType)).toEqual(expect.arrayContaining(["Patient", "Encounter", "Condition", "AllergyIntolerance"]));

  await page.getByTestId("fhir-print").click();
  const sum = page.getByTestId("referral-summary");
  await expect(sum).toContainText("Résumé de référence");
  await expect(sum).toContainText("NGO TESTA Hélène");
  await expect(page.getByTestId("sum-allergies")).toContainText("Pénicilline");
  await expect(page.getByTestId("sum-diagnoses")).toContainText("Pharyngite aiguë (J02.9) · confirmé");
  await expect(page.getByTestId("sum-medicines")).toContainText("Rien d'enregistré.");
  await expect(sum).toContainText("Signature et cachet");
});

test("without every right there is no link, and the page sends people back", async ({ page }) => {
  const state = freshState();
  seed(state, EXPORTER.filter((k) => k !== "data.export"));
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await expect(page.getByTestId("profile-number")).toBeVisible();
  await expect(page.getByTestId("menu-fhir")).toHaveCount(0);
  await page.goto("/patients/p-1/fhir");
  await expect(page).toHaveURL(/\/patients\/p-1$/);
  expect(state.rpcCalls.some((c) => c.name === "export_patient_fhir")).toBe(false);
});

test("the owner turns the FHIR API on and off in Settings; it starts off", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await page.goto("/settings");
  const section = page.getByTestId("fhir-api-section");
  await expect(page.getByTestId("fhir-api-state")).toHaveText("Désactivé. Rien ne peut être lu de l'extérieur.");
  await expect(page.getByTestId("fhir-api-address")).toHaveCount(0);
  await section.getByRole("button", { name: "Activer" }).click();
  await expect(page.getByTestId("fhir-api-state")).toContainText("Activé depuis le");
  await expect(page.getByTestId("fhir-api-address")).toContainText("/functions/v1/fhir/");
  await section.getByRole("button", { name: "Désactiver" }).click();
  await expect(page.getByTestId("fhir-api-state")).toContainText("Désactivé");
  expect(state.rpcCalls.filter((c) => c.name === "set_fhir_api").map((c) => c.body.p_enabled)).toEqual([true, false]);
});

test("an admin who is not the owner sees the setting but cannot switch it", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.roleKey = "admin";
  await signIn(page, state);
  await page.goto("/settings");
  await expect(page.getByTestId("fhir-api-state")).toBeVisible();
  await expect(page.getByTestId("fhir-api-toggle")).toHaveCount(0);
  await expect(page.getByTestId("fhir-api-section")).toContainText("Seul le propriétaire peut l'activer ou le désactiver.");
});
