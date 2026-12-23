import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Queue services (docs/feature-specs/queue-services.md): a walk-in for Lab, Pharmacy or Imaging gets its own number of
// the day (L-001, P-001…) and goes straight to After consultation with its Lab / Pharmacy tag (no consultation card);
// Pharmacy and Imaging finish by hand (Move to Done, 03.08c-queue-simplify.md); Settings turns services on or off and sets their letters. Synthetic patients only.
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
  await dialog.getByRole("button", { name: "Rechercher" }).click();
  await dialog.getByRole("button", { name: choose }).click();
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
  const after = page.getByTestId("board-col-after");
  const lab = after.getByTestId("queue-card").filter({ hasText: "Kouam" });
  await expect(lab.getByTestId("queue-number")).toHaveText("L-001");
  await expect(lab.getByTestId("tag-lab")).toHaveText("Labo");
  // No position badge after the consultation columns.
  await expect(lab.getByTestId("queue-position")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "check_in_service")!.body).toMatchObject({ p_service: "lab", p_urgent: false });

  await checkIn(page, "Njoya", /NJOYA Fictive/, "pharmacy");
  const pharmacy = after.getByTestId("queue-card").filter({ hasText: "Njoya" });
  await expect(pharmacy.getByTestId("queue-number")).toHaveText("P-001");
  await expect(pharmacy.getByTestId("tag-pharmacy")).toHaveText("Pharmacie");
  // Neither waits for the doctor, and neither gets a consultation card on Checked in.
  await expect(page.getByTestId("board-col-checked_in")).not.toContainText("Kouam");
  await expect(page.getByTestId("board-col-checked_in")).not.toContainText("Njoya");

  // No Finish button on the ticket: Move to… Done.
  await expect(pharmacy.getByRole("button", { name: "Terminer : Njoya Fictive" })).toHaveCount(0);
  await pharmacy.getByTestId("card-menu").click();
  await page.getByTestId("menu-move-to").click();
  await page.getByTestId("move-to-dialog").getByTestId("move-to-done").click();
  await expect(pharmacy).toHaveCount(0);
  await expect(page.getByTestId("done-toggle")).toContainText("(1)");
  expect(state.rpcCalls.find((c) => c.name === "finish_service_visit")!.body).toMatchObject({ p_row_version: 1 });
  expect(state.visits.find((v) => v.service_label === "P-001")!.status).toBe("clinically_closed");
  await expect(lab.getByTestId("queue-number")).toHaveText("L-001");
});

test("a consultation walk-in still goes to Checked in; a turned-off service is not offered", async ({ page }) => {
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
  await dialog.getByRole("button", { name: "Rechercher" }).click();
  await dialog.getByRole("button", { name: /ESSOMBA Fictif/ }).click();
  // Not arrived yet: on the Expected list under Checked in, without a ticket.
  const expected = page.getByTestId("board-col-expected").getByTestId("expected");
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
    status: "checked_in", waiting_for: "pharmacy", checked_in_at: new Date(Date.now() - 6 * 60_000).toISOString(), called_at: null,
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
