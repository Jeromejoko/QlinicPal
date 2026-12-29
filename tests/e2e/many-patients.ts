import { expect, type Page } from "@playwright/test";
import { fixClinicClock, mockSupabase, type MockState } from "./mock-supabase";

/** Many made-up patients for the calm lists (docs/feature-specs/calm-lists.md). Tuesday 29 December 2026, 09:00 in Douala. */
export const NOW = "2026-12-29T08:00:00.000Z";
export const EVERYTHING = ["patient.read", "patient.create", "visit.checkin", "queue.manage", "visit.assign", "appointment.manage", "invoice.read",
  "payment.record", "lab.worklist.read", "lab.specimen.manage", "lab.result.enter"];

const FAMILY = ["ABENA", "BELLA", "CHIA", "DJOMO", "ESSOMBA", "FOTSO", "GWAN", "HAMAN", "ISSA", "JATO"];
const GIVEN = ["Fictive", "Fictif", "Testa", "Essai", "Exemple"];
const REASONS = ["Contrôle de la tension", "Lire les résultats du labo", "Retrait des points", "Suivi du diabète", null];
/** A day n days after today (YYYY-MM-DD). */
export const day = (n: number) => new Date(Date.parse("2026-12-29T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const at = (n: number, hhmm = "08:00") => `${day(n)}T${hhmm}:00.000Z`;

export function clinic(state: MockState, patients: number) {
  state.hasClinic = true;
  state.permissions = EVERYTHING;
  state.services = [{ id: "svc-1", name: "Consultation générale", code: null, category: "consultation", archived: false, row_version: 1,
    prices: [{ amount_minor: 5000, valid_from: "2026-01-01", set_by: "Aline" }] }];
  state.checkInServices = { consultation: "svc-1" };
  state.labTests = [{ id: "lt-nfs", name: "NFS", code: null, section: "haematology", sample_type: "blood", turnaround_hours: 2,
    service_id: null, archived: false, row_version: 1, parameters: [{ key: "hb", name: "Hémoglobine", kind: "text" }] }];
  state.patients = Array.from({ length: patients }, (_, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-${String(i + 1).padStart(6, "0")}`, family_name: FAMILY[i % 10]!,
    given_names: GIVEN[Math.floor(i / 10) % 5]!, sex: i % 2 ? "female" : "male", date_of_birth: "1990-01-01", dob_is_estimated: false,
    phone_primary: null, created_at: at(-90), status: "active", ids: [] }));
}

/** A visit of day n, already off the board, that a follow-up or a lab request comes from. */
export function visit(state: MockState, i: number, n: number, over: Partial<MockState["visits"][number]> = {}) {
  state.visits.push({ id: `v-${i}`, patient_id: `p-${i}`, ticket_number: i, visit_type: "consultation", priority: "normal",
    status: "clinically_closed", outcome: "home", waiting_for: "doctor", checked_in_at: at(n), called_at: null, closed_at: at(n), left_queue_at: at(n),
    left_reason: "finished", row_version: 1, with_name: null, department_id: null, assigned_membership_id: "m-doctor", ticket_date: day(n),
    service_label: `C-${String(i).padStart(3, "0")}`, ...over } as MockState["visits"][number]);
}

/** A follow-up: a day (or none), and a time when it is booked. */
export function followUp(state: MockState, i: number, on: number | null, time: string | null = null, note: string | null = REASONS[i % 5]!) {
  visit(state, i, -30);
  if (time) {
    state.appointments.push({ id: `a-${i}`, patient_id: `p-${i}`, membership_id: "m-doctor", starts_at: at(on!, time), ends_at: at(on!, "17:00"),
      appointment_type: "follow_up", note, status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 });
  }
  state.followUps.push({ id: `fu-${i}`, visit_id: `v-${i}`, patient_id: `p-${i}`, membership_id: "m-doctor", due_on: on === null ? null : day(on), note,
    appointment_id: time ? `a-${i}` : null, close_reason: null, row_version: 1 });
}

/** A lab request made on day n: its tests ("Goutte épaisse:abnormal"), its step, urgent or not. */
export function labRequest(state: MockState, i: number, n: number, step: "requested" | "collected" | "resulted" | "validated", tests: string[],
  over: Record<string, unknown> = {}, minutes = 0) {
  visit(state, i, n);
  state.labOrders.push({ id: `lo-${i}`, order_number: `KIN-LAB-2026-${String(i).padStart(6, "0")}`, visit_id: `v-${i}`, source: "consultation",
    urgent: false, clinical_info: null, prescriber: null, requested_by_me: false,
    created_at: new Date(Date.parse(at(n, "06:00")) + minutes * 60_000).toISOString(), row_version: 1,
    ...(step === "requested" ? { gate_outcome: null, sent_to_payment_at: null } : { gate_outcome: "paid" }),
    items: tests.map((x, k) => {
      const [name, flag] = x.split(":");
      return { id: `li-${i}-${k}`, test_id: "lt-nfs", test_name: name!, note: null, status: step, price_minor: 3000,
        billing: step === "requested" ? "draft" : "paid", cancel_reason: null, row_version: 1, specimen_id: null, specimen_number: null,
        result_flag: flag ?? null, result_version: flag ? 1 : 0, validated_version: step === "validated" ? 1 : 0 };
    }), ...over } as MockState["labOrders"][number]);
}

/** 45 follow-ups: 7 overdue, 8 this week, 20 later (one a year away), 10 with no date. */
export function manyFollowUps(state: MockState) {
  clinic(state, 45);
  for (let i = 1; i <= 7; i++) followUp(state, i, [-1, -2, -5, -9, -14, -20, -33][i - 1]!);
  for (let i = 8; i <= 15; i++) followUp(state, i, 1 + (i % 5), i % 2 ? "09:30" : null);
  for (let i = 16; i <= 34; i++) followUp(state, i, 6 + (i - 16) * 3, i % 3 ? null : "10:00");
  followUp(state, 35, 365);
  for (let i = 36; i <= 45; i++) followUp(state, i, null);
}

/** 42 unpaid requests of earlier days (12 over a week old, 2 urgent), and a board of today with flags. */
export function manyLabRequests(state: MockState) {
  clinic(state, 60);
  for (let i = 1; i <= 12; i++) labRequest(state, i, -8 - i, "requested", i % 3 ? ["Goutte épaisse"] : ["NFS", "Glycémie à jeun", "Créatinine"], { urgent: i === 4 });
  for (let i = 13; i <= 42; i++) labRequest(state, i, -1 - (i % 7), "requested", ["NFS"], { urgent: i === 20 });
  labRequest(state, 43, 0, "requested", ["NFS"], {}, 10);
  labRequest(state, 44, 0, "requested", ["Goutte épaisse"], { urgent: true }, 40);
  labRequest(state, 45, 0, "collected", ["Glycémie à jeun"], { gate_outcome: "pay_later" }, 20);
  labRequest(state, 46, 0, "resulted", ["NFS"], {}, 0);
  labRequest(state, 47, 0, "resulted", ["Hémoculture"], { urgent: true }, 5);
  labRequest(state, 48, 0, "resulted", ["Hémoglobine:critical"], { gate_outcome: "covered" }, 30);
  labRequest(state, 49, 0, "resulted", ["NFS", "Goutte épaisse:abnormal", "Créatinine"], { urgent: true }, 45);
  labRequest(state, 50, 0, "validated", ["Potassium:critical"], { urgent: true }, 50);
}

export async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state, NOW);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}
