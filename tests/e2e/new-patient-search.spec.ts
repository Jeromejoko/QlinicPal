import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Part D (docs/feature-specs/new-patient-search.md): "+ New patient" with a live duplicate check, "Age or date of
// birth", and the appointment search with Confirm, Reschedule and Cancel. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];

/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(CLINIC_MORNING_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

function seed(permissions = RECEPTION) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{
    id: "p-1", patient_number: "ESP-000001", family_name: "NGO TESTA", given_names: "Hélène", sex: "female", date_of_birth: "1990-01-01",
    dob_is_estimated: false, phone_primary: "+237699000001", created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [],
  }];
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
  state.appointments = [{
    id: "a-1", patient_id: "p-1", membership_id: "m-doctor", starts_at: at(day(2), "10:00"), ends_at: at(day(2), "10:30"),
    appointment_type: "consultation", note: null, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1,
  }];
  return state;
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

test("+ New patient opens the form without a search; a known phone is offered while typing", async ({ page }) => {
  const state = seed();
  await signIn(page, state);
  await page.goto("/appointments/book");
  const form = page.getByRole("form", { name: "Prendre rendez-vous" });
  await form.getByTestId("new-patient").click();
  const quick = form.getByRole("region", { name: "Nouveau patient" });
  await expect(form.getByTestId("new-patient")).toHaveCount(0);
  await quick.getByLabel("Téléphone").fill("699 00 00 01");
  await expect(quick.getByTestId("quick-match")).toHaveText(/Correspondance possible : NGO TESTA Hélène, ESP-000001 – utiliser ce patient \?/);
  await quick.getByTestId("quick-match").getByRole("button", { name: "Utiliser ce patient" }).click();
  await expect(form.getByRole("region", { name: "Nouveau patient" })).toHaveCount(0);
  await expect(form).toContainText("NGO TESTA Hélène");
  expect(state.rpcCalls.filter((c) => c.name === "register_patient")).toHaveLength(0);
});

test("Age or date of birth: an age, then a date, are registered as such", async ({ page }) => {
  const state = seed();
  await signIn(page, state);
  await page.goto("/appointments/book");
  const form = page.getByRole("form", { name: "Prendre rendez-vous" });
  await form.getByTestId("new-patient").click();
  const quick = form.getByRole("region", { name: "Nouveau patient" });
  await quick.getByLabel("Nom complet").fill("FOUDA Marie");
  await quick.getByLabel("Téléphone").fill("677 12 34 56");
  await quick.getByLabel("Âge ou date de naissance").fill("31/02/1985");
  await quick.getByRole("button", { name: "Enregistrer et choisir" }).click();
  await expect(quick).toContainText("Saisissez un âge, une année ou une date comme 12/05/1985.");
  await quick.getByLabel("Âge ou date de naissance").fill("12/05/1985");
  await quick.getByRole("button", { name: "Enregistrer et choisir" }).click();
  await expect(form).toContainText("FOUDA Marie");
  expect(state.rpcCalls.find((c) => c.name === "register_patient")!.body)
    .toMatchObject({ p_date_of_birth: "1985-05-12", p_estimated_age_years: null, p_phone_primary: "+237677123456" });
});

test("appointment search: a phone in any form finds the appointment; Confirm, then Reschedule in place", async ({ page }) => {
  const state = seed();
  await signIn(page, state);
  await page.goto("/appointments");
  await page.getByTestId("search-open").click();
  const search = page.getByTestId("appointment-search");
  await search.getByLabel("Trouver un rendez-vous").fill("00237 699 00 00 01"); // results come as you type
  const row = search.getByTestId("find-appointment");
  await expect(search.getByTestId("find-patient")).toContainText("NGO TESTA Hélène");
  await expect(row).toContainText("10:00 · Dr Daniel ·");
  await expect(row.getByTestId("find-status")).toHaveText("Réservé");
  expect(state.rpcCalls.find((c) => c.name === "search_upcoming_appointments")!.body).toMatchObject({ p_query: "+237699000001" });

  await row.getByRole("button", { name: /^Confirmer/ }).click();
  await expect(search.getByRole("status")).toHaveText("Rendez-vous confirmé.");
  await expect(row.getByTestId("find-status")).toHaveText("Confirmé");
  await expect(row.getByRole("button", { name: /^Confirmer/ })).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "confirm_appointment")!.body).toMatchObject({ p_appointment_id: "a-1", p_row_version: 1 });

  await row.getByRole("button", { name: /^Reporter/ }).click();
  const move = row.getByRole("form", { name: "Déplacer à un autre moment" });
  await move.getByRole("button", { name: "11:30" }).click();
  await move.getByRole("button", { name: "Déplacer à 11:30 avec Dr Daniel" }).click();
  await expect(search.getByRole("status")).toHaveText("Rendez-vous déplacé.");
  // Moved: booked again, to confirm again.
  await expect(search.getByTestId("find-appointment")).toContainText("11:30 · Dr Daniel ·");
  await expect(search.getByTestId("find-status")).toHaveText("Réservé");

  await search.getByTestId("find-appointment").getByRole("button", { name: /^Annuler/ }).click();
  await search.getByRole("button", { name: "Annuler le rendez-vous" }).last().click();
  await expect(search.getByRole("status")).toHaveText("Rendez-vous annulé.");
  await expect(search.getByTestId("find-patient")).toContainText("Aucun rendez-vous à venir pour NGO TESTA Hélène.");
  await expect(search.getByTestId("find-patient").getByRole("link", { name: "Réserver" }))
    .toHaveAttribute("href", /\/appointments\/book\?patient=p-1/);
});

test("nobody found: No upcoming appointment, Book now and + New patient filled from the search", async ({ page }) => {
  const state = seed();
  await signIn(page, state);
  await page.goto("/appointments");
  await page.getByTestId("search-open").click();
  const search = page.getByTestId("appointment-search");
  await search.getByLabel("Trouver un rendez-vous").fill("699 55 44 33");
  const empty = search.getByTestId("find-empty");
  await expect(empty).toContainText("Aucun rendez-vous à venir");
  await expect(empty.getByRole("link", { name: "Réserver" })).toHaveAttribute("href", "/appointments/book");
  await empty.getByRole("link", { name: "+ Nouveau patient" }).click();
  await expect(page).toHaveURL(/\/appointments\/book\?new=699/);
  const quick = page.getByRole("region", { name: "Nouveau patient" });
  await expect(quick.getByLabel("Téléphone")).toHaveValue("699 55 44 33");
});

test("in English", async ({ page }) => {
  const state = seed();
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByRole("group", { name: "Langue" }).getByRole("button", { name: "English" }).click();
  await page.getByLabel("Email", { exact: true }).fill("aline@example.test");
  await page.getByLabel("Password", { exact: true }).fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible();
  await page.goto("/appointments");
  await page.getByTestId("search-open").click();
  const search = page.getByTestId("appointment-search");
  await search.getByLabel("Find an appointment").fill("Testa");
  await expect(search.getByTestId("find-status")).toHaveText("Booked");
  await expect(search.getByTestId("find-appointment").getByRole("button", { name: /^Confirm/ })).toBeVisible();
});
