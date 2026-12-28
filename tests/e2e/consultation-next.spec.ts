import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Screen standard, phase 3 (docs/feature-specs/screen-standard-phase-3.md): one consultation page, and "What happens
// next?": Tests today keeps the number and brings the patient back. Synthetic patients only.
const DOCTOR = ["patient.read", "queue.manage", "visit.assign", "triage.record", "clinical.read", "clinical.write", "clinical.sign",
  "clinical.amend", "visit.close_clinical", "lab.request", "prescription.create"];
const at = (minutes: number) => new Date(CLINIC_MORNING_MS + minutes * 60_000).toISOString();

function seed(state: MockState, permissions = DOCTOR) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.appointments = [];
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Bello", given_names: "Amina", sex: "female",
    date_of_birth: "1984-03-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [] }];
  state.services = [{ id: "s-ge", name: "Goutte épaisse", code: null, category: "laboratory", archived: false, row_version: 1,
    prices: [{ amount_minor: 2000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.labTests = [{ id: "lt-1", name: "Goutte épaisse", code: "GE", category: "parasitology", specimen_type: "blood", specimen_container: null,
    target_minutes: 60, service_id: "s-ge", version: 1, row_version: 1, archived: false, parameters: [] }] as unknown as MockState["labTests"];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 12, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: at(-30), called_at: at(-10), row_version: 3, with_name: "Aline Mbarga", with_membership_id: "m-owner",
    department_id: null, assigned_membership_id: null, service: "consultation", service_label: "C-012" });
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

test("Tests today: the patient waits with the same number, comes back with results, and the same note is finished", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation");
  await expect(page.getByTestId("consultation-line")).toContainText("C-012 · Consultation · Femme, 42 ans");
  await page.getByLabel("Motif de la visite").fill("Fièvre depuis 3 jours");
  await page.getByTestId("finish").click();
  const next = page.getByTestId("next-dialog");
  await next.getByTestId("next-tests_today").check();
  await next.getByTestId("next-confirm").click();
  // No test yet: it says so, and leads to "Add test".
  await expect(next.getByRole("alert")).toContainText("Il n’y a pas encore d’examen à faire");
  await next.getByRole("button", { name: "Ajouter un examen" }).click();
  await page.getByRole("option", { name: /Goutte épaisse/ }).first().click();
  await page.getByTestId("finish").click();
  await next.getByTestId("next-tests_today").check();
  await expect(next.getByTestId("next-confirm")).toHaveText("Envoyer au labo");
  await next.getByTestId("next-confirm").click();

  await expect(page).toHaveURL(/\/today$/);
  const card = page.getByTestId("board-col-waiting").getByTestId("queue-card");
  await expect(card.getByTestId("queue-number")).toHaveText("C-012");
  await expect(card.getByTestId("lab-wait")).toHaveText("Au labo");
  expect(state.notes[0]).toMatchObject({ status: "draft", draft: { complaint: "Fièvre depuis 3 jours" } });
  expect(state.labOrders).toHaveLength(1);

  // The lab confirms the result.
  Object.assign(state.labOrders[0]!, { gate_outcome: "covered" });
  Object.assign(state.labOrders[0]!.items[0]!, { status: "validated" });
  await page.reload();
  await expect(card.getByTestId("lab-wait")).toHaveText("Résultats prêts");
  // Start opens the consultation: the same note, still being written.
  await card.getByTestId("card-main").click();
  await expect(page).toHaveURL(/\/visits\/v-1\/notes/);
  await expect(page.getByLabel("Motif de la visite")).toHaveValue("Fièvre depuis 3 jours");
  await expect(page.getByTestId("test-line")).toContainText("Résultats prêts");
  expect(state.notes).toHaveLength(1);
});

test("Finish and sign later ends the visit and keeps the draft", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation&finish=1");
  await page.getByTestId("next-dialog").getByTestId("next-sign-later").click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("board-col-done")).toContainText("Bello Amina");
  expect(state.rpcCalls.find((c) => c.name === "finish_consultation")!.body).toMatchObject({ p_next: "finished", p_note: { sign: false } });
  expect(state.notes[0]!.status).toBe("draft");
});

test("the side column: last visit, all visits, and the medical history one press away", async ({ page }) => {
  const state = freshState();
  seed(state);
  state.visits.push({ ...state.visits[0]!, id: "v-0", ticket_number: 3, status: "clinically_closed", outcome: "home", service_label: "C-003",
    checked_in_at: at(-60 * 24 * 30), closed_at: at(-60 * 24 * 30), left_queue_at: at(-60 * 24 * 30), with_membership_id: null, with_name: null });
  await signIn(page, state);
  await page.goto("/visits/v-1/notes?start=consultation");
  const side = page.getByTestId("consultation-side");
  await expect(side.getByRole("link", { name: "Voir toutes les visites" })).toHaveAttribute("href", "/patients/p-1?tab=visits");
  await expect(side).toContainText("Pas encore demandé");
});

test("an older lab request in Backlog is the shared ticket, with its short number and its day", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "lab.worklist.read", "lab.specimen.manage", "lab.request", "queue.manage"]);
  Object.assign(state.visits[0]!, { status: "clinically_closed", outcome: "home", checked_in_at: at(-60 * 48), closed_at: at(-60 * 48),
    left_queue_at: at(-60 * 48), with_membership_id: null, with_name: null });
  state.labOrders.push({ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "consultation", urgent: false,
    clinical_info: null, prescriber: null, requested_by_me: false, created_at: at(-60 * 48), row_version: 1, gate_outcome: null, sent_to_payment_at: null,
    items: [{ id: "li-1", test_id: "lt-1", test_name: "Goutte épaisse", note: null, status: "requested", price_minor: 2000, billing: "draft",
      cancel_reason: null, row_version: 1, specimen_id: null, specimen_number: null, result_flag: null, result_version: 0, validated_version: 0 }] });
  await signIn(page, state);
  await page.goto("/today?view=backlog");
  const item = page.getByTestId("backlog-item");
  await expect(item.getByTestId("queue-number")).toHaveText("C-012");
  await expect(item).toContainText("Goutte épaisse");
  await expect(item).not.toContainText("KIN-LAB");
  await expect(item.getByTestId("backlog-open")).toHaveAttribute("href", "/lab/orders/lo-1");
});
