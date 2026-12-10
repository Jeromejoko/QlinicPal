import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 21: role dashboards (09.01-09.05). Counts only, synthetic data only.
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
  await expect(page.getByRole("heading", { name: "Tableau de bord" })).toBeVisible();
}

function as(permissions: string[], dashboard: MockState["dashboard"] = {}) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.dashboard = dashboard;
  return state;
}

test("reception lands on today's waiting room and appointments, and a figure opens the list", async ({ page }) => {
  await signIn(page, as(RECEPTION, { reception: { waiting_triage: 2, waiting_doctor: 3, urgent_waiting: 1, in_care: 1, new_patients: 4,
    appointments: { to_come: 5, late: 1, arrived: 2, no_show: 0, cancelled: 0 } } }));
  await expect(page).toHaveURL(/\/dashboard$/);
  const reception = page.getByTestId("dash-reception");
  await expect(reception).toContainText("En attente du tri2");
  await expect(reception).toContainText("En attente du médecin3");
  await expect(reception).toContainText("Urgents en attente1");
  await expect(reception).toContainText("Rendez-vous à venir5");
  await expect(reception).toContainText("Nouveaux patients4");
  // Only the sections this role may see.
  await expect(page.getByTestId("dash-lab")).toHaveCount(0);
  await expect(page.getByTestId("dash-management")).toHaveCount(0);
  await expect(page.getByTestId("dash-finance")).toHaveCount(0);
  await expect(page.getByTestId("dash-approvals")).toHaveCount(0);

  await reception.getByRole("link", { name: /Rendez-vous en retard/ }).click();
  await expect(page).toHaveURL(/\/appointments$/);
});

test("the lab sees its worklist by step", async ({ page }) => {
  await signIn(page, as(LAB, { lab: { waiting_sample: 4, waiting_result: 2, waiting_validation: 1, urgent_open: 1,
    validated_today: 6, turnaround_minutes: 52 } }));
  const lab = page.getByTestId("dash-lab");
  await expect(lab).toContainText("En attente de prélèvement4");
  await expect(lab).toContainText("En attente de validation1");
  await expect(lab).toContainText("Validés aujourd'hui6");
  await expect(lab).toContainText("Délai moyen de validation aujourd'hui52 min");
  await expect(page.getByTestId("dash-reception")).toHaveCount(0);
  await lab.getByRole("link", { name: /En attente de résultat/ }).click();
  await expect(page).toHaveURL(/\/lab$/);
});

test("the owner sees the clinic's activity, money and what waits for a decision", async ({ page }) => {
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
  const management = page.getByTestId("dash-management");
  await expect(management).toContainText("Visites aujourd'hui12");
  await expect(management).toContainText("Visites ce mois-ci240");
  await expect(management).toContainText("Articles sous le minimum2");
  const money = page.getByTestId("dash-finance");
  await expect(money).toContainText("Encaissé aujourd'hui85 000 FCFA");
  await expect(money).toContainText("Recette nette ce mois-ci80 000 FCFA");
  await expect(money).toContainText("Dû par les patients (0 factures)0 FCFA");
  const approvals = page.getByTestId("dash-approvals");
  await expect(approvals).toContainText("Dépenses2");
  await expect(approvals).toContainText("Remises, annulations et remboursements1");
  await expect(approvals).toContainText("Inventaires0");
  await approvals.getByRole("link", { name: /Dépenses/ }).click();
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

  await page.getByRole("link", { name: "Tableau de bord" }).first().click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Masquer cette liste" }).click();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "dismiss_setup_checklist")).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Tableau de bord" })).toBeVisible();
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
  await expect(page.getByTestId("dash-reception")).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});
