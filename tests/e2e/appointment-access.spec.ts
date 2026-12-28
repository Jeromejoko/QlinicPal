import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Future appointments, part 2 (docs/feature-specs/appointment-access.md): the next appointment under each search
// result, and the Appointments block of the patient page (upcoming with Move, Cancel, Take payment; past with what
// happened). Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const CASHIER = ["patient.read", "invoice.read", "payment.record"];

/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(CLINIC_MORNING_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

type Appt = MockState["appointments"][number];
const appt = (id: string, patient: string, startsAt: string, over: Partial<Appt> = {}): Appt => ({
  id, patient_id: patient, membership_id: "m-doctor", starts_at: startsAt,
  ends_at: new Date(new Date(startsAt).getTime() + 30 * 60_000).toISOString(), appointment_type: "consultation", note: null,
  status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1, ...over,
});

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.checkInServices = { consultation: "svc-1", follow_up: "svc-1" };
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
  state.patients = [["ACHU", "Kevin"], ["ACHU", "Fictive"]].map(([family, given], i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family!, given_names: given!, sex: i % 2 ? "female" : "male",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
  state.appointments = [
    appt("a-later", "p-1", at(day(9), "15:00"), { appointment_type: "follow_up" }),
    appt("a-next", "p-1", at(day(2), "10:00"), { note: "Résultats", pay_choice: "paid", paid_minor: 5000, money: "held" }),
    appt("a-done", "p-1", at(day(-20), "09:00"), { status: "checked_in" }),
    appt("a-missed", "p-1", at(day(-10), "09:00"), { status: "no_show" }),
    appt("a-cancelled", "p-1", at(day(-5), "09:00"), { status: "cancelled", cancel_reason: "patient_request" }),
  ];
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

test("search from the top bar shows each patient's next appointment as a second line", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.getByRole("combobox", { name: "Recherche rapide de patient" }).fill("Achu");
  await page.getByRole("combobox", { name: "Recherche rapide de patient" }).press("Enter");
  const kevin = page.getByRole("row").filter({ hasText: "ACHU Kevin" });
  await expect(kevin.getByTestId("next-appointment")).toContainText("Prochain rendez-vous :");
  await expect(kevin.getByTestId("next-appointment")).toContainText("10:00 · Dr Daniel");
  // The other ACHU has no appointment: no second line.
  await expect(page.getByRole("row").filter({ hasText: "ACHU Fictive" }).getByTestId("next-appointment")).toHaveCount(0);
});

test("people who cannot see appointments get no second line", async ({ page }) => {
  const state = freshState();
  seed(state, CASHIER);
  await signIn(page, state);
  await page.goto("/patients?q=Achu");
  await expect(page.getByRole("row").filter({ hasText: "ACHU Kevin" })).toBeVisible();
  await expect(page.getByTestId("next-appointment")).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "next_appointments")).toBe(false);
});

test("patient page: upcoming soonest first with how it is paid, past with what happened", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=appointments");
  const upcoming = page.getByTestId("upcoming-appointment");
  await expect(upcoming).toHaveCount(2);
  await expect(upcoming.nth(0)).toContainText("10:00");
  await expect(upcoming.nth(0)).toContainText("Dr Daniel · Consultation · Note : Résultats");
  await expect(upcoming.nth(0).getByTestId("upcoming-payment")).toContainText("Payé");
  // Paid: no Take payment, but Move and Cancel.
  await expect(upcoming.nth(0).getByTestId("upcoming-take-payment")).toHaveCount(0);
  await expect(upcoming.nth(1)).toContainText("15:00");
  await expect(upcoming.nth(1).getByTestId("upcoming-payment")).toContainText("Non défini");
  await expect(upcoming.nth(1).getByTestId("upcoming-take-payment")).toHaveText("Encaisser");

  const past = page.getByTestId("past-appointment");
  await expect(past).toHaveCount(3);
  await expect(past.nth(0)).toContainText("Annulé");
  await expect(past.nth(1)).toContainText("Non venu");
  await expect(past.nth(2)).toContainText("Terminé");
});

test("patient page: Move opens the booking form prefilled and keeps the payment; Cancel asks refund or credit", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=appointments");
  const first = page.getByTestId("upcoming-appointment").nth(0);
  await first.getByRole("button", { name: /^Déplacer/ }).click();
  const move = page.getByRole("form", { name: "Déplacer à un autre moment" });
  await expect(move.getByLabel("Jour")).toHaveValue(day(2));
  await move.getByRole("button", { name: "11:30" }).click();
  await move.getByRole("button", { name: "Déplacer à 11:30 avec Dr Daniel" }).click();
  await expect(page.getByText("Rendez-vous déplacé.")).toBeVisible();
  await expect(page.getByTestId("upcoming-appointment").nth(0)).toContainText("11:30");
  await expect(page.getByTestId("upcoming-appointment").nth(0).getByTestId("upcoming-payment")).toContainText("Payé");
  expect(state.rpcCalls.find((c) => c.name === "reschedule_appointment")!.body)
    .toMatchObject({ p_appointment_id: "a-next", p_starts_at: at(day(2), "11:30") });

  await page.getByTestId("upcoming-appointment").nth(0).getByRole("button", { name: /^Annuler le rendez-vous/ }).click();
  const cancel = page.getByRole("form", { name: "Annuler le rendez-vous" });
  await cancel.getByTestId("cancel-money-refund").check();
  await cancel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
  await expect(page.getByText("Une demande de remboursement a été envoyée en Finance.")).toBeVisible();
  await expect(page.getByTestId("upcoming-appointment")).toHaveCount(1);
  await expect(page.getByTestId("past-appointment").filter({ hasText: "Annulé" })).toHaveCount(2);
});

test("patient page: Take payment on a later appointment stores Free", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=appointments");
  const later = page.getByTestId("upcoming-appointment").nth(1);
  await later.getByTestId("upcoming-take-payment").click();
  await page.getByTestId("prepay-dialog").getByTestId("prepay-choice-free").click();
  await expect(page.getByText("Paiement enregistré.")).toBeVisible();
  await expect(page.getByTestId("upcoming-appointment").nth(1).getByTestId("upcoming-payment")).toContainText("Gratuit");
  expect(state.rpcCalls.find((c) => c.name === "set_appointment_payment")!.body)
    .toMatchObject({ p_appointment_id: "a-later", p_choice: "free" });
});
