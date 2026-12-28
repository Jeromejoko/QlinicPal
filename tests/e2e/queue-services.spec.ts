import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue services (docs/feature-specs/queue-services.md): a walk-in for Lab, Pharmacy or Imaging gets its own number of
// the day (L-001, P-001…): a lab walk-in goes to the Laboratory board, a pharmacy one waits on the Consultations board
// with its Pharmacy tag and is finished by hand (03.08d, TD-302); Settings turns services on or off and sets their letters.
// Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign"];
const PHARMACIST = ["patient.read", "pharmacy.dispense", "stock.read"];
const ADMIN = ["clinic.settings.manage", "patient.read"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [["KOUAM", "Fictif"], ["NJOYA", "Fictive"], ["ESSOMBA", "Fictif"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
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

async function checkIn(page: Page, search: string, choose: RegExp, service: string) {
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await dialog.getByTestId(`service-${service}`).check({ force: true });
  await dialog.getByLabel("Trouver le patient").fill(search);
  await dialog.getByRole("option", { name: choose }).click();
  await expect(dialog).toHaveCount(0);
}

test("reception sends walk-ins straight to Lab and Pharmacy, each with its own number 1; Pharmacy is finished by hand", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/visits");

  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  // Consultation is chosen first; the other services the clinic has on are offered with their letters.
  await expect(dialog.getByTestId("service-consultation")).toBeChecked();
  await expect(dialog.getByTestId("service-choice")).toContainText("Laboratoire");
  await expect(dialog.getByTestId("service-choice")).toContainText("Pharmacie");
  await expect(dialog.getByTestId("service-choice")).toContainText("Imagerie");
  await dialog.getByRole("button", { name: "Annuler" }).click();

  await checkIn(page, "Kouam", /KOUAM Fictif/, "lab");
  await expect(page.getByTestId("board-toast")).toHaveText("L-001 : KOUAM Fictif va en Laboratoire.");
  expect(state.rpcCalls.find((c) => c.name === "check_in_service")!.body).toMatchObject({ p_service: "lab", p_urgent: false });
  // Not a consultation: it is on the Laboratory board (which reception may not open), not here.
  await expect(page.getByTestId("consultation-board")).not.toContainText("Kouam");
  await page.getByTestId("queue-tab-lab").click();
  await expect(page.getByText("Le tableau du laboratoire est réservé")).toBeVisible();
  await page.getByTestId("queue-tab-consultation").click();

  await checkIn(page, "Njoya", /NJOYA Fictive/, "pharmacy");
  const pharmacy = page.getByTestId("board-col-waiting").getByTestId("queue-card").filter({ hasText: "Njoya" });
  await expect(pharmacy.getByTestId("queue-number")).toHaveText("P-001");
  await expect(pharmacy.getByTestId("tag-pharmacy")).toHaveText("Pharmacie");
  // No payment gate for a pharmacy walk-in (TD-302), no vitals: the desk finishes it here.
  await expect(pharmacy.getByTestId("tag-vitals")).toHaveCount(0);
  await expect(pharmacy.getByTestId("card-main")).toHaveText("Clôturer");
  await pharmacy.getByTestId("card-main").click();
  await expect(page.getByTestId("board-col-done").getByTestId("queue-card").filter({ hasText: "Njoya" })).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "finish_service_visit")!.body).toMatchObject({ p_row_version: 1 });
  expect(state.visits.find((v) => v.service_label === "P-001")!.status).toBe("clinically_closed");
});

test("a consultation walk-in is Expected until Check in; a turned-off service is not offered", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.org.queue_services = [
    { service: "consultation", prefix: "C", enabled: true }, { service: "lab", prefix: "L", enabled: true },
    { service: "pharmacy", prefix: "P", enabled: true }, { service: "imaging", prefix: "I", enabled: false },
  ];
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByTestId("board-check-in").click();
  const dialog = page.getByTestId("walk-in-dialog");
  await expect(dialog.getByTestId("service-imaging")).toHaveCount(0);
  await dialog.getByLabel("Trouver le patient").fill("Essomba");
  await dialog.getByRole("option", { name: /ESSOMBA Fictif/ }).click();
  // Not arrived yet: Expected, without a ticket.
  const expected = page.getByTestId("board-col-expected");
  await expect(expected.getByTestId("booked-card")).toContainText("Essomba Fictif");
  await expect(expected.getByTestId("walk-in-chip")).toHaveText("Sans rendez-vous");
  expect(state.rpcCalls.some((c) => c.name === "check_in_service")).toBe(false);
});

test("the pharmacist sees the Pharmacy list on the Pharmacy page and presses Done", async ({ page }) => {
  const state = freshState();
  seed(state, PHARMACIST);
  state.stockSetup = { categories: [], items: [], departments: [], suppliers: [],
    locations: [{ id: "loc-2", facility_id: state.facility.id, site_name: "Clinique Espoir", name: "Pharmacie", kind: "pharmacy",
      department_id: null, department_name: null, archived: false, row_version: 1 }] };
  state.visits.push({ id: "v-ph", patient_id: "p-2", ticket_number: 1, visit_type: "pharmacy_only", priority: "normal",
    status: "checked_in", waiting_for: "pharmacy", checked_in_at: new Date(CLINIC_MORNING_MS - 6 * 60_000).toISOString(), called_at: null,
    row_version: 1, with_name: null, department_id: null, assigned_membership_id: null, service: "pharmacy", service_label: "P-004" });
  await signIn(page, state);
  await page.goto("/pharmacy");
  const list = page.getByTestId("service-list-pharmacy");
  await expect(list.getByTestId("service-number")).toHaveText("P-004");
  await expect(list).toContainText("NJOYA Fictive");
  await list.getByTestId("service-done").click();
  await expect(list).toContainText("Personne en attente.");
  expect(state.rpcCalls.find((c) => c.name === "finish_service_visit")!.body).toMatchObject({ p_visit_id: "v-ph", p_row_version: 1 });
});

test("Settings turns a service off and changes a letter; letters must differ", async ({ page }) => {
  const state = freshState();
  seed(state, ADMIN);
  await signIn(page, state);
  await page.goto("/settings");
  const form = page.getByTestId("queue-services-form");
  await expect(form.getByTestId("queue-service-consultation").getByRole("checkbox")).toBeDisabled();
  await form.getByTestId("queue-service-lab").getByLabel("Lettre").fill("p");
  await form.getByRole("button", { name: "Enregistrer" }).click();
  await expect(form.getByRole("alert")).toHaveText("Chaque service a besoin de 1 à 3 lettres, toutes différentes.");
  expect(state.rpcCalls.some((c) => c.name === "set_queue_services")).toBe(false);

  await form.getByTestId("queue-service-lab").getByLabel("Lettre").fill("lb");
  await form.getByTestId("queue-service-imaging").getByRole("checkbox").uncheck();
  await form.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Modifications enregistrées.")).toBeVisible();
  expect(state.org.queue_services).toEqual([
    { service: "consultation", prefix: "C", enabled: true }, { service: "lab", prefix: "LB", enabled: true },
    { service: "pharmacy", prefix: "P", enabled: true }, { service: "imaging", prefix: "I", enabled: false },
  ]);
  await expect(page.getByTestId("queue-service-lab").getByLabel("Lettre")).toHaveValue("LB");
});
