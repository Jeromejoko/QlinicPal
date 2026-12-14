import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UX restructure PR 6 and Today layout: Today, per role (09.01-09.05). Synthetic data only.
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
  state.patients = ["MBALLA FICTIF", "NGO FICTIVE", "ESSOMBA FICTIF"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: ["Paul", "Hélène", "Marc"][i]!,
    sex: i === 1 ? "female" : "male", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null,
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

test("reception: one main action, numbers with yesterday's comparison, today's patients, activity and the bell", async ({ page }) => {
  const state = as(RECEPTION, { reception: { waiting_triage: 2, waiting_doctor: 3, urgent_waiting: 1, in_care: 1, new_patients: 4,
    appointments: { to_come: 5, late: 1, arrived: 2, no_show: 0, cancelled: 0 } } });
  state.trends = { appointments: { today: 5, yesterday: 3 }, visits: { today: 4, yesterday: 4 }, no_shows: { today: 0, yesterday: 1 } };
  patients(state);
  state.appointments.push({ id: "a-1", patient_id: "p-3", membership_id: "m-doctor", starts_at: new Date().toISOString(),
    ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), appointment_type: "consultation", note: null, status: "booked",
    cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
  await signIn(page, state);
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Aline");
  await expect(page.getByRole("main").getByRole("link", { name: "Enregistrer une arrivée" })).toBeVisible();
  // No-shows are 0 today, so that card is left out.
  const numbers = page.getByTestId("today-numbers").getByRole("listitem");
  await expect(numbers).toHaveText(["Rendez-vous aujourd'hui5▲ 2 par rapport à hier", "Arrivés aujourd'hui4Comme hier",
    "En attente maintenant5"]);
  const list = page.getByRole("region", { name: "Patients du jour" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  // Urgent first, then by time; the appointment still to come says so.
  await expect(list.getByRole("listitem").nth(0)).toContainText("2 · NGO FICTIVE HélèneEn attenteUrgent");
  await expect(list.getByRole("listitem").nth(1)).toContainText("1 · MBALLA FICTIF PaulEn attente");
  await expect(list.getByRole("listitem").nth(2)).toContainText("ESSOMBA FICTIF MarcAttendu");
  await expect(list.getByRole("link", { name: "Voir tout le planning" })).toHaveAttribute("href", "/appointments");
  await expect(page.getByTestId("today-activity").getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("today-activity")).toContainText("MBALLA FICTIF Paul est arrivé(e)");
  // The bell counts what waits; opening it lists it.
  const bell = page.getByTestId("today-bell");
  await bell.getByRole("button", { name: "Notifications : 1" }).click();
  await bell.getByRole("link", { name: /Patients urgents en attente/ }).click();
  await expect(page).toHaveURL(/\/visits$/);
  // The old address still lands on Today.
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/today$/);
});

test("a doctor: call the next patient, four numbers, only who waits for a doctor, notes in the bell", async ({ page }) => {
  const state = as(["patient.read", "clinical.read", "clinical.write", "visit.assign", "queue.manage", "visit.close_clinical"],
    { clinical: { my_in_care: 1, waiting_doctor: 1, my_unsigned_notes: 2, my_lab_open: 0, my_lab_ready: 3 } });
  patients(state);
  await signIn(page, state);
  await expect(page.getByRole("main").getByRole("link", { name: "Appeler le patient suivant" })).toBeVisible();
  await expect(page.getByTestId("today-numbers").getByRole("listitem"))
    .toHaveText(["En attente du médecin1", "Avec moi maintenant1", /Résultats/, "Notes à signer2"]);
  // Nothing to compare with yesterday for "right now" figures.
  await expect(page.getByTestId("today-trend")).toHaveCount(0);
  const list = page.getByRole("region", { name: "Patients du jour" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("2 · NGO FICTIVE Hélène");
  await expect(page.getByTestId("today-bell").getByRole("button")).toHaveAccessibleName("Notifications : 2");
  expect(state.rpcCalls.find((c) => c.name === "list_chronic_due")!.body).toMatchObject({ p_within_days: 0 });
});

test("a nurse: record vitals, who waits for vitals, and vitals done against yesterday", async ({ page }) => {
  const state = as(["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "triage.record",
    "clinical.read", "clinical.write", "appointment.manage"],
  { reception: { waiting_triage: 2, waiting_doctor: 0, urgent_waiting: 0, in_care: 0, new_patients: 0,
    appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 } } });
  state.trends = { vitals: { today: 6, yesterday: 9 } };
  patients(state);
  await signIn(page, state);
  await expect(page.getByRole("main").getByRole("link", { name: "Prendre les constantes" })).toBeVisible();
  await expect(page.getByTestId("today-numbers").getByRole("listitem"))
    .toHaveText(["En attente des constantes2", "Constantes prises aujourd'hui6▼ 3 par rapport à hier"]);
  await expect(page.getByRole("region", { name: "Patients du jour" }).getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("today-bell")).toHaveCount(0);
});

test("the lab: its steps, its requests, and urgent requests in the bell", async ({ page }) => {
  const state = as(LAB, { lab: { waiting_sample: 4, waiting_result: 2, waiting_validation: 1, urgent_open: 1,
    validated_today: 6, turnaround_minutes: 52 } });
  state.trends = { lab_validated: { today: 6, yesterday: 4 } };
  await signIn(page, state);
  await expect(page.getByRole("main").getByRole("link", { name: "Ouvrir la liste de travail" })).toBeVisible();
  const numbers = page.getByTestId("today-numbers");
  await expect(numbers.getByRole("listitem")).toHaveText(["Prélèvements à faire4", "Résultats à saisir2", "Résultats à valider1",
    "Validés aujourd'hui6▲ 2 par rapport à hier"]);
  await expect(page.getByRole("region", { name: "Demandes d'examens" })).toContainText("Aucune demande en cours sur ce site.");
  await expect(page.getByTestId("today-bell").getByRole("button")).toHaveAccessibleName("Notifications : 1");
  await numbers.getByRole("link", { name: /Résultats à saisir/ }).click();
  await expect(page).toHaveURL(/\/lab$/);
});

test("a cashier: open the cashier, what they received against yesterday, and visits with where they are", async ({ page }) => {
  const state = as(["patient.read", "invoice.read", "invoice.create", "payment.record", "cash_session.open"]);
  state.trends = { received: { today: 85000, yesterday: 60000 }, payments: { today: 3, yesterday: 3 } };
  patients(state);
  await signIn(page, state);
  await expect(page.getByRole("main").getByRole("link", { name: "Ouvrir la caisse" })).toHaveAttribute("href", "/finance/cash");
  await expect(page.getByTestId("today-numbers").getByRole("listitem"))
    .toHaveText(["Encaissé par moi aujourd'hui85 000 FCFA▲ 25 000 FCFA par rapport à hier", "Paiements aujourd'hui3Comme hier"]);
  const list = page.getByRole("region", { name: "Patients du jour" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("link", { name: "Tout voir" })).toHaveAttribute("href", "/finance/invoices");
  expect(state.rpcCalls.some((c) => c.name === "list_queue")).toBe(false);
});

test("the owner: figures with yesterday's, zeros left out, and decisions in the bell", async ({ page }) => {
  const state = as(OWNER, {
    management: { visits_today: 12, visits_month: 240, patients_today: 3, patients_month: 51, lab_tests_today: 0,
      stock: { low: 2, expiring: 1 } },
    approvals: { expenses: 2, billing: 1 },
  });
  state.trends = { visits: { today: 12, yesterday: 10 }, received: { today: 85000, yesterday: 90000 },
    new_patients: { today: 3, yesterday: 0 } };
  await signIn(page, state);
  // Today is a working screen: Reports is in the menu, not on Today (backlog task 2).
  await expect(page.getByRole("main").getByRole("link", { name: "Voir les rapports" })).toHaveCount(0);
  // Lab tests are 0 today, so low stock moves up.
  await expect(page.getByTestId("today-numbers").getByRole("listitem")).toHaveText(["Visites aujourd'hui12▲ 2 par rapport à hier",
    "Encaissé aujourd'hui85 000 FCFA▼ 5 000 FCFA par rapport à hier", "Nouveaux patients aujourd'hui3▲ 3 par rapport à hier",
    "Articles sous le minimum2"]);
  // Each number opens its report for today (backlog task 4); low stock opens the stock alerts.
  const numbersList = page.getByTestId("today-numbers");
  await expect(numbersList.getByRole("link", { name: /Visites aujourd'hui/ })).toHaveAttribute("href", /\/reports\?report=volume&from=\d{4}-\d\d-\d\d&to=/);
  await expect(numbersList.getByRole("link", { name: /Encaissé aujourd'hui/ })).toHaveAttribute("href", /report=revenue/);
  await expect(numbersList.getByRole("link", { name: /Articles sous le minimum/ })).toHaveAttribute("href", "/stock/alerts");
  await numbersList.getByRole("link", { name: /Nouveaux patients aujourd'hui/ }).click();
  await expect(page).toHaveURL(/\/reports\?report=volume/);
  await expect(page.getByRole("button", { name: "Fréquentation" })).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  const bell = page.getByTestId("today-bell");
  // Closed until opened; kinds with nothing waiting are not listed.
  await expect(bell.getByRole("link")).toHaveCount(0);
  await bell.getByRole("button", { name: "Notifications : 3" }).click();
  await expect(bell.getByRole("link")).toHaveText(["Remises, annulations et remboursements1", "Dépenses2"]);
  await bell.getByRole("link", { name: /Dépenses/ }).click();
  await expect(page).toHaveURL(/\/finance\/expenses$/);
});

test("ADR 0006: the owner also runs the front desk: register a patient and check one in from Today", async ({ page }) => {
  await signIn(page, as([...OWNER, "patient.read", "patient.create", "visit.checkin", "queue.manage", "appointment.manage"]));
  const main = page.getByRole("main");
  // Checking in is the main (filled) button; registering stays secondary (backlog task 3).
  const checkIn = main.getByRole("link", { name: "Enregistrer une arrivée" });
  await expect(checkIn).toHaveAttribute("href", "/visits");
  await expect(checkIn).toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await expect(main.getByRole("link", { name: "Enregistrer un patient" })).not.toHaveClass(/(^|\s)bg-brand(\s|$)/);
  await main.getByRole("link", { name: "Enregistrer un patient" }).click();
  await expect(page).toHaveURL(/\/patients\/new$/);
});

test("ADR 0006: without the front-desk permissions the owner's Today has no action buttons", async ({ page }) => {
  await signIn(page, as(OWNER));
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Voir les rapports" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Enregistrer un patient" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Enregistrer une arrivée" })).toHaveCount(0);
});

test("01.02: the owner sees what is left to set up, follows a step, and can hide the list", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["prices"] };
  state.facility.phone = "+237 600 000 000";
  await signIn(page, state);
  const list = page.getByTestId("setup-checklist");
  // Folded into one small button until clicked (backlog task 5).
  await expect(list.getByRole("heading", { name: "Configurez votre clinique" })).toHaveCount(0);
  await list.getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await expect(list.getByRole("heading", { name: "Configurez votre clinique" })).toBeVisible();
  // Phone set + prices marked + the mock's team: 3 done.
  await expect(list).toContainText("3 sur 9 terminées");
  await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  // Done steps are ticked, not links; open steps open their page.
  await expect(list.getByRole("link", { name: /Fixer le prix/ })).toHaveCount(0);
  await list.getByRole("link", { name: /Définir les horaires des médecins/ }).click();
  await expect(page).toHaveURL(/\/appointments\?view=hours$/);

  await page.getByRole("link", { name: "Aujourd'hui" }).first().click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Replier" }).click();
  await expect(page.getByRole("heading", { name: "Configurez votre clinique" })).toHaveCount(0);
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Terminer la configuration · 3/9" }).click();
  await page.getByTestId("setup-checklist").getByRole("button", { name: "Masquer cette liste" }).click();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "dismiss_setup_checklist")).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is hidden once everything is done", async ({ page }) => {
  const state = as(OWNER);
  state.setup = { done: ["clinic_details", "departments", "prices", "medicine_prices", "reagents", "team", "opening_hours", "first_patient", "first_visit"] };
  const answered = page.waitForResponse((r) => r.url().endsWith("/rpc/setup_progress"));
  await signIn(page, state);
  await answered;
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});

test("01.02: the setup list is never shown to roles that cannot manage the clinic", async ({ page }) => {
  await signIn(page, as(RECEPTION, { reception: { waiting_triage: 0, waiting_doctor: 0, urgent_waiting: 0, in_care: 0, new_patients: 0,
    appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 } } }));
  await expect(page.getByRole("region", { name: "Patients du jour" })).toBeVisible();
  // Every figure is 0, so no number card is shown.
  await expect(page.getByTestId("today-numbers")).toHaveCount(0);
  await expect(page.getByTestId("setup-checklist")).toHaveCount(0);
});
