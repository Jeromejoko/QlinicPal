import { call } from "@/features/stock/api";
import type { CurrencyCode } from "@/lib/money";

/** What dashboard_summary returns: only the sections the person may see (09.01-09.05). Counts only, no names. */
export interface DashboardSummary {
  sites: number;
  reception?: {
    waitingTriage: number; waitingDoctor: number; inCare: number; done: number; cancelled: number; urgentWaiting: number;
    newPatients: number; appointments: { toCome: number; late: number; arrived: number; noShow: number; cancelled: number };
  };
  clinical?: { myInCare: number; waitingDoctor: number; myUnsignedNotes: number; myLabOpen: number; myLabReady: number };
  lab?: { waitingSample: number; waitingResult: number; waitingValidation: number; urgentOpen: number; validatedToday: number;
    turnaroundMinutes: number | null };
  management?: { visitsToday: number; visitsMonth: number; patientsToday: number; patientsMonth: number; labTestsToday: number;
    labTestsMonth: number; noShowsMonth: number; appointmentsMonth: number; stock: { low: number; expiring: number } | null };
  approvals: Partial<Record<ApprovalKind, number>>;
}
export const APPROVAL_KINDS = ["billing", "expenses", "supplier_bills", "stock_adjustments", "stock_counts", "cash_sessions"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

type Raw = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);
const obj = (v: unknown) => (v ?? {}) as Raw;

export function toSummary(r: Raw): DashboardSummary {
  const rec = r.reception ? obj(r.reception) : null;
  const cli = r.clinical ? obj(r.clinical) : null;
  const lab = r.lab ? obj(r.lab) : null;
  const man = r.management ? obj(r.management) : null;
  const appts = obj(rec?.appointments);
  const stock = man?.stock ? obj(man.stock) : null;
  const approvals = obj(r.approvals);
  return {
    sites: n(r.sites),
    reception: rec ? { waitingTriage: n(rec.waiting_triage), waitingDoctor: n(rec.waiting_doctor), inCare: n(rec.in_care),
      done: n(rec.done), cancelled: n(rec.cancelled), urgentWaiting: n(rec.urgent_waiting), newPatients: n(rec.new_patients),
      appointments: { toCome: n(appts.to_come), late: n(appts.late), arrived: n(appts.arrived), noShow: n(appts.no_show),
        cancelled: n(appts.cancelled) } } : undefined,
    clinical: cli ? { myInCare: n(cli.my_in_care), waitingDoctor: n(cli.waiting_doctor), myUnsignedNotes: n(cli.my_unsigned_notes),
      myLabOpen: n(cli.my_lab_open), myLabReady: n(cli.my_lab_ready) } : undefined,
    lab: lab ? { waitingSample: n(lab.waiting_sample), waitingResult: n(lab.waiting_result), waitingValidation: n(lab.waiting_validation),
      urgentOpen: n(lab.urgent_open), validatedToday: n(lab.validated_today),
      turnaroundMinutes: lab.turnaround_minutes === null || lab.turnaround_minutes === undefined ? null : n(lab.turnaround_minutes) }
      : undefined,
    management: man ? { visitsToday: n(man.visits_today), visitsMonth: n(man.visits_month), patientsToday: n(man.patients_today),
      patientsMonth: n(man.patients_month), labTestsToday: n(man.lab_tests_today), labTestsMonth: n(man.lab_tests_month),
      noShowsMonth: n(man.no_shows_month), appointmentsMonth: n(man.appointments_month),
      stock: stock ? { low: n(stock.low), expiring: n(stock.expiring) } : null } : undefined,
    approvals: Object.fromEntries(APPROVAL_KINDS.filter((k) => approvals[k] !== undefined && approvals[k] !== null)
      .map((k) => [k, n(approvals[k])])),
  };
}

export const loadDashboard = (organizationId: string, facilityId: string | null) =>
  call<Raw>("dashboard_summary", { p_organization_id: organizationId, p_facility_id: facilityId }).then(toSummary);

/** Today layout: today's figure and yesterday's up to the same local time. Only the figures the person may see. */
export interface Pair { today: number; yesterday: number }
export interface TodayTrends {
  visits?: Pair; newPatients?: Pair; appointments?: Pair; noShows?: Pair; vitals?: Pair; labTests?: Pair; labValidated?: Pair;
  /** Money: the whole site's ("site", finance readers) or only what the person received ("mine"). */
  money?: { scope: "site" | "mine"; currency: CurrencyCode; received: Pair; payments: Pair };
}

export function toTrends(r: Raw): TodayTrends {
  const pair = (v: unknown): Pair | undefined => (v ? { today: n(obj(v).today), yesterday: n(obj(v).yesterday) } : undefined);
  return {
    visits: pair(r.visits), newPatients: pair(r.new_patients), appointments: pair(r.appointments), noShows: pair(r.no_shows),
    vitals: pair(r.vitals), labTests: pair(r.lab_tests), labValidated: pair(r.lab_validated),
    money: r.received ? { scope: r.money_scope === "site" ? "site" : "mine", currency: String(r.currency) as CurrencyCode,
      received: pair(r.received)!, payments: pair(r.payments)! } : undefined,
  };
}

export const loadTrends = (organizationId: string, facilityId: string | null) =>
  call<Raw>("today_trends", { p_organization_id: organizationId, p_facility_id: facilityId }).then(toTrends);

/** 01.02 setup checklist: the tasks in the order they are shown, with the page where each one is done. */
export const SETUP_TASKS = [
  { key: "clinic_details", to: "/settings" },
  { key: "departments", to: "/settings/departments" },
  { key: "prices", to: "/settings/services" },
  { key: "medicine_prices", to: "/pharmacy?tab=stock" },
  { key: "reagents", to: "/stock/reagents" },
  { key: "team", to: "/staff" },
  { key: "opening_hours", to: "/appointments?view=hours" },
  { key: "first_patient", to: "/patients/new" },
  { key: "first_visit", to: "/visits" },
] as const;
export type SetupTask = (typeof SETUP_TASKS)[number]["key"];
export interface SetupProgress { dismissed: boolean; done: Record<SetupTask, boolean> }

export const loadSetupProgress = (organizationId: string) =>
  call<{ dismissed_at: string | null; tasks: Record<string, unknown> }>("setup_progress", { p_organization_id: organizationId })
    .then((r): SetupProgress => ({
      dismissed: r.dismissed_at !== null,
      done: Object.fromEntries(SETUP_TASKS.map((s) => [s.key, r.tasks?.[s.key] === true])) as Record<SetupTask, boolean>,
    }));

export const dismissSetupChecklist = (organizationId: string, idempotencyKey: string) =>
  call<{ dismissed_at: string }>("dismiss_setup_checklist", { p_organization_id: organizationId, p_idempotency_key: idempotencyKey });
