import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 5: ending a visit, follow-ups to book, visits left open, visit history. Synthetic patients only.
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = ["Ngo Testa", "Mballa"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: i === 1 ? "Paul" : "Hélène",
    sex: i === 1 ? "male" : "female", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: "+237670000001",
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "08:00", end: "18:00" })) });
}
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const DOCTOR = ["patient.read", "visit.assign", "visit.close_clinical", "appointment.manage"];
/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(Date.now() + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const visit = (state: MockState, patient: string, o: Partial<MockState["visits"][number]> = {}) => {
  const v = { id: `v-${state.visits.length + 1}`, patient_id: patient, ticket_number: state.visits.length + 1, visit_type: "consultation",
    priority: "normal", status: "in_care", waiting_for: "doctor", checked_in_at: new Date().toISOString(),
    called_at: new Date().toISOString(), row_version: 3, with_name: "Dr Daniel", department_id: null, assigned_membership_id: null, ...o };
  state.visits.push(v);
  return v;
};

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the doctor ends a visit with its outcome and asks for a follow-up", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  visit(state, "p-1");
  await signIn(page, state);
  await page.goto("/visits");
  await page.getByRole("region", { name: /En cours/ }).getByRole("button", { name: /^Terminer/ }).click();
  const form = page.getByRole("form", { name: "Terminer la visite" });
  await form.getByLabel("Issue").selectOption("referred");
  await form.getByLabel("Suivi à prévoir").check();
  // 11.03: 6 months, for recalls such as a yearly check halfway.
  await form.getByRole("button", { name: "Dans 6 mois" }).click();
  await expect(form.getByLabel("Date du suivi")).toHaveValue(day(182));
  await form.getByRole("button", { name: "Dans 2 semaines" }).click();
  await expect(form.getByLabel("Date du suivi")).toHaveValue(day(14));
  await form.getByLabel("Avec").selectOption("m-doctor");
  await form.getByLabel("Note pour l'accueil (facultatif)").fill("Appeler le matin");
  await form.getByRole("button", { name: "Terminer la visite" }).click();

  // Ended today: the patient waits in "After the doctor" until someone closes the visit (queue flow).
  await expect(page.getByRole("region", { name: /En cours/ })).not.toContainText("NGO TESTA Hélène");
  await expect(page.getByRole("region", { name: /Après le médecin/ })).toContainText("NGO TESTA Hélène");
  expect(state.rpcCalls.find((c) => c.name === "close_visit")!.body).toMatchObject({
    p_visit_id: "v-1", p_row_version: 3, p_outcome: "referred", p_follow_up_on: day(14), p_follow_up_membership_id: "m-doctor",
    p_follow_up_note: "Appeler le matin",
  });
  expect(state.rpcCalls.some((c) => c.name === "move_visit")).toBe(false);
});

