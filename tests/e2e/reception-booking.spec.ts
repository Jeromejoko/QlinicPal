import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Reception flow A (docs/feature-specs/reception-booking.md): one appointment length, register a caller from the
// booking form, "Incomplete" records. Synthetic patients only.
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
const OWNER = [...RECEPTION, "clinic.settings.manage", "staff.manage"];

function seed(permissions: string[]) {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{
    id: "p-1", patient_number: "ESP-000001", family_name: "NGO TESTA", given_names: "Hélène", sex: "female", date_of_birth: "1990-01-01",
    dob_is_estimated: false, phone_primary: "+237670000001", created_at: new Date(2026, 0, 1).toISOString(), status: "active", ids: [],
  }];
  state.members.push({ id: "m-doctor", user_id: "u-doctor", status: "active", job_title: null, full_name: "Dr Daniel", roles: ["doctor"] });
  state.schedules.push({ membership_id: "m-doctor", slot_minutes: 20, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "08:00", end: "18:00" })) });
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

async function search(page: Page, query: string) {
  const form = page.getByRole("form", { name: "Prendre rendez-vous" });
  await form.getByLabel("Trouver le patient").fill(query);
  return form;
}

test("Settings → Appointments: the owner picks one length for the clinic; opening hours are there too", async ({ page }) => {
  const state = seed(OWNER);
  await signIn(page, state);
  await page.goto("/settings/appointments");
  const slot = page.getByRole("form", { name: "Durée des rendez-vous" });
  const select = slot.getByLabel("Durée d'un rendez-vous");
  await expect(select).toHaveValue("20");
  await expect(select.getByRole("option")).toHaveText(["15 min", "20 min", "30 min", "45 min", "60 min"]);
  await expect(slot.getByRole("button", { name: "Enregistrer la durée" })).toBeDisabled();
  await select.selectOption("30");
  await slot.getByRole("button", { name: "Enregistrer la durée" }).click();
  await expect(page.getByText("Modifications enregistrées.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "set_appointment_slot_minutes")!.body).toMatchObject({ p_minutes: 30 });
  expect(state.schedules[0]!.slot_minutes).toBe(30);
  await expect(page.getByRole("form", { name: "Horaires d'ouverture" })).toBeVisible();
});

test("Settings → Appointments is not offered to reception", async ({ page }) => {
  await signIn(page, seed(RECEPTION));
  await page.goto("/settings/appointments");
  await expect(page).not.toHaveURL(/\/settings\/appointments$/);
  await expect(page.getByRole("form", { name: "Durée des rendez-vous" })).toHaveCount(0);
});

test("patient not found: register them from the booking form, then they are chosen and marked Incomplete", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  await page.goto("/appointments/book");
  const form = await search(page, "Fouda");
  await expect(form).not.toContainText("Enregistrez-le d'abord");
  await form.getByRole("button", { name: "Enregistrer « Fouda » comme nouveau patient" }).click();
  const quick = form.getByRole("region", { name: "Nouveau patient" });
  await expect(quick.getByLabel("Nom complet")).toHaveValue("Fouda");
  // One word is not enough; the phone is required.
  await quick.getByRole("button", { name: "Enregistrer et choisir" }).click();
  await expect(quick).toContainText("Saisissez le nom de famille et au moins un prénom.");
  await expect(quick).toContainText("Saisissez un numéro de téléphone.");
  await quick.getByLabel("Nom complet").fill("FOUDA Marie Claire");
  await quick.getByLabel("Téléphone").fill("699 11 22 33");
  await quick.getByLabel("Sexe").selectOption("female");
  await quick.getByLabel("Âge ou date de naissance").fill("1985");
  await quick.getByRole("button", { name: "Enregistrer et choisir" }).click();

  // Chosen on the same booking form, with the Incomplete badge.
  await expect(page).toHaveURL(/\/appointments\/book$/);
  await expect(form.getByRole("region", { name: "Nouveau patient" })).toHaveCount(0);
  await expect(form).toContainText("FOUDA Marie Claire");
  await expect(form.getByTestId("patient-incomplete")).toContainText("IncompletPas d'adresseCompléter le dossier");
  expect(state.rpcCalls.filter((c) => c.name === "register_patient")).toHaveLength(1);
  expect(state.rpcCalls.find((c) => c.name === "register_patient")!.body).toMatchObject({
    p_family_name: "FOUDA", p_given_names: "Marie Claire", p_sex: "female", p_phone_primary: "+237699112233",
    p_date_of_birth: null, p_estimated_age_years: new Date(CLINIC_MORNING_MS).getFullYear() - 1985, p_address_text: null,
  });

  // "Complete the record" opens the details form on the record, which also shows Incomplete.
  await form.getByRole("link", { name: "Compléter le dossier" }).click();
  await expect(page).toHaveURL(/\/patients\/p-2\?edit=details$/);
  await expect(page.getByTestId("profile-incomplete")).toHaveText("Incomplet");
  await expect(page.getByLabel("Adresse")).toBeVisible();
});

test("the same phone: the existing patient is offered instead of a second record", async ({ page }) => {
  const state = seed(RECEPTION);
  await signIn(page, state);
  await page.goto("/appointments/book");
  const form = await search(page, "Kamga");
  await form.getByRole("button", { name: "Enregistrer « Kamga » comme nouveau patient" }).click();
  const quick = form.getByRole("region", { name: "Nouveau patient" });
  await quick.getByLabel("Nom complet").fill("KAMGA Jean");
  await quick.getByLabel("Téléphone").fill("670 00 00 01");
  await quick.getByRole("button", { name: "Enregistrer et choisir" }).click();
  // UAT-27: who it is (name, number, phone) before saving; families share phones, so Register anyway stays.
  const same = quick.getByTestId("same-patient");
  await expect(same).toContainText("Ce patient est peut-être déjà enregistré");
  await expect(same.getByTestId("same-patient-row")).toContainText("NGO TESTA Hélène");
  await expect(same.getByTestId("same-patient-row")).toContainText("ESP-000001");
  await expect(same.getByRole("button", { name: "Enregistrer quand même" })).toBeVisible();
  await same.getByRole("button", { name: "Utiliser ce patient" }).click();
  await expect(form).toContainText("NGO TESTA Hélène");
  await expect(form.getByTestId("patient-incomplete")).toHaveCount(0);
  expect(state.rpcCalls.filter((c) => c.name === "register_patient")).toHaveLength(0);
});

test("a phone number typed in the search fills the phone field; Cancel closes the form", async ({ page }) => {
  await signIn(page, seed(RECEPTION));
  await page.goto("/appointments/book");
  const form = await search(page, "699 55 44 33");
  await form.getByRole("button", { name: "Enregistrer « 699 55 44 33 » comme nouveau patient" }).click();
  const quick = form.getByRole("region", { name: "Nouveau patient" });
  await expect(quick.getByLabel("Téléphone")).toHaveValue("699 55 44 33");
  await expect(quick.getByLabel("Nom complet")).toHaveValue("");
  await quick.getByRole("button", { name: "Annuler" }).click();
  await expect(form.getByRole("region", { name: "Nouveau patient" })).toHaveCount(0);
});

test("without the right to register patients, the old message stays", async ({ page }) => {
  await signIn(page, seed(RECEPTION.filter((p) => p !== "patient.create")));
  await page.goto("/appointments/book");
  const form = await search(page, "Fouda");
  await expect(form).toContainText("Aucun patient trouvé.");
  await expect(form.getByTestId("quick-register")).toHaveCount(0);
});

test("in English: the register button and the form", async ({ page }) => {
  const state = seed(RECEPTION);
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByRole("group", { name: "Langue" }).getByRole("button", { name: "English" }).click();
  await page.getByLabel("Email", { exact: true }).fill("aline@example.test");
  await page.getByLabel("Password", { exact: true }).fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible();
  await page.goto("/appointments/book");
  const form = page.getByRole("form", { name: "Book an appointment" });
  await form.getByLabel("Find the patient").fill("Fouda");
  await form.getByRole("button", { name: "Register 'Fouda' as new patient" }).click();
  await expect(form.getByRole("region", { name: "New patient" })).toContainText("Age or date of birth");
});
