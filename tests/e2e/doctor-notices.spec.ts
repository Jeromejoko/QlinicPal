import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";

// Backlog task 19: the doctor's bell and the morning WhatsApp summary in My account. Synthetic names and numbers only.
const today = new Date(CLINIC_MORNING_MS).toISOString().slice(0, 10);
const iso = (time: string) => new Date(`${today}T${time}:00+01:00`).toISOString();

function doctorState(): MockState {
  const state = freshState();
  state.hasClinic = true;
  state.roleKey = "doctor";
  state.permissions = ["patient.read"];
  state.notices = {
    clinician: true, timezone: "Africa/Douala", unseen: 2, latest_id: 42, morning_summary: false,
    appointments: [
      { id: "a1", starts_at: iso("08:30"), status: "checked_in", patient_name: "Hélène Ngo Testa" },
      { id: "a2", starts_at: iso("10:00"), status: "booked", patient_name: "Paul Mbarga" },
    ],
    notices: [
      { id: 42, event: "rescheduled", occurred_at: iso("07:50"), starts_at: iso("11:20"), from: iso("09:00"), removed: false,
        patient_name: "Paul Mbarga", by: "Aline Reception", new: true },
      { id: 41, event: "cancelled", occurred_at: iso("07:40"), starts_at: iso("09:40"), from: null, removed: false,
        patient_name: "Marie Ndi", by: "Aline Reception", new: true },
    ],
  };
  state.daySummary = { morning_summary: false, whatsapp_phone: null, auto_send: false };
  return state;
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("daniel@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
}

test("a doctor sees their day and today's changes in the bell; opening it clears the count", async ({ page }) => {
  const state = doctorState();
  await signIn(page, state);
  const bell = page.getByTestId("notice-bell");
  await expect(page.getByTestId("notice-count")).toHaveText("2");
  await expect(bell).toHaveAccessibleName("Vos rendez-vous du jour : 2 changement(s) nouveau(x)");

  await bell.click();
  const panel = page.getByRole("region", { name: "Votre journée" });
  await expect(panel.getByRole("heading", { name: "Votre journée : 2 rendez-vous" })).toBeVisible();
  await expect(panel.getByTestId("notice-day")).toContainText("08:30");
  await expect(panel.getByTestId("notice-day")).toContainText("Arrivé");
  const changes = panel.getByTestId("notice-changes");
  await expect(changes).toContainText("Déplacé : 09:00 → 11:20");
  await expect(changes).toContainText("Annulé : 09:40");
  await expect(changes).toContainText("par Aline Reception à 07:40");
  await expect(page.getByTestId("notice-count")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "mark_notices_seen")?.body).toMatchObject({ p_organization_id: ORG_ID, p_up_to: 42 });

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(bell).toBeFocused();
});

test("the owner, who takes no appointments, has no bell", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  await signIn(page, state);
  await expect(page.getByRole("button", { name: "Se déconnecter" })).toBeVisible();
  await expect(page.getByTestId("notice-bell")).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name === "list_my_notices")).toBe(false);
});

test("a doctor asks for their day by WhatsApp each morning from My account", async ({ page }) => {
  const state = doctorState();
  await signIn(page, state);
  await page.getByTestId("notice-bell").click();
  await page.getByRole("link", { name: "Recevoir votre journée par WhatsApp chaque matin" }).click();
  const section = page.getByRole("region", { name: "Votre journée par WhatsApp" });
  await section.getByLabel("M'envoyer ma journée chaque matin").check();
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(section.getByRole("alert")).toContainText("format international");

  await section.getByLabel("Mon numéro WhatsApp").fill("677 00 99 88");
  await expect(section.getByText("La clinique n'a pas encore activé")).toBeVisible();
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(section.getByText("Enregistré. Votre journée arrivera par WhatsApp chaque matin.")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "save_my_day_summary")?.body).toMatchObject({
    p_organization_id: ORG_ID, p_on: true, p_whatsapp_phone: "+237677009988" });
});