test("reception books a follow-up from the list, and closes another with a reason", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  const v1 = visit(state, "p-1", { status: "clinically_closed", outcome: "home" });
  const v2 = visit(state, "p-2", { status: "clinically_closed", outcome: "home" });
  state.followUps.push(
    { id: "fu-1", visit_id: v1.id, patient_id: "p-1", membership_id: "m-doctor", due_on: day(-2), note: "Contrôle", appointment_id: null,
      close_reason: null, row_version: 1 },
    { id: "fu-2", visit_id: v2.id, patient_id: "p-2", membership_id: null, due_on: day(10), note: null, appointment_id: null,
      close_reason: null, row_version: 1 });
  await signIn(page, state);
  await page.goto("/appointments");
  await page.getByRole("button", { name: /Suivis à planifier/ }).click();
  const rows = page.getByTestId("follow-up");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("NGO TESTA Hélène");
  await expect(rows.first()).toContainText(/En retard depuis le/);
  await expect(rows.nth(1)).toContainText(/Prévu le/);

  await rows.first().getByRole("button", { name: "Réserver" }).click();
  await expect(rows.first().getByLabel("Jour")).toHaveValue(day(0));
  await rows.first().getByLabel("Jour").fill(day(1));
  await rows.first().getByRole("button", { name: "09:00" }).click();
  await rows.first().getByRole("button", { name: "Réserver ce créneau" }).click();
  await expect(page.getByText("Suivi réservé. Il est maintenant dans l'agenda.")).toBeVisible();
  await expect(rows).toHaveCount(1);
  expect(state.rpcCalls.find((c) => c.name === "book_follow_up")!.body).toMatchObject({
    p_follow_up_id: "fu-1", p_row_version: 1, p_membership_id: "m-doctor", p_starts_at: new Date(`${day(1)}T09:00:00+01:00`).toISOString(),
  });

  await rows.first().getByRole("button", { name: "Clôturer" }).click();
  await rows.first().getByLabel("Pourquoi le clôturer ?").selectOption("unreachable");
  await rows.first().getByRole("button", { name: "Clôturer le suivi" }).click();
  await expect(page.getByText("Aucun suivi à planifier.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "close_follow_up")!.body).toMatchObject({ p_follow_up_id: "fu-2", p_reason: "unreachable" });
});

test("reception closes a visit left open from yesterday", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  visit(state, "p-2", { status: "checked_in", called_at: null, with_name: null,
    checked_in_at: new Date(Date.now() - 86_400_000).toISOString() });
  visit(state, "p-1", { status: "checked_in", called_at: null, with_name: null });
  await signIn(page, state);
  await page.goto("/visits");
  // Yesterday's visit is apart, in a closed "From yesterday or earlier" list, not in today's columns.
  const earlier = page.getByTestId("earlier-visits");
  await expect(earlier.locator("summary")).toHaveText("D'hier ou avant (1)");
  await expect(page.getByRole("region", { name: /Attente infirmier/ })).not.toContainText("MBALLA Paul");
  await earlier.locator("summary").click();
  await expect(earlier.getByTestId("queue-arrived")).toContainText("Arrivé(e) le");
  await earlier.getByRole("button", { name: "Autres actions pour MBALLA Paul" }).click();
  await page.getByRole("menuitem", { name: "Patient parti" }).click();
  await page.getByRole("button", { name: "Clôturer la visite" }).click();
  await expect(earlier).toHaveCount(0);
  await expect(page.getByText("MBALLA Paul")).toHaveCount(0);
  await expect(page.getByText("NGO TESTA Hélène")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "close_visit")!.body).toMatchObject({ p_visit_id: "v-1", p_outcome: "left_open",
    p_follow_up_on: null });
});

test("the record shows past visits; the doctor reopens one ended by mistake", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  visit(state, "p-1", { status: "clinically_closed", outcome: "left_open", ticket_number: 4,
    checked_in_at: new Date(Date.now() - 20 * 86_400_000).toISOString() });
  const today = visit(state, "p-1", { status: "clinically_closed", outcome: "home", closed_by_me: true, closed_at: new Date().toISOString() });
  state.followUps.push({ id: "fu-1", visit_id: today.id, patient_id: "p-1", membership_id: "m-doctor", due_on: day(7), note: null,
    appointment_id: null, close_reason: null, row_version: 1 });
  await signIn(page, state);
  await page.goto("/patients/p-1");
  // UX restructure PR 7: past visits are in the Visits tab.
  await page.getByRole("navigation", { name: "Dossier du patient" }).getByRole("link", { name: "Visites" }).click();
  const history = page.getByTestId("visit-history");
  await expect(history.getByTestId("past-visit")).toHaveCount(2);
  const latest = history.getByTestId("past-visit").first();
  await expect(latest).toContainText("Retour à domicile");
  await expect(latest.getByTestId("past-follow-up")).toContainText("À planifier");
  await expect(history.getByTestId("past-visit").nth(1)).toContainText("Restée ouverte");
  await expect(history.getByRole("button", { name: "Rouvrir" })).toHaveCount(1);

  await latest.getByRole("button", { name: "Rouvrir" }).click();
  await expect(history.getByRole("status")).toContainText("La visite est rouverte");
  await expect(latest).toContainText("En cours");
  await expect(latest.getByTestId("past-follow-up")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "reopen_visit")!.body).toMatchObject({ p_visit_id: "v-2" });
});
