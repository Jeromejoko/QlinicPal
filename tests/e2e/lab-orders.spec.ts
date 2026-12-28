import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Group 12: lab requests from the consultation, walk-in and outside requests, the lab worklist (06.03-06.05). Synthetic data only.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "lab.catalog.manage",
  "patient.read_basic"];
const DOCTOR = ["patient.read", "queue.manage", "visit.assign", "triage.record", "clinical.read", "clinical.write", "clinical.sign",
  "clinical.amend", "visit.close_clinical", "lab.request", "lab.result.read"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [
    { id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female", date_of_birth: "1980-03-01",
      dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [] },
    { id: "p-2", patient_number: "ESP-000002", family_name: "Essomba Fictif", given_names: "Paul", sex: "male", date_of_birth: "1992-07-14",
      dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [] },
  ];
  const visit = (id: string, patient: string, ticket: number, type: string) => ({ id, patient_id: patient, ticket_number: ticket,
    visit_type: type, priority: "normal", status: "in_care", waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(),
    called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3, with_name: "Aline Mbarga", department_id: null, assigned_membership_id: null });
  state.visits.push(visit("v-1", "p-1", 7, "consultation"), visit("v-2", "p-2", 8, "lab_only"));
  state.services = [{ id: "s-ge", name: "Goutte épaisse", code: "GE", category: "laboratory", archived: false, row_version: 1,
    prices: [{ amount_minor: 2000, valid_from: new Date(2026, 0, 1).toISOString(), set_by: "Aline Mbarga" }] }];
  const test = (id: string, name: string, code: string, service: string | null) => ({ id, name, code, section: "parasitology",
    sample_type: "blood", turnaround_hours: 2, service_id: service, archived: false, row_version: 1,
    parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] });
  state.labTests = [test("lt-1", "Goutte épaisse", "GE", "s-ge"), test("lt-2", "Test de grossesse", "HCG", null)];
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

test("the doctor picks a test of the clinic's lab, signs, sees it sent and cancels it", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes");
  await page.getByRole("button", { name: "Rédiger la consultation" }).click();
  const form = page.getByRole("form", { name: "Consultation" });
  await form.getByLabel("Motif de la visite").fill("Fièvre depuis 2 jours");
  await form.getByLabel("Chercher un diagnostic").fill("paludisme");
  await form.getByRole("option", { name: /B54/ }).click();

  // The catalogue test comes first, with its price; the typed one stays a free-text request.
  await form.getByLabel("Chercher un examen").fill("goutte");
  await expect(form.getByRole("option", { name: /Notre labo · Goutte épaisse/ })).toContainText("2 000");
  await form.getByRole("option", { name: /Notre labo · Goutte épaisse/ }).click();
  await expect(form.getByTestId("exam-item")).toContainText("Notre labo");
  await form.getByRole("button", { name: "Signer", exact: true }).click();
  await form.getByRole("button", { name: "Signer la note" }).click();
  await expect(page.getByTestId("signed-note")).toContainText("Goutte épaisse");
  expect(state.rpcCalls.filter((c) => c.name === "sign_note").at(-1)!.body).toMatchObject({
    p_content: { requests: [{ category: "lab", test: "Goutte épaisse", test_id: "lt-1" }] },
  });

  const sent = page.getByTestId("visit-lab-orders");
  await expect(sent.getByRole("heading", { name: "Envoyé au laboratoire" })).toBeVisible();
  await expect(sent).toContainText("KIN-LAB-2026-000001");
  const item = sent.getByTestId("lab-item");
  await expect(item).toContainText("Demandé");
  await expect(item).toContainText("Non payé");

  await item.getByRole("button", { name: "Annuler Goutte épaisse" }).click();
  await item.getByLabel("Pourquoi annuler cet examen ?").fill("Test rapide déjà fait");
  await item.getByRole("button", { name: "Annuler l'examen" }).click();
  await expect(sent.getByTestId("lab-item")).toContainText("Annulé : Test rapide déjà fait");
  await expect(sent.getByRole("button", { name: "Annuler Goutte épaisse" })).toHaveCount(0);
  expect(state.access.map((a) => a.action)).toEqual(expect.arrayContaining(["patient.lab_order", "patient.lab_cancel"]));
});

test("the lab sees its worklist and enters an outside prescription for a lab-only visit", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Laboratoire", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Laboratoire", level: 1 })).toBeVisible();
  await expect(page.getByTestId("lab-board")).toBeVisible();

  const waiting = page.getByTestId("lab-waiting");
  await expect(waiting).toContainText("ESSOMBA FICTIF Paul");
  await expect(waiting).toContainText("Ticket 8");
  await waiting.getByRole("button", { name: "Saisir la demande" }).click();
  const request = page.getByRole("form", { name: "Saisir la demande" });
  await expect(request.getByLabel("Ordonnance externe")).toBeChecked();
  // UAT-51: typing narrows the tests; one click adds it to the Selected list.
  await request.getByLabel("Tapez le nom ou le code d'un examen").fill("gross");
  const options = request.locator("[data-testid$='-options']");
  await expect(options.getByRole("option")).toHaveCount(1);
  // UAT-50: it has no price, so it can be asked for only on an urgent request.
  await expect(options.getByRole("option", { name: /Test de grossesse/ })).toHaveAttribute("aria-disabled", "true");
  await request.getByLabel("Urgent").check();
  await options.getByRole("option", { name: /Test de grossesse/ }).click();
  await request.getByRole("button", { name: "Enregistrer la demande (1 examen(s))" }).click();
  // The browser asks for the prescriber first; then the server is called.
  expect(state.rpcCalls.some((c) => c.name === "create_lab_order")).toBe(false);
  await request.getByLabel("Prescripteur").fill("Dr Kamga, CMA Fictif");
  await request.getByRole("button", { name: "Enregistrer la demande (1 examen(s))" }).click();

  const order = page.getByTestId("lab-order");
  await expect(order).toContainText("KIN-LAB-2026-000001");
  // The lab board card (03.08d): patient, tests, request time, Urgent; the prescriber is on the request page.
  await expect(order.getByTestId("badge-urgent")).toHaveText("Urgent");
  await expect(order.getByTestId("card-name")).toHaveText("ESSOMBA FICTIF Paul");
  await expect(order.getByTestId("card-meta").last()).toHaveText("Test de grossesse");
  await expect(page.getByTestId("lab-waiting")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "create_lab_order")!.body).toMatchObject({
    p_visit_id: "v-2", p_source: "external", p_prescriber: "Dr Kamga, CMA Fictif", p_urgent: true, p_test_ids: ["lt-2"],
  });

  // The catalogue is in Settings (UX restructure PR 3).
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/lab-tests$/);
  await expect(page.getByRole("heading", { name: "Examens de laboratoire" })).toBeVisible();
});
