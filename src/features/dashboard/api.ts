import { call } from "@/features/stock/api";
import type { FlowEntry } from "@/features/visits/flow";
import { toJourney, toPayTag, type Journey, type PayTag } from "@/features/visits/journey";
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

/** Today v2: what today_board returns for one site. A section is missing when the person may not see it. */
export interface BoardRow {
  kind: "visit" | "appointment"; id: string; visitId: string | null; patientId: string; familyName: string; givenNames: string;
  ticket: number | null; appointmentAt: string | null; checkedInAt: string | null; closedAt: string | null;
  status: "checked_in" | "in_care" | "clinically_closed" | "expected"; waitingFor: string | null; urgent: boolean; mine: boolean;
  labOrderId: string | null;
  /** Queue v2: the one visit status (the queue's column) and what waits after the doctor. */
  journey: Journey; rxNoteId: string | null;
  /** Queue flow: the payment tag, as on the queue card, and what the flow buttons need. */
  payTag: PayTag | null; dueMinor: number; currency: string; hasVitals: boolean; paymentRequired: boolean;
  rowVersion: number; visitType: string;
}
export type BoardEventKind = "checked_in" | "called" | "sent_to_doctor" | "closed" | "cancelled" | "paid" | "lab_validated" | "dispensed";
export interface BoardEvent { at: string; kind: BoardEventKind; familyName: string; givenNames: string; ticket: number | null;
  number: string | null }
export interface TodayBoard {
  site: { id: string; name: string; timezone: string };
  today: string;
  patients?: { seen: number; booked: number };
  waiting?: { count: number; longestMinutes: number };
  list?: BoardRow[];
  /** UAT-14: every bill still owed at the site, with the part of today and the older part. */
  toPay?: { count: number; dueMinor: number; currency: CurrencyCode; todayCount: number; todayMinor: number; olderCount: number;
    olderMinor: number };
  revenue?: { totalMinor: number; cashMinor: number; mobileMinor: number; otherMinor: number; currency: CurrencyCode };
  labPending?: number;
  pharmacy?: { hasPharmacy: boolean; toDispense: number };
  stockLow?: number;
  /** A doctor's own consultations of earlier days never ended (UAT-18). */
  myToClose?: number;
  activity: BoardEvent[];
}

const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function toBoard(r: Raw): TodayBoard {
  const site = obj(r.site);
  const money = (v: unknown) => obj(v);
  const pay = r.to_pay ? money(r.to_pay) : null;
  const rev = r.revenue ? money(r.revenue) : null;
  const ph = r.pharmacy ? obj(r.pharmacy) : null;
  return {
    site: { id: String(site.id), name: String(site.name ?? ""), timezone: String(site.timezone ?? "Africa/Douala") },
    today: String(r.today ?? ""),
    patients: r.patients ? { seen: n(obj(r.patients).seen), booked: n(obj(r.patients).booked) } : undefined,
    waiting: r.waiting ? { count: n(obj(r.waiting).count), longestMinutes: n(obj(r.waiting).longest_minutes) } : undefined,
    list: Array.isArray(r.list) ? (r.list as Raw[]).map((x) => ({
      kind: x.kind === "appointment" ? "appointment" : "visit", id: String(x.id), visitId: str(x.visit_id),
      patientId: String(x.patient_id), familyName: String(x.family_name ?? ""), givenNames: String(x.given_names ?? ""),
      ticket: x.ticket === null || x.ticket === undefined ? null : n(x.ticket), appointmentAt: str(x.appointment_at),
      checkedInAt: str(x.checked_in_at), closedAt: str(x.closed_at), status: String(x.status) as BoardRow["status"],
      waitingFor: str(x.waiting_for), urgent: x.urgent === true, mine: x.mine === true, labOrderId: str(x.lab_order_id),
      journey: x.kind === "appointment" ? "expected" : toJourney(x.journey), rxNoteId: str(x.rx_note_id),
      payTag: toPayTag(x.pay_tag), dueMinor: n(x.due_minor), currency: String(x.currency ?? "XAF"), hasVitals: x.has_vitals === true,
      paymentRequired: x.payment_required === true, rowVersion: n(x.row_version), visitType: String(x.visit_type ?? "consultation"),
    })) : undefined,
    toPay: pay ? { count: n(pay.count), dueMinor: n(pay.due_minor), currency: String(pay.currency ?? "XAF") as CurrencyCode,
      todayCount: n(pay.today_count), todayMinor: n(pay.today_minor), olderCount: n(pay.older_count), olderMinor: n(pay.older_minor) }
      : undefined,
    revenue: rev ? { totalMinor: n(rev.total_minor), cashMinor: n(rev.cash_minor), mobileMinor: n(rev.mobile_minor),
      otherMinor: n(rev.other_minor), currency: String(rev.currency ?? "XAF") as CurrencyCode } : undefined,
    labPending: r.lab_pending === undefined ? undefined : n(r.lab_pending),
    pharmacy: ph ? { hasPharmacy: ph.has_pharmacy === true, toDispense: n(ph.to_dispense) } : undefined,
    stockLow: r.stock_low === undefined ? undefined : n(r.stock_low),
    myToClose: r.my_to_close === undefined ? undefined : n(r.my_to_close),
    activity: Array.isArray(r.activity) ? (r.activity as Raw[]).map((e) => ({ at: String(e.at), kind: String(e.kind) as BoardEventKind,
      familyName: String(e.family_name ?? ""), givenNames: String(e.given_names ?? ""),
      ticket: e.ticket === null || e.ticket === undefined ? null : n(e.ticket), number: str(e.number) })) : [],
  };
}

/** A Today row as the flow buttons see it (visit rows only). */
export const boardFlowEntry = (r: BoardRow): FlowEntry => ({
  id: r.visitId ?? r.id, rowVersion: r.rowVersion, status: r.status === "expected" ? "checked_in" : r.status,
  visitType: r.visitType, journey: r.journey, earlier: false,
  patientName: `${r.familyName.toLocaleUpperCase("fr")} ${r.givenNames}`, patientId: r.patientId, ticketNumber: r.ticket ?? 0,
  payTag: r.payTag, dueMinor: r.dueMinor, currency: r.currency, hasVitals: r.hasVitals, paymentRequired: r.paymentRequired,
  rxNoteId: r.rxNoteId,
});

export const loadTodayBoard = (organizationId: string, facilityId: string) =>
  call<Raw>("today_board", { p_organization_id: organizationId, p_facility_id: facilityId }).then(toBoard);

/** 01.02 setup checklist: the tasks in the order they are shown, with the page where each one is done. */
export const SETUP_TASKS = [
  { key: "clinic_details", to: "/settings" },
  { key: "departments", to: "/settings/departments" },
  { key: "prices", to: "/settings/services" },
  { key: "medicine_prices", to: "/pharmacy?tab=stock" },
  { key: "reagents", to: "/stock/reagents" },
  { key: "team", to: "/staff" },
  { key: "opening_hours", to: "/staff" },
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
