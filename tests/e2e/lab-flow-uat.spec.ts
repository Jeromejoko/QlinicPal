import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 2 (docs/feature-specs/uat-batch2-lab-flow.md): the doctor confirms results that are not normal, the bell,
// and urgent requests on the worklist. Synthetic names and numbers only.
const DOCTOR = ["patient.read", "queue.manage", "clinical.read", "clinical.write", "clinical.sign", "lab.request", "lab.result.read",
  "lab.result.confirm_abnormal"];
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "patient.read_basic"];

function seed(state: MockState, permissions: string[], roleKey: string) {
  state.hasClinic = true;
  state.roleKey = roleKey;
  state.permissions = permissions;
  const at = new Date(CLINIC_MORNING_MS).toISOString();
  state.patients = [
    { id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female", date_of_birth: "1980-03-01",
      dob_is_estimated: false, phone_primary: null, created_at: at, status: "active", ids: [] },
    { id: "p-2", patient_number: "ESP-000002", family_name: "Fictif", given_names: "Paul", sex: "male", date_of_birth: "1975-05-01",
      dob_is_estimated: false, phone_primary: null, created_at: at, status: "active", ids: [] },
  ];
  const visit = (id: string, patient: string, ticket: number, priority: string) => ({ id, patient_id: patient, ticket_number: ticket,
    visit_type: "consultation", priority, status: "in_care", waiting_for: "lab", checked_in_at: at, called_at: at, row_version: 3,
    with_name: "Dr Daniel", department_id: null, assigned_membership_id: null });
  state.visits.push(visit("v-1", "p-1", 7, "normal"), visit("v-2", "p-2", 8, "urgent"));
  state.labTests = [{ id: "lt-ge", name: "Goutte épaisse", code: null, section: "parasitology", sample_type: "blood", turnaround_hours: 2,
    service_id: null, archived: false, row_version: 1,
    parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] }];
  state.labSpecimens = [{ id: "sp-1", order_id: "lo-1", specimen_number: "KIN-S-2026-000001", sample_type: "blood", item_ids: ["li-1"],
    collected_at: at, collected_by_name: "Luc Labo", rejected_at: null, reject_reason: null, row_version: 1 }];
  state.labResults = { "li-1": [{ version: 1, values: [{ key: "result", name: "Résultat", kind: "choice", unit: null, value: "Positif",
    range: null, flag: "abnormal" }], flag: "abnormal", comment: null, entered_at: at, entered_by_name: "Luc Labo" }] };
  const item = (id: string, extra: Record<string, unknown>) => ({ id, test_id: "lt-ge", test_name: "Goutte épaisse", note: null,
    price_minor: 2000, billing: "to_pay", cancel_reason: null, specimen_id: null, specimen_number: null, result_version: 0,
    result_flag: null, validated_version: 0, row_version: 1, status: "requested", ...extra }) as MockState["labOrders"][number]["items"][number];
  state.labOrders = [
    { id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "consultation", urgent: false, clinical_info: null,
      prescriber: "Dr Daniel", requested_by_me: true, created_at: at, row_version: 3,
      items: [item("li-1", { status: "resulted", result_flag: "abnormal", result_version: 1, specimen_id: "sp-1",
        specimen_number: "KIN-S-2026-000001", billing: "paid", row_version: 3 })] },
    // An ordinary request for an urgent visit, not paid yet.
    { id: "lo-2", order_number: "KIN-LAB-2026-000002", visit_id: "v-2", source: "consultation", urgent: false, clinical_info: null,
      prescriber: "Dr Daniel", requested_by_me: true, created_at: new Date(CLINIC_MORNING_MS + 1000).toISOString(), row_version: 1,
      items: [item("li-2", {})] },
  ];
}

async function signIn(page: Page, state: MockState) {
  await page.addInitScript(() => { window.print = () => undefined; });
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("daniel@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("UAT-46 / UAT-56: the doctor is told in the bell and on Today, opens the result and confirms it", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR, "doctor");
  state.org.payment_timing = "before_doctor";
  const at = new Date(CLINIC_MORNING_MS).toISOString();
  state.notices = { clinician: true, timezone: "Africa/Douala", unseen: 1, latest_id: null, morning_summary: true, appointments: [],
    notices: [], lab_to_confirm: 1,
    lab: [{ order_id: "lo-3", order_number: "KIN-LAB-2026-000003", at, flag: "critical", all_done: true, patient_name: "Hélène Ngo Testa",
      new: true }] };
  await signIn(page, state);

  // Today: what waits for this doctor.
  await expect(page.getByRole("link", { name: /Résultats de labo à confirmer/ })).toBeVisible();

  // The bell: today's confirmed results of my requests, marked critical, and what waits for a doctor.
  await expect(page.getByTestId("notice-count")).toHaveText("1");
  await page.getByTestId("notice-bell").click();
  const lab = page.getByTestId("notice-lab");
  await expect(lab).toContainText("Résultat prêt : KIN-LAB-2026-000003");
  await expect(lab).toContainText("Critique");
  await expect(lab).toContainText("Hélène Ngo Testa");
  await expect(lab.getByRole("link")).toHaveAttribute("href", "/lab/orders/lo-3/report");
  // Lab notices alone have no appointment event: seen up to 0, which marks the lab ones seen.
  expect(state.rpcCalls.find((c) => c.name === "mark_notices_seen")?.body).toMatchObject({ p_up_to: 0 });
  await page.getByTestId("notice-lab-confirm").click();

  // The list of results to confirm.
  await expect(page.getByRole("heading", { name: "Résultats de labo à confirmer", level: 1 })).toBeVisible();
  const card = page.getByTestId("lab-order");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("lab-order-patient")).toHaveText("NGO TESTA Hélène");
  await expect(card).toContainText("Pas normal : un médecin confirme ce résultat.");
  await card.click();

  // The doctor checks and confirms it, then is back to an empty list.
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène", level: 1 })).toBeVisible();
  const ge = page.getByRole("article", { name: "Goutte épaisse" });
  await expect(ge).toContainText("Positif");
  await ge.getByRole("button", { name: "Confirmer le résultat" }).click();
  await expect(ge).toContainText("Confirmé par");
  await page.getByRole("link", { name: "← Résultats à confirmer" }).click();
  await expect(page.getByTestId("lab-confirm-empty")).toBeVisible();
});

test("UAT-44 / UAT-45: an urgent visit's request goes to Take sample, first and tagged, with the patient as headline", async ({ page }) => {
  const state = freshState();
  seed(state, LAB, "lab_technician");
  state.org.payment_timing = "before_doctor";
  state.labOrders[0]!.items[0]!.result_flag = "normal";
  await signIn(page, state);
  await page.goto("/lab");
  // UAT-40: the steps, in order, with the same names as on the request page.
  await expect(page.getByRole("tab")).toHaveText([/^En attente de paiement/, /^Prélever/, /^Saisir le résultat/, /^Vérifier le résultat/,
    /^Remettre le résultat/]);
  await expect(page.getByRole("tab", { name: "En attente de paiement (0)" })).toBeVisible();
  await page.getByRole("tab", { name: "Prélever (1)" }).click();
  const card = page.getByTestId("lab-order");
  await expect(card.getByTestId("lab-order-patient")).toHaveText("FICTIF Paul");
  await expect(card).toContainText("Urgent");
  await expect(card).not.toContainText("En attente de paiement");
  await card.click();
  await expect(page.getByTestId("lab-lifecycle").locator("[aria-current=step]")).toHaveText("Prélever");
  await expect(page.getByRole("form", { name: "Prélèvements à faire" })).toBeVisible();
});
