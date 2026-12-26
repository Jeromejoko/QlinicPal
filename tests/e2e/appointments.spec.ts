import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 4: working hours, calendar, booking, moving, cancelling, arrival. Synthetic patients only.
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = ["Ngo Testa", "Mballa"].map((family, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: family, given_names: i === 1 ? "Paul" : "Hélène",
    sex: i === 1 ? "male" : "female", date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: "+237670000001",
    created_at: new Date(2026, 0, i + 1).toISOString(), status: "active", ids: [],
  }));
}
const RECEPTION = ["patient.read", "patient.create", "patient.update", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage"];
/** Dr Daniel works every day 08:00-18:00, 30-minute appointments. */
const withHours = (state: MockState) => state.schedules.push({ membership_id: "m-doctor", slot_minutes: 30, row_version: 1, time_off: [],
  blocks: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "08:00", end: "18:00" })) });
/** A local date in Douala (UTC+1), n days from today. */
const day = (n: number) => new Date(CLINIC_MORNING_MS + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();
const appointment = (state: MockState, startsAt: string, patient = "p-1") => state.appointments.push({
  id: `a-${state.appointments.length + 1}`, patient_id: patient, membership_id: "m-doctor", starts_at: startsAt,
  ends_at: new Date(new Date(startsAt).getTime() + 30 * 60_000).toISOString(), appointment_type: "follow_up", note: "Vient avec sa mère",
  status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1,
});

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("reception sets a doctor's working hours and a day off on the doctor's Staff page", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  state.members.push({ id: "m-doctor", user_id: "u-doctor", status: "active", job_title: null, full_name: "Dr Daniel", roles: ["doctor"] });
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Rendez-vous", exact: true }).click();
  await expect(page.getByText("Aucune heure de travail n'est encore définie sur ce site")).toBeVisible();
  // Appointments v2: no Working hours tab any more; the link goes to Staff, where the doctor is marked as not bookable.
  await expect(page.getByRole("button", { name: "Heures de travail" })).toHaveCount(0);
  await page.getByRole("link", { name: "Définir les heures de travail (page Personnel)" }).click();
  await expect(page).toHaveURL(/\/staff$/);
  const row = page.getByRole("row", { name: /Dr Daniel/ });
  await expect(row.getByTestId("not-bookable-badge")).toContainText("Pas réservable : définir les heures");
  await row.getByRole("link", { name: "Dr Daniel" }).click();
  await expect(page.getByRole("heading", { name: "Dr Daniel", level: 1 })).toBeVisible();
  const week = page.getByRole("form", { name: "Heures de travail de la semaine" });
  // Reception flow A: the length is the clinic's (Settings → Appointments), shown here, not chosen per person.
  await expect(page.getByTestId("hours-slot")).toHaveText(
    "Durée d'un rendez-vous : 20 min, la même pour toute la clinique (Paramètres → Rendez-vous).");
  await page.getByTestId("day-1").getByRole("button", { name: "Ajouter des heures" }).click();
  await page.getByTestId("day-1").getByRole("button", { name: "Ajouter des heures" }).click();
  await page.getByTestId("day-1").getByLabel("De").nth(1).fill("14:00");
  await page.getByTestId("day-1").getByLabel("À").nth(1).fill("17:00");
  await page.getByTestId("day-3").getByRole("button", { name: "Ajouter des heures" }).click();
  await week.getByRole("button", { name: "Enregistrer la semaine" }).click();
  await expect(page.getByText("Heures de travail enregistrées.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "set_clinician_schedule")!.body).toMatchObject({
    p_membership_id: "m-doctor", p_row_version: null, p_slot_minutes: 20,
    p_blocks: [{ day: 1, start: "08:00", end: "12:00" }, { day: 1, start: "14:00", end: "17:00" }, { day: 3, start: "08:00", end: "12:00" }],
  });

  const off = page.getByRole("form", { name: "Ajouter une absence" });
  await off.getByLabel("Du").fill(day(3));
  await off.getByLabel("Au").fill(day(4));
  await off.getByLabel("Motif").selectOption("training");
  await off.getByRole("button", { name: "Ajouter une absence" }).click();
  await expect(page.getByText("Absence ajoutée.")).toBeVisible();
  await expect(page.getByTestId("time-off")).toContainText("Formation");
  expect(state.rpcCalls.find((c) => c.name === "add_time_off")!.body)
    .toMatchObject({ p_membership_id: "m-doctor", p_starts_on: day(3), p_ends_on: day(4), p_reason: "training" });
});

