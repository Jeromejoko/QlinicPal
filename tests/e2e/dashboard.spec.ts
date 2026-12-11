import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UX restructure PR 6: Today, per role (09.01-09.05). Counts and the role's own list only, synthetic data only.
const RECEPTION = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "appointment.manage", "invoice.read"];
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "stock.read"];
const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "finance.reports.read", "stock.read",
  "expense.approve", "discount.approve", "invoice.void", "refund.issue", "stock.adjust.approve", "cash_session.reconcile"];

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

function as(permissions: string[], dashboard: MockState["dashboard"] = {}) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.dashboard = dashboard;
  return state;
}

const patients = (state: MockState) => {
  state.patients = ["MBALLA FICTIF", "NGO FICTIVE"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: i ? "Hélène" : "Paul",
    sex: i ? "female" : "male", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null,
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
  const now = new Date().toISOString();
  state.visits = [
    { id: "v-1", patient_id: "p-1", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in",
      waiting_for: "triage", checked_in_at: now, called_at: null, row_version: 1, with_name: null, department_id: null,
      assigned_membership_id: null },
    { id: "v-2", patient_id: "p-2", ticket_number: 2, visit_type: "consultation", priority: "urgent", status: "checked_in",
      waiting_for: "doctor", checked_in_at: now, called_at: null, row_version: 1, with_name: null, department_id: null,
      assigned_membership_id: null },
  ];
};

test("reception lands on Today: three actions, four numbers and the waiting room", async ({ page }) => {
  const state = as(RECEPTION, { reception: { waiting_triage: 2, waiting_doctor: 3, urgent_waiting: 1, in_care: 1, new_patients: 4,
    appointments: { to_come: 5, late: 1, arrived: 2, no_show: 0, cancelled: 0 } } });
  patients(state);
  await signIn(page, state);
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("group", { name: "Actions rapides" }).getByRole("link"))
    .toHaveText(["Enregistrer une arrivée", "Enregistrer un patient", "Prendre rendez-vous"]);
  const numbers = page.getByTestId("today-numbers").getByRole("listitem");
  await expect(numbers).toHaveCount(4);
  await expect(numbers).toHaveText(["En attente du tri2", "En attente du médecin3", "Urgents en attente1", "Rendez-vous à venir5"]);
  const list = page.getByRole("region", { name: "En attente maintenant" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  // Urgent first, as in the queue.
  await expect(list.getByRole("listitem").nth(0)).toContainText("2 · NGO FICTIVE HélèneUrgent");
  await expect(list.getByRole("listitem").nth(1)).toContainText("1 · MBALLA FICTIF Paul");
  // Nothing waits for this role's decision, so the section is not there.
  await expect(page.getByTestId("today-decisions")).toHaveCount(0);
  await page.getByTestId("today-numbers").getByRole("link", { name: /Rendez-vous à venir/ }).click();
  await expect(page).toHaveURL(/\/appointments$/);
  // The old address still lands on Today.
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/today$/);
});

test("a doctor sees who waits for a doctor and how many chronic patients are due", async ({ page }) => {
  const state = as(["patient.read", "clinical.read", "clinical.write", "visit.assign", "queue.manage"],
    { clinical: { my_in_care: 1, waiting_doctor: 1, my_unsigned_notes: 2, my_lab_open: 0, my_lab_ready: 3 } });
  patients(state);
  await signIn(page, state);
  await expect(page.getByRole("group", { name: "Actions rapides" }).getByRole("link"))
    .toHaveText(["Ouvrir la file d'attente", "Chercher un patient", "Suivi chronique"]);
  await expect(page.getByTestId("today-numbers").getByRole("listitem"))
    .toHaveText(["En attente du médecin1", "Mes notes non signées2", /Résultats/, "Suivis chroniques à revoir0"]);
  // Only the visit waiting for a doctor.
  const list = page.getByRole("region", { name: "En attente d'un médecin ou en consultation" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("2 · NGO FICTIVE Hélène");
  expect(state.rpcCalls.find((c) => c.name === "list_chronic_due")!.body).toMatchObject({ p_within_days: 0 });
});

test("the lab sees its four steps", async ({ page }) => {
  await signIn(page, as(LAB, { lab: { waiting_sample: 4, waiting_result: 2, waiting_validation: 1, urgent_open: 1,
    validated_today: 6, turnaround_minutes: 52 } }));
  const numbers = page.getByTestId("today-numbers");
  await expect(numbers.getByRole("listitem")).toHaveText(["En attente de prélèvement4", "En attente de résultat2",
    "En attente de validation1", "Examens urgents en cours1"]);
  await expect(page.getByRole("region", { name: "Demandes d'examens en cours" })).toContainText("Aucune demande en cours sur ce site.");
  await numbers.getByRole("link", { name: /En attente de résultat/ }).click();
  await expect(page).toHaveURL(/\/lab$/);
});

test("the owner sees four numbers, and what waits for a decision stays closed until opened", async ({ page }) => {
  const state = as(OWNER, {
    management: { visits_today: 12, visits_month: 240, patients_today: 3, patients_month: 51, lab_tests_today: 9,
      stock: { low: 2, expiring: 1 } },
    approvals: { expenses: 2, billing: 1 },
  });
  state.reports = {
    finance_statement: { currency: "XAF", received_minor: 85000, reversed_minor: 0, refunded_minor: 5000, net_revenue_minor: 80000,
      expenses: [], expenses_minor: 15000, result_minor: 65000, billed: [], discounts_minor: 0 },
  };
  await signIn(page, state);
  await expect(page.getByTestId("today-numbers").getByRole("listitem")).toHaveText(["Visites aujourd'hui12",
    "Nouveaux patients aujourd'hui3", "Encaissé aujourd'hui85 000 FCFA", "Articles sous le minimum2"]);
  const decisions = page.getByTestId("today-decisions");
  await expect(decisions).toContainText("À décider 3");
  // Closed: the kinds are hidden until opened; kinds with nothing waiting are not listed.
  await expect(decisions.getByRole("link", { name: /Dépenses/ })).toBeHidden();
  await decisions.getByText("À décider").click();
  await expect(decisions.getByRole("link")).toHaveText(["Remises, annulations et remboursements1", "Dépenses2"]);
  await decisions.getByRole("link", { name: /Dépenses/ }).click();
  await expect(page).toHaveURL(/\/finance\/expenses$/);
});

test("01.02: the owner sees what is left to set up, follows a step, and can hide the list", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["prices"] };
  state.facility.phone = "+237 600 000 000";
  await signIn(page, state);
  const list = page.getByTestId("setup-checklist");
  await expect(list.getByRole("heading", { name: "Configurez votre clinique" })).toBeVisible();
  // Phone set + prices marked + the mock's team: 3 done.
  await expect(list).toContainText("3 sur 7 terminées");
  await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  // Done steps are ticked, not links; open steps open their page.
  await expect(list.getByRole("link", { name: /Fixer le prix/ })).toHaveCount(0);
  await list.getByRole("link", { name: /Définir les horaires des médecins/ }).click();
  await expect(page).toHaveURL(/\/appointments\?view=hours$/);

  await page.getByRole("link", { name: "Aujourd'hui" }).first().click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Masquer cette liste" }).click();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "dismiss_setup_checklist")).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is hidden once everything is done", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["clinic_details", "departments", "prices", "team", "opening_hours", "first_patient", "first_visit"] };
  const answered = page.waitForResponse((r) => r.url().endsWith("/rpc/setup_progress"));
  await signIn(page, state);
  await answered;
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is never shown to roles that cannot manage the clinic", async ({ page }) => {
  await signIn(page, as(RECEPTION, { reception: { waiting_triage: 0, waiting_doctor: 0, urgent_waiting: 0, in_care: 0, new_patients: 0,
    appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 } } }));
  await expect(page.getByTestId("today-numbers")).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});