// Backlog task 16: from tablet width up the calendar is a grid; phones keep the list these tests use.
test.describe("phone list", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("reception books a free time from the calendar", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const column = page.getByTestId("calendar-column");
    await expect(column).toHaveCount(1);
    await expect(column).toContainText("Dr Daniel");
    await expect(column).toContainText("08:00–18:00 · 30 min");
    await column.getByRole("button", { name: "Réserver 09:30 avec Dr Daniel" }).click();
    const form = page.getByRole("form", { name: "Prendre rendez-vous" });
    await expect(form).toContainText("09:30 avec Dr Daniel");
    await form.getByLabel("Trouver le patient").fill("Mballa");
    await form.getByRole("option", { name: /MBALLA Paul/ }).click();
    await form.getByLabel("Motif de venue").selectOption("follow_up");
    await form.getByLabel("Note pour l'accueil (facultatif)").fill("Résultats à rapporter");
    await form.getByRole("button", { name: "Réserver" }).click();
    await expect(page.getByText("Rendez-vous réservé.")).toBeVisible();
    const booked = page.getByTestId("calendar-appointment");
    await expect(booked).toContainText("09:30");
    await expect(booked).toContainText("MBALLA Paul");
    await expect(booked).toContainText("Contrôle / suivi · Résultats à rapporter");
    await expect(column.getByRole("button", { name: "Réserver 09:30 avec Dr Daniel" })).toHaveCount(0);
    expect(state.rpcCalls.find((c) => c.name === "book_appointment")!.body).toMatchObject({
      p_facility_id: "f-1", p_patient_id: "p-2", p_membership_id: "m-doctor", p_starts_at: at(day(1), "09:30"),
      p_appointment_type: "follow_up", p_note: "Résultats à rapporter",
    });
  });

  test("reception books from the patient's record, then moves and cancels the appointment", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    await signIn(page, state);
    await page.goto("/patients/p-1");
    const section = page.getByTestId("patient-appointments");
    await expect(section).toContainText("Aucun rendez-vous.");
    await section.getByRole("link", { name: "Prendre rendez-vous" }).click();
    const form = page.getByRole("form", { name: "Prendre rendez-vous" });
    await expect(form).toContainText("NGO TESTA Hélène");
    await form.getByLabel("Jour").fill(day(2));
    await form.getByRole("button", { name: "10:00" }).click();
    await form.getByRole("button", { name: "Réserver" }).click();
    // Back on the calendar, on that day.
    await expect(page.getByTestId("calendar-appointment")).toContainText("NGO TESTA Hélène");
    expect(state.rpcCalls.find((c) => c.name === "book_appointment")!.body).toMatchObject({ p_patient_id: "p-1", p_starts_at: at(day(2), "10:00") });

    await page.getByTestId("calendar-appointment").click();
    const panel = page.getByTestId("appointment-panel");
    await expect(panel).toContainText("10:00–10:30 · Dr Daniel");
    // A later day: no "Open in queue", but "Take payment" (appointment-prepay.md).
    await expect(panel.getByTestId("appt-open-in-queue")).toHaveCount(0);
    await expect(panel.getByTestId("appt-take-payment")).toBeVisible();
    await expect(panel.getByTestId("appt-payment")).toContainText("Non défini");
    await panel.getByRole("button", { name: "Déplacer" }).click();
    const move = page.getByRole("form", { name: "Déplacer à un autre moment" });
    await move.getByRole("button", { name: "11:30" }).click();
    await move.getByRole("button", { name: "Déplacer à 11:30 avec Dr Daniel" }).click();
    await expect(page.getByText("Rendez-vous déplacé.")).toBeVisible();
    await expect(page.getByTestId("calendar-appointment")).toContainText("11:30");
    expect(state.rpcCalls.find((c) => c.name === "reschedule_appointment")!.body)
      .toMatchObject({ p_membership_id: "m-doctor", p_starts_at: at(day(2), "11:30"), p_row_version: 1 });

    await page.getByTestId("calendar-appointment").click();
    await expect(panel).toContainText("déplacé 1 fois");
    await panel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
    const cancel = page.getByRole("form", { name: "Annuler le rendez-vous" });
    await cancel.getByLabel("Motif").selectOption("clinic_request");
    await cancel.getByRole("button", { name: "Annuler le rendez-vous" }).click();
    await expect(page.getByText("Rendez-vous annulé.")).toBeVisible();
    await expect(page.getByTestId("calendar-appointment")).toHaveCount(0);
    expect(state.rpcCalls.find((c) => c.name === "cancel_appointment")!.body).toMatchObject({ p_reason: "clinic_request" });

    await page.goto("/patients/p-1");
    await expect(page.getByTestId("patient-appointments")).toContainText("Annulé");
  });

  test("Open in queue shows the Expected row on the board; Check in with Unpaid makes the arrival", async ({ page }) => {
    const state = freshState();
    seed(state, [...RECEPTION, "payment.record", "invoice.read"]);
    withHours(state);
    appointment(state, new Date(Math.floor(CLINIC_MORNING_MS / 60_000) * 60_000).toISOString());
    await signIn(page, state);
    await page.goto("/appointments");
    await page.getByTestId("calendar-appointment").click();
    const panel = page.getByTestId("appointment-panel");
    await expect(panel).toContainText("Note : Vient avec sa mère");
    // Queue arrival controls: "Open in queue" jumps to the card on the board; Move and Cancel stay.
    await expect(panel.getByRole("button", { name: "Déplacer" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Annuler le rendez-vous" })).toBeVisible();
    await panel.getByRole("link", { name: "Ouvrir dans la file" }).click();
    const booked = page.getByTestId("booked-card").filter({ hasText: "Ngo Testa Hélène" });
    await expect(booked).toHaveClass(/ring-brand/);
    await booked.getByTestId("booked-next").click();
    const dialog = page.getByTestId("pay-dialog");
    await dialog.getByTestId("pay-choice-unpaid").click();
    await expect(dialog).toHaveCount(0);
    // The arrival lands in Checked in (03.08c-queue-simplify.md) with its ticket.
    const arrived = page.getByTestId("board-col-checked_in").getByTestId("queue-card");
    await expect(arrived).toContainText("Ngo Testa Hélène");
    await expect(arrived.getByTestId("queue-number")).toHaveText("C-001");
    expect(state.rpcCalls.find((c) => c.name === "arrive_visit")!.body).toMatchObject({ p_appointment_id: "a-1", p_settle: "none" });
    expect(state.visits[0]).toMatchObject({ assigned_membership_id: "m-doctor", visit_type: "follow_up" });
  });

  test("without arrival rights there is no Open in queue", async ({ page }) => {
    const state = freshState();
    seed(state, ["patient.read", "appointment.manage"]);
    withHours(state);
    appointment(state, new Date(Math.floor(CLINIC_MORNING_MS / 60_000) * 60_000).toISOString());
    await signIn(page, state);
    await page.goto("/appointments");
    await page.getByTestId("calendar-appointment").click();
    await expect(page.getByTestId("appointment-panel").getByRole("button", { name: "Déplacer" })).toBeVisible();
    await expect(page.getByTestId("appt-open-in-queue")).toHaveCount(0);
  });

  test("the owner sees the calendar but cannot book, move or cancel", async ({ page }) => {
    const state = freshState();
    seed(state, ["visit.assign", "staff.manage", "invoice.read"]);
    withHours(state);
    appointment(state, at(day(1), "09:00"));
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    await expect(page.getByTestId("calendar-appointment")).toContainText("NGO TESTA Hélène");
    await expect(page.getByRole("button", { name: /Réserver/ })).toHaveCount(0);
    await page.getByTestId("calendar-appointment").click();
    await expect(page.getByRole("button", { name: "Déplacer" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Annuler le rendez-vous" })).toHaveCount(0);
  });
});

test("a cashier has no appointments menu and is sent away", async ({ page }) => {
  const state = freshState();
  seed(state, ["invoice.read", "invoice.create", "payment.record"]);
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Rendez-vous", exact: true })).toHaveCount(0);
  await page.goto("/appointments");
  await expect(page).toHaveURL(/\/today$/);
});

test("UX plan PR 1: 'Prendre rendez-vous' is one click away on the dashboard, in Appointments and in the patient file", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  withHours(state);
  await signIn(page, state);
  // Dashboard → booking page, the patient is chosen there.
  await page.getByRole("main").getByRole("link", { name: "Prendre rendez-vous" }).click();
  await expect(page).toHaveURL(/\/appointments\/book$/);
  const form = page.getByRole("form", { name: "Prendre rendez-vous" });
  await form.getByLabel("Trouver le patient").fill("Mballa");
  await form.getByRole("option", { name: /MBALLA Paul/ }).click();
  await form.getByLabel("Jour").fill(day(3));
  await form.getByRole("button", { name: "11:00" }).click();
  await form.getByRole("button", { name: "Réserver" }).click();
  await expect(page.getByTestId("calendar-appointment")).toContainText("MBALLA Paul");
  expect(state.rpcCalls.find((c) => c.name === "book_appointment")!.body).toMatchObject({ p_patient_id: "p-2", p_starts_at: at(day(3), "11:00") });

  // Appointments has the same flow behind "＋ Nouveau" at the top.
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Rendez-vous", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: "Nouveau rendez-vous" }).click();
  await expect(page).toHaveURL(/\/appointments\/book$/);

  // The patient file: the patient is already chosen.
  await page.goto("/patients/p-1");
  await page.getByTestId("patient-actions").getByRole("link", { name: "Prendre rendez-vous" }).click();
  await expect(page.getByRole("form", { name: "Prendre rendez-vous" })).toContainText("NGO TESTA Hélène");
});

test("UX plan PR 1: people who may not book see no 'Prendre rendez-vous' button", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "visit.assign", "clinical.write"]);
  await signIn(page, state);
  await expect(page.getByRole("main").getByRole("link", { name: "Prendre rendez-vous" })).toHaveCount(0);
  await page.goto("/patients/p-1");
  await expect(page.getByRole("heading", { name: /NGO TESTA/ })).toBeVisible();
  await expect(page.getByTestId("patient-actions")).toHaveCount(0);
  await page.goto("/appointments");
  await expect(page.getByRole("heading", { name: "Rendez-vous" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Prendre rendez-vous" })).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: "Nouveau rendez-vous" })).toHaveCount(0);
});

// Backlog task 16: the calendar grid (day, week, month) from tablet width up.
test.describe("calendar grid", () => {
  test.use({ viewport: { width: 1280, height: 1400 } });

  test("day grid: colours by status, outside hours shaded, click a free time to book", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    appointment(state, at(day(1), "09:00"));
    appointment(state, at(day(1), "10:00"), "p-2");
    state.appointments[1]!.status = "no_show";
    appointment(state, at(day(1), "11:00"), "p-2");
    state.appointments[2]!.status = "cancelled";
    appointment(state, at(day(1), "12:00"));
    Object.assign(state.appointments[3]!, { status: "checked_in", visit_id: "v-done" });
    state.visits.push({ id: "v-done", patient_id: "p-1", ticket_number: 4, visit_type: "follow_up", priority: "normal",
      status: "clinically_closed", waiting_for: "doctor", checked_in_at: at(day(1), "12:00"), called_at: null, row_version: 2,
      with_name: null, department_id: null, assigned_membership_id: "m-doctor" });
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const grid = page.getByTestId("calendar-grid");
    await expect(page.getByTestId("calendar-legend")).toHaveCount(0); // status names live in each block
    await expect(page.getByTestId("calendar-column")).toBeHidden(); // the phone list
    await expect(grid.getByTestId("grid-column")).toHaveCount(1);
    await expect(grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" })).toBeVisible();
    await expect(grid.getByRole("button", { name: "10:00 MBALLA Paul · Non venu" })).toBeVisible();
    await expect(grid.getByRole("button", { name: "11:00 MBALLA Paul · Annulé" })).toBeVisible();
    await expect(grid.getByRole("button", { name: "12:00 NGO TESTA Hélène · Terminé" })).toBeVisible();
    await expect(grid.getByTitle("Hors des heures de travail")).toHaveCount(1);
    expect(state.rpcCalls.find((c) => c.name === "list_calendar_range")!.body).toMatchObject({ p_from: day(1), p_to: day(1) });

    await grid.getByRole("button", { name: "Réserver 09:30 avec Dr Daniel" }).click();
    await expect(page.getByRole("form", { name: "Prendre rendez-vous" })).toContainText("09:30 avec Dr Daniel");
    await grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" }).click();
    await expect(page.getByTestId("appointment-panel")).toContainText("09:00–09:30 · Dr Daniel");
  });

  test("drag a booked appointment to a free time, confirm, and it moves", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    appointment(state, at(day(1), "09:00"));
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const grid = page.getByTestId("calendar-grid");
    const booked = grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" });
    await booked.dragTo(grid.getByRole("button", { name: "Réserver 11:00 avec Dr Daniel" }));
    const confirm = page.getByRole("dialog", { name: "Déplacer ce rendez-vous ?" });
    await expect(confirm).toContainText("NGO TESTA Hélène");
    await confirm.getByRole("button", { name: "Garder" }).click();
    await expect(confirm).toHaveCount(0);
    expect(state.rpcCalls.some((c) => c.name === "reschedule_appointment")).toBe(false);

    await booked.dragTo(grid.getByRole("button", { name: "Réserver 11:00 avec Dr Daniel" }));
    await confirm.getByRole("button", { name: "Déplacer" }).click();
    await expect(page.getByText("Rendez-vous déplacé.")).toBeVisible();
    await expect(grid.getByRole("button", { name: "11:00 NGO TESTA Hélène · Réservé" })).toBeVisible();
    expect(state.rpcCalls.find((c) => c.name === "reschedule_appointment")!.body)
      .toMatchObject({ p_appointment_id: "a-1", p_membership_id: "m-doctor", p_starts_at: at(day(1), "11:00"), p_row_version: 1 });
  });

  test("week view shows one column per day for the chosen person; month view counts and opens a day", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    appointment(state, at(day(1), "09:00"));
    appointment(state, at(day(1), "10:00"), "p-2");
    state.appointments[1]!.status = "cancelled";
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    await page.getByRole("group", { name: "Vue du calendrier" }).getByRole("button", { name: "Semaine" }).click();
    await expect(page.getByTestId("calendar-heading")).toContainText("Semaine du");
    // Reception starts on all doctors; choosing one shows that person's week.
    await expect(page.getByLabel("Médecin ou infirmier")).toHaveValue("all");
    await page.getByLabel("Médecin ou infirmier").selectOption("m-doctor");
    const grid = page.getByTestId("calendar-grid");
    await expect(grid.getByTestId("grid-column")).toHaveCount(7);
    await expect(grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" })).toBeVisible();
    const week = state.rpcCalls.filter((c) => c.name === "list_calendar_range").at(-1)!.body;
    expect(new Date(`${week.p_from as string}T00:00:00Z`).getUTCDay()).toBe(1); // from Monday

    await page.getByRole("group", { name: "Vue du calendrier" }).getByRole("button", { name: "Mois" }).click();
    const month = page.getByTestId("calendar-month");
    await expect(page.getByRole("button", { name: "Mois", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(month.getByTestId("month-day")).toHaveCount(42);
    const cell = month.getByRole("button", { name: `${day(1)} · 1 RDV` });
    await expect(cell).toContainText("1 annulé(s)");
    await cell.click();
    await expect(page).toHaveURL(new RegExp(`span=day.*date=${day(1)}|date=${day(1)}.*span=day`));
    await expect(page.getByTestId("calendar-grid").getByTestId("grid-column")).toHaveCount(1);
  });

  test("people who may not book see the grid but cannot book or drag", async ({ page }) => {
    const state = freshState();
    seed(state, ["visit.assign", "staff.manage", "invoice.read"]);
    withHours(state);
    appointment(state, at(day(1), "09:00"));
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const grid = page.getByTestId("calendar-grid");
    await expect(grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" })).toHaveAttribute("draggable", "false");
    await expect(grid.getByTestId("free-slot")).toHaveCount(0);
  });
});

// Appointments v2 (docs/feature-specs/appointments-v2.md): one picker for Day/Week/Month, walk-ins, opening hours.
const twoDoctors = (state: MockState) => {
  withHours(state);
  state.clinicians.push({ membership_id: "m-eto", full_name: "Dr Eto Fictif", roles: ["doctor"] });
  state.schedules.push({ membership_id: "m-eto", slot_minutes: 20, row_version: 1, time_off: [],
    blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "18:00" })) });
};
const walkIn = (state: MockState, when: string, who: string | null) => state.visits.push({ id: `v-w${state.visits.length + 1}`,
  patient_id: "p-2", ticket_number: 5, visit_type: "consultation", priority: "normal", status: "checked_in", waiting_for: "doctor",
  checked_in_at: when, called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: who });

test.describe("appointments v2", () => {
  test.use({ viewport: { width: 1280, height: 1400 } });

  test("one picker for day, week and month: all doctors, walk-ins, totals, kept when switching and coming back", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    twoDoctors(state);
    appointment(state, at(day(1), "09:00"));
    appointment(state, at(day(1), "10:00"), "p-2");
    state.appointments[1]!.membership_id = "m-eto";
    walkIn(state, at(day(1), "11:10"), "m-doctor");
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    await expect(page.getByRole("button", { name: "Calendrier" })).toHaveAttribute("aria-current", "page");
    const picker = page.getByLabel("Médecin ou infirmier");
    await expect(picker).toHaveValue("all");
    // Nadia has no hours: offered greyed out, with a link to her Staff page.
    await expect(picker.locator("option[value='m-nurse']")).toBeDisabled();
    await expect(picker.locator("option[value='m-nurse']")).toHaveText("Nadia Nurse (Pas réservable : définir les heures)");
    // UAT-39: one tag; a click lists who and why, each name opening their Staff page.
    await page.getByTestId("not-bookable-tag").click();
    await expect(page.getByTestId("not-bookable").getByRole("link", { name: /Nadia Nurse/ })).toHaveAttribute("href", "/staff/m-nurse");
    await page.keyboard.press("Escape");

    // Day, all doctors: one column each, the walk-in at its check-in time.
    const grid = page.getByTestId("calendar-grid");
    await expect(grid.getByTestId("grid-column")).toHaveCount(2);
    await expect(grid.getByRole("group", { name: "Dr Daniel" }).getByTestId("grid-walk-in")).toHaveAccessibleName("11:10 Sans RDV MBALLA Paul · En attente");
    await expect(page.getByRole("button", { name: "Jour suivant" })).toHaveAttribute("title", "Jour suivant");

    // Month, all doctors: both doctors' appointments plus the walk-in.
    await page.getByRole("group", { name: "Vue du calendrier" }).getByRole("button", { name: "Mois" }).click();
    const cell = page.getByTestId("calendar-month").getByRole("button", { name: `${day(1)} · 3 RDV` });
    await expect(cell).toContainText("dont 1 sans RDV");
    await expect(page.getByRole("button", { name: "Mois précédent" })).toBeVisible();

    // One doctor: only theirs, and the choice stays across views.
    await picker.selectOption("m-eto");
    await expect(page.getByTestId("calendar-month").getByRole("button", { name: `${day(1)} · 1 RDV` })).toBeVisible();
    await page.getByRole("group", { name: "Vue du calendrier" }).getByRole("button", { name: "Semaine" }).click();
    await expect(picker).toHaveValue("m-eto");
    await expect(page.getByRole("button", { name: "Semaine suivante" })).toHaveAttribute("title", "Semaine suivante");
    await expect(grid.getByRole("button", { name: "10:00 MBALLA Paul · Réservé" })).toBeVisible();
    await expect(grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" })).toHaveCount(0);
    await page.getByRole("group", { name: "Vue du calendrier" }).getByRole("button", { name: "Jour" }).click();
    await expect(picker).toHaveValue("m-eto");
    await expect(grid.getByTestId("grid-column")).toHaveCount(1);
    await expect(page).toHaveURL(/who=m-eto/);

    // Away and back (no "who" in the link): remembered.
    await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
    await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Rendez-vous", exact: true }).click();
    await expect(page).not.toHaveURL(/who=/);
    await expect(picker).toHaveValue("m-eto");
  });

  test("week with all doctors: each doctor in their colour, with a legend; no booking from there", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    twoDoctors(state);
    appointment(state, at(day(1), "09:00"));
    appointment(state, at(day(1), "09:00"), "p-2");
    state.appointments[1]!.membership_id = "m-eto";
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}&span=week`);
    const legend = page.getByTestId("people-legend");
    await expect(legend).toContainText("Dr Daniel");
    await expect(legend).toContainText("Dr Eto Fictif");
    const grid = page.getByTestId("calendar-grid");
    await expect(grid.getByTestId("grid-column")).toHaveCount(7);
    const daniel = grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé · Dr Daniel" });
    const eto = grid.getByRole("button", { name: "09:00 MBALLA Paul · Réservé · Dr Eto Fictif" });
    // Each person keeps one colour, the same in the legend and on the grid (Nadia, without hours, comes after them).
    await expect(daniel).toHaveClass(/border-l-chart-1/);
    await expect(eto).toHaveClass(/border-l-chart-2/);
    await expect(legend.getByRole("listitem").filter({ hasText: "Dr Daniel" }).locator("span")).toHaveClass(/bg-chart-1/);
    await expect(legend.getByRole("listitem").filter({ hasText: "Dr Eto Fictif" }).locator("span")).toHaveClass(/bg-chart-2/);
    // Same time: side by side, not on top of each other.
    const [a, b] = [await daniel.boundingBox(), await eto.boundingBox()];
    expect(Math.abs(a!.x - b!.x)).toBeGreaterThan(20);
    await expect(grid.getByTestId("free-slot")).toHaveCount(0);
    await expect(daniel).toHaveAttribute("draggable", "false");
  });

  test("a doctor who signs in sees their own schedule first", async ({ page }) => {
    const state = freshState();
    seed(state, ["visit.assign", "patient.read"]);
    twoDoctors(state);
    state.clinicians.push({ membership_id: "m-owner", full_name: "Aline Mbarga", roles: ["doctor"] });
    state.schedules.push({ membership_id: "m-owner", slot_minutes: 20, row_version: 1, time_off: [],
      blocks: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "12:00" })) });
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    await expect(page.getByLabel("Médecin ou infirmier")).toHaveValue("m-owner");
    await expect(page.getByTestId("calendar-grid").getByTestId("grid-column")).toHaveCount(1);
  });

  test("opening hours in Settings: staff hours must fit inside; the calendar shows closed days", async ({ page }) => {
    const state = freshState();
    seed(state, [...RECEPTION, "clinic.settings.manage", "staff.manage"]);
    withHours(state); // Dr Daniel: every day 08:00-18:00
    state.members.push({ id: "m-doctor", user_id: "u-doctor", status: "active", job_title: null, full_name: "Dr Daniel", roles: ["doctor"] });
    await signIn(page, state);
    // Reception flow A: opening hours moved to Settings → Appointments.
    await page.goto("/settings");
    await expect(page.getByRole("form", { name: "Horaires d'ouverture" })).toHaveCount(0);
    await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Rendez-vous" }).click();
    await expect(page).toHaveURL(/\/settings\/appointments$/);
    const form = page.getByRole("form", { name: "Horaires d'ouverture" });
    await expect(form).toContainText("Pas encore définis");
    // Monday to Friday 08:00-17:00 would leave Dr Daniel's hours outside: refused.
    await form.getByRole("button", { name: "Enregistrer les horaires" }).click();
    await expect(form).toContainText("Du personnel travaille en dehors de ces horaires");
    for (const d of [1, 2, 3, 4, 5, 6]) {
      const row = form.getByTestId(`open-day-${d}`);
      await row.getByRole("checkbox").check();
      await row.getByLabel("Ferme à").fill("18:00");
    }
    await form.getByTestId("open-day-7").getByRole("checkbox").uncheck();
    // Sunday closed would still leave Dr Daniel's Sunday outside.
    await form.getByRole("button", { name: "Enregistrer les horaires" }).click();
    await expect(form).toContainText("Du personnel travaille en dehors de ces horaires");
    state.schedules[0]!.blocks = state.schedules[0]!.blocks.filter((b) => b.day !== 7);
    await form.getByRole("button", { name: "Enregistrer les horaires" }).click();
    await expect.poll(() => state.facility.opening_hours?.length).toBe(6);
    expect(state.facility.opening_hours![0]).toEqual({ day: 1, start: "08:00", end: "18:00" });

    // On the Staff page, hours outside the opening hours are refused.
    await page.goto("/staff/m-doctor");
    const week = page.getByRole("form", { name: "Heures de travail de la semaine" });
    await page.getByTestId("day-1").getByLabel("De").first().fill("07:00");
    await week.getByRole("button", { name: "Enregistrer la semaine" }).click();
    await expect(page.getByText("Ces heures sont en dehors des horaires d'ouverture du site")).toBeVisible();

    // The calendar: Sunday is closed.
    const sunday = (() => { for (let n = 0; n < 8; n++) if (new Date(`${day(n)}T00:00:00Z`).getUTCDay() === 0) return day(n); return day(0); })();
    await page.goto(`/appointments?date=${sunday}&span=week&who=all`);
    await expect(page.getByTestId("calendar-grid").getByTestId("grid-column").last()).toContainText("Fermé");
  });
});

test.describe("appointments v2 on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("day view shows one doctor per screen, with the same picker", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    twoDoctors(state);
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const columns = page.getByTestId("calendar-column");
    await expect(columns).toHaveCount(2);
    const box = await columns.first().boundingBox();
    expect(box!.width).toBeGreaterThan(320);
    await expect(columns.nth(1)).not.toBeInViewport();
    await page.getByLabel("Médecin ou infirmier").selectOption("m-eto");
    await expect(columns).toHaveCount(1);
    await expect(columns.first()).toHaveAccessibleName("Dr Eto Fictif");
    // No page-wide sideways scrolling.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

// 03.02 calendar redesign (docs/feature-specs/03.02-calendar-redesign.md): one compact header, the grid near the top.
test.describe("compact calendar header", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const shot = (page: Page, name: string) => (process.env.SHOT_DIR ? page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) : null);

  test("the date shows once and opens a month to pick from; the grid is on the first screen", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    appointment(state, at(day(1), "09:00"));
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const grid = page.getByTestId("calendar-grid");
    await expect(grid.getByRole("button", { name: "09:00 NGO TESTA Hélène · Réservé" })).toHaveAttribute("title", /Réservé · glisser/);
    // No date field, no legend, no hint line, no "Find an appointment" field: one title, one search button.
    await expect(page.getByLabel("Date", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("calendar-legend")).toHaveCount(0);
    await expect(page.getByText("Cliquez sur un créneau libre")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Trouver un rendez-vous" })).toHaveCount(0);
    const box = (await grid.boundingBox())!;
    expect(box.y).toBeLessThan(400);
    expect(box.y + 120).toBeLessThan(800);
    await shot(page, "day");

    // The title opens a month; the chosen day has the focus; Esc closes it and gives the focus back.
    const title = page.getByTestId("date-title");
    await title.click();
    const picker = page.getByRole("dialog", { name: "Choisir une date" });
    await expect(picker.locator("[aria-current='date']")).toBeFocused();
    await shot(page, "date-picker");
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(title).toBeFocused();
    await title.click();
    const longName = new Intl.DateTimeFormat("fr-CM", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(`${day(2)}T00:00:00Z`));
    await picker.getByRole("button", { name: longName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`date=${day(2)}`));
    await expect(page.getByRole("dialog", { name: "Choisir une date" })).toHaveCount(0);

    // One segmented control for the span; "+ Nouveau" opens the booking page.
    const spans = page.getByRole("group", { name: "Vue du calendrier" });
    await expect(spans.getByRole("button", { name: "Jour" })).toHaveAttribute("aria-pressed", "true");
    await spans.getByRole("button", { name: "Semaine" }).click();
    await expect(spans.getByRole("button", { name: "Semaine" })).toHaveAttribute("aria-pressed", "true");
    await shot(page, "week");
    await page.getByRole("link", { name: "Nouveau rendez-vous" }).click();
    await expect(page).toHaveURL(/\/appointments\/book$/);
  });

  test("free slots show + Réserver on hover; people without hours are one tag that lists them", async ({ page }) => {
    const state = freshState();
    seed(state, RECEPTION);
    withHours(state);
    await signIn(page, state);
    await page.goto(`/appointments?date=${day(1)}`);
    const slot = page.getByTestId("calendar-grid").getByRole("button", { name: "Réserver 09:30 avec Dr Daniel" });
    await slot.hover();
    await expect(slot).toContainText("＋ Réserver");
    await shot(page, "hover");
    await expect(page.getByTestId("not-bookable-tag")).toHaveText("⚠Non réservables : 1");
    await page.getByTestId("not-bookable-tag").click();
    const badge = page.getByTestId("not-bookable").getByRole("link", { name: "Nadia Nurse : pas réservable, définir les heures" });
    await expect(badge).toHaveAttribute("href", "/staff/m-nurse");
    await expect(page.getByLabel("Médecin ou infirmier")).toHaveValue("all");
  });
});
