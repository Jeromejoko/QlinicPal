import { readFileSync } from "node:fs";
import { expect, type Page, type Route } from "@playwright/test";
import { DHIS2_RPCS, dhis2Rpc, type MockGov } from "./mock-dhis2";
import { BULK_RPCS, bulkImportRpc, readPageFunction, type MockBulk } from "./mock-imports";

/** Simulated Supabase for browser tests. Synthetic data only. */
/** The signed-in person's membership in the board's "mine" (UAT-18). */
export const MY_MEMBERSHIP = "m-me";
export const USER = { id: "11111111-1111-4111-8111-111111111111", email: "aline@example.test", fullName: "Aline Mbarga" };
export const ORG_ID = "22222222-2222-4222-8222-222222222222";

function fakeJwt(aal: "aal1" | "aal2"): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(nowMs() / 1000);
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: USER.id, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now, email: USER.email, aal })}.signature`;
}

/** Permissions that count only after a second sign-in factor (supabase/migrations/20270111000001_second_factor.sql). */
export const SENSITIVE_PERMISSIONS = ["staff.manage", "clinic.settings.manage", "price.manage", "audit.read", "data.export",
  "cash_session.reconcile", "discount.approve", "refund.issue", "invoice.void", "expense.approve", "stock.adjust.approve"];
/** The code the mock authenticator app shows. */
export const TOTP_CODE = "123456";

export interface MockCashSession {
  id: string; cashier_name: string; mine: boolean; status: "open" | "closed" | "reconciled"; opening_float_minor: number;
  opened_at: string; open_note?: string | null; closed_at?: string | null; counted_minor?: number | null; close_note?: string | null;
  reconciled_at?: string | null; reconciled_by_name?: string | null; reconcile_note?: string | null; row_version: number;
  receipts: number; cash_in_minor: number; cash_out_minor: number; live_expected_minor: number;
  other_methods?: Record<string, number>;
  receipt_list?: { id: string; receipt_number: string; received_at: string; total_minor: number; cash_minor: number; reversed: boolean;
    reversed_after_close: boolean }[];
}

export interface MockState {
  hasClinic: boolean;
  /** The signed-in person's role (default owner). Backlog task 19: "doctor" shows the bell. */
  roleKey?: string;
  /** Several roles at once; the permissions are still those of the state. */
  roleKeys?: string[];
  /** Backlog task 19: what list_my_notices returns, and the morning summary choice. */
  notices?: Record<string, unknown>;
  daySummary?: { morning_summary: boolean; whatsapp_phone: string | null; auto_send: boolean };
  rpcCalls: { name: string; body: Record<string, unknown> }[];
  /** Patient searches (read-only, so kept apart from rpcCalls). */
  searches: Record<string, unknown>[];
  /** Who opened patient records (newest first), as list_patient_access returns it. */
  access: { occurred_at: string; actor_name: string; action: string; section?: string | null; fields?: string[] }[];
  /** Saved record details beyond the list columns, per patient id. */
  details: Record<string, Partial<{ row_version: number; city: string | null; address_text: string | null; occupation: string | null;
    phone_secondary: string | null; emergency_contacts: unknown[]; insurance: unknown[];
    /** 11.03: the message consent, as the server returns it. */
    messages: Record<string, unknown>;
    /** Backlog task 20: news and campaigns consent. */
    news: Record<string, unknown> }>>;
  /** UAT-32: the messages to each patient (list_patient_messages). */
  patientMessages?: Record<string, Record<string, unknown>[]>;
  /** 11.03: the clinic's WhatsApp sender (platform unless set). */
  sender?: { kind: "platform" | "own"; display_name: string | null; own_status: string | null };
  /** 11.03 part 2: planned reminders per patient id, as list_patient_notifications returns them. */
  notifications?: Record<string, Record<string, unknown>[]>;
  /** 11.03 part 3: reminders due at the site (list_messages_to_send items) and the owner's sending log. */
  toSend?: { clinic_name: string; site_phone: string | null; due: Record<string, unknown>[]; done: Record<string, unknown>[] };
  messageLog?: Record<string, unknown>;
  /** Backlog task 17: sending settings and the message log (rows as list_message_log returns them). */
  messaging?: { sms_sender_name: string | null; whatsapp_sender: string | null; monthly_budget_minor: number | null;
    row_version: number; spent_minor: number; log: Record<string, unknown>[]; auto_send?: boolean };
  /** Visits of the clinic's single site (03.05-03.10). */
  visits: { id: string; patient_id: string; ticket_number: number; visit_type: string; priority: string; status: string;
    waiting_for: string; checked_in_at: string; called_at: string | null; row_version: number; with_name: string | null;
    department_id: string | null; assigned_membership_id: string | null; ticket_date?: string;
    outcome?: string | null; closed_at?: string | null; closed_by_me?: boolean;
    /** Queue v2: off the queue since; a prescription with medicine still to give out. */
    left_queue_at?: string | null; at_lab_since?: string | null; rx_note_id?: string | null;
    /** Reception queue: the tags left after the visit (Lab, Pharmacy). */
    after_lab?: boolean; after_pharmacy?: boolean;
    /** Queue arrival controls: the place in line for the doctor today, and the payment chosen at Next. */
    line_number?: number | null; pay_choice?: string | null;
    /** Paid in advance (appointment-prepay.md): the fee line left the bill. */
    prepaid?: boolean;
    /** Queue services (queue-services.md): the service and its number of the day (L-001). */
    service?: string; service_label?: string | null;
    /** Finish visit (finish-visit.md): the after-visit numbers, the doctor, and medicine given out (mock only). */
    after_lab_label?: string | null; after_pharmacy_label?: string | null; doctor_membership_id?: string | null;
    /** Queue fixes (03.08-queue-fixes.md): the doctor in the room, where the patient goes next, why they left, and the
     *  latest waiver asked for (pending until a colleague approves it in Finance → Approvals). */
    with_membership_id?: string | null; next_stop?: string | null; left_reason?: string | null;
    waiver?: "pending" | "approved" | "rejected" | null; waiver_reason?: string | null; waiver_approver?: string | null;
    rx_given?: boolean; lab_finished?: boolean;
    /** Queue moves (03.08b-queue-moves.md): flags the server works out (set directly in a test). */
    stale?: boolean; to_close?: boolean; closed_by_membership?: string | null;
    /** 03.08d: the payment gate's decision (undefined: a visit from before the gate, which counts as passed). */
    gate_outcome?: string | null; gate_at?: string | null; gate_reason?: string | null }[];
  /** Queue moves: the history of every move (visits_board_moves). */
  visitMoves?: { visit_id: string; at: string; from: string; to: string; via: string; by: string | null }[];
  /** Queue arrival controls: walk-ins on "Booked" until Next. */
  walkIns?: { id: string; patient_id: string; created_at: string; visit_id: string | null; removed: boolean;
    /** 03.08d: a follow-up's card (its doctor). */
    follow_up_id?: string | null; membership_id?: string | null }[];
  /** Clinical card per patient (05.01-05.03): vital signs newest first, background items, no known allergies. */
  clinical: Record<string, { vitals: Record<string, unknown>[]; items: Record<string, unknown>[];
    no_known_allergies: { confirmed_at: string; confirmed_by_name: string } | null;
    /** Chronic follow-ups (05.15) as stored; next due and overdue are worked out when the card is returned. */
    chronic?: { id: string; programme: string; other_name: string | null; systolic_max: number | null; diastolic_max: number | null;
      glucose_max: number | null; review_every_days: number; enrolled_at: string; ended_at: string | null; end_reason: string | null;
      row_version: number }[] }>;
  /** Clinical notes of visits (05.04-05.14), as note_json returns them; mine = written by the signed-in person. */
  notes: { id: string; visit_id: string; kind: string; author_name: string; mine: boolean; status: string; late_entry: boolean;
    started_at: string; current_version: number; row_version: number; draft: Record<string, unknown> | null;
    amend_reason: string | null; versions: { version: number; content: Record<string, unknown>; signed_at: string;
      signed_by_name: string; amendment_reason: string | null }[] }[];
  /** Follow-ups asked for when a visit ended (03.11). Their status comes from the appointment, as on the server. */
  followUps: { id: string; visit_id: string; patient_id: string; membership_id: string | null; due_on: string | null; note: string | null;
    appointment_id: string | null; close_reason: string | null; row_version: number;
    /** 03.08d: the lab request it waits for (never blocking), and the visit it became. */
    lab_results_needed?: boolean; lab_order_id?: string | null; arrived_visit_id?: string | null }[];
  /** Files attached to patient records (02.09). */
  documents: { id: string; patient_id: string; category: string; title: string; mime_type: string; size_bytes: number;
    uploaded_at: string; uploaded_by: string; removed?: string; register_book?: string | null; register_page?: string | null }[];
  /** 02.12 phase 2: bulk import batches and the clinic's AI reading setting. */
  bulk?: MockBulk;
  /** 11.12: government reporting forms, sites' DHIS2 ids and monthly reports. */
  gov?: MockGov;
  /** 02.12: imports from the paper register (rows of register_imports). */
  registerImports?: { id: string; patient_id: string; decision: string; legacy_register_number: string | null; register_book: string | null;
    register_page: string | null; first_visit_on: string | null; first_visit_approximate: boolean; history_summary: string | null;
    key_diagnoses: string[]; other_conditions?: string[]; override_reason: string | null; imported_at: string; row_version: number }[];
  /** Billable services (04.01) with their price history, newest first (04.02). */
  /** Backlog task 8: the service billed at check-in, per type of visit. */
  checkInServices?: Record<string, string>;
  services: { id: string; name: string; code: string | null; category: string; archived: boolean; row_version: number;
    prices: { amount_minor: number; valid_from: string; set_by: string }[] }[];
  /** Laboratory tests (06.01), as the server stores them (definition in server form). */
  labTests: { id: string; name: string; code: string | null; section: string; sample_type: string; turnaround_hours: number | null;
    service_id: string | null; parameters: Record<string, unknown>[]; archived: boolean; row_version: number }[];
  /** Lab orders (06.03-06.05), in the shape list_visit_lab_orders returns. */
  labOrders: { id: string; order_number: string; visit_id: string; source: string; urgent: boolean; clinical_info: string | null;
    prescriber: string | null; requested_by_me: boolean; created_at: string; row_version: number;
    delivered_at?: string | null; cancelled_at?: string | null;
    /** 03.08d: the gate (undefined: a request from before the gate) and when it was sent to payment. */
    gate_outcome?: string | null; sent_to_payment_at?: string | null; before_adr_0012?: boolean; waiver?: string | null;
    /** ADR 0018: when it was checked in (null or an undecided gate: not yet), and why it went on unpaid. */
    checked_in_at?: string | null; unpaid_reason?: string | null; unpaid_note?: string | null;
    deliveries?: { method: string; status: string; delivered_at: string; delivered_by_name: string }[];
    items: { id: string; test_id: string; test_name: string; note: string | null; status: string; price_minor: number | null;
      billing: string; cancel_reason: string | null; row_version: number; specimen_id?: string | null; specimen_number?: string | null;
      result_flag?: string | null; result_version?: number; validated_version?: number; validated_at?: string | null;
      validated_by_name?: string | null }[] }[];
  /** Samples (06.06) and saved result versions by test (06.08), newest last. */
  labSpecimens: { id: string; order_id: string; specimen_number: string; sample_type: string; item_ids: string[]; collected_at: string;
    collected_by_name: string; rejected_at: string | null; reject_reason: string | null; row_version: number }[];
  labResults: Record<string, { version: number; values: Record<string, unknown>[]; flag: string | null; comment: string | null;
    entered_at: string; entered_by_name: string; correction_reason?: string | null }[]>;
  /** Invoices of visits (04.03-04.08). */
  /** More sites of the clinic, when a test needs a choice (task 9). */
  otherSites?: { id: string; name: string; timezone: string }[];
  invoices: { id: string; visit_id: string | null; kind?: "visit" | "counter" | "patient"; patient_id?: string; buyer_name?: string | null; invoice_number: string | null; status: string; total_minor: number; paid_minor: number;
    created_at: string; issued_at: string | null; row_version: number; discount_minor?: number; discount_reason?: string | null;
    refunded_minor?: number; voided_at?: string | null; void_reason?: string | null;
    /** TD-103: tests cancelled after the bill was issued. The state follows the refund requests (credit_id). */
    credited_minor?: number; credits?: { id: string; invoice_item_id: string; description: string; value_minor: number; credited_minor: number;
      refund_due_minor: number; created_at: string }[];
    /** Queue flow: billed to pay later ("Invoiced"). */
    billed_later_at?: string | null; payer_kind?: string | null; payer_name?: string | null; due_on?: string | null;
    /** ADR 0018: why it went on unpaid, and who allowed it. */
    unpaid_reason?: string | null; unpaid_note?: string | null; approved_by?: string | null;
    items: { id: string; service_id: string; description: string; unit_price_minor: number; quantity: number; line_total_minor: number }[] }[];
  /** Requests for a second person (04.10/04.11). requested_by is a user id; USER.id is the signed-in person. */
  adjustments: { id: string; invoice_id: string; kind: string; status: string; amount_minor: number | null; reason: string;
    method: string | null; provider: string | null; reference: string | null; receipt_id: string | null; requested_by: string;
    credit_id?: string | null;
    requested_by_name: string; requested_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null }[];
  /** Receipts (04.12), each paying one invoice. */
  receipts: { id: string; receipt_number: string; invoice_id: string; total_minor: number; received_at: string; reversed_at?: string | null;
    parts: { method: string; provider: string | null; reference: string | null; amount_minor: number }[]; invoice_after: Record<string, unknown> }[];
  /** Pairs marked "not the same person" (02.10), as "a:b". */
  dismissed: string[];
  /** Weekly working hours and days off per nurse or doctor (03.01). Times are local to Africa/Douala (UTC+1). */
  schedules: { membership_id: string; slot_minutes: number; blocks: { day: number; start: string; end: string }[]; row_version: number;
    time_off: { id: string; starts_on: string; ends_on: string; reason: string }[] }[];
  /** Appointments (03.02-03.04). */
  appointments: { id: string; patient_id: string; membership_id: string; starts_at: string; ends_at: string; appointment_type: string;
    note: string | null; status: string; cancel_reason: string | null; visit_id: string | null; reschedule_count: number; row_version: number;
    /** Paying an appointment early (appointment-prepay.md): the choice, who pays, the amount paid and where the money is. */
    pay_choice?: string | null; payer_kind?: string | null; payer_name?: string | null; payer_due_on?: string | null;
    paid_minor?: number; money?: string | null;
    /** Confirmed by phone (new-patient-search.md), for this time. */
    confirmed_at?: string | null; confirmed_starts_at?: string | null }[];
  /** Nurses and doctors of the site. */
  clinicians: { membership_id: string; full_name: string; roles: string[] }[];
  /** Queue fixes: who may approve a waiver (list_waiver_approvers); a synthetic manager when not set. */
  waiverApprovers?: { user_id: string; name: string }[];
  /** The next record save fails as if a colleague had saved first. */
  conflictNextSave?: boolean;
  /** Error code the next set_member_roles call should fail with, if any. */
  failNextRoleChange?: string;
  members: { id: string; user_id: string; status: string; job_title: string | null; full_name: string; roles: string[] }[];
  /** Clinics that have invited the signed-in person. */
  invitations: { id: string; clinic: string; roles: string[] }[];
  /** The signed-in person was suspended from their only clinic. */
  suspended?: boolean;
  /** Error code the next invite-staff call should fail with, if any. */
  failNextInvite?: string;
  functionCalls: { name: string; body: Record<string, unknown>; authorization: string | null }[];
  passwordSet?: string;
  resetRequestedFor?: string;
  /** Cash registers (07.05-07.08), as the commands return them; live_expected_minor is what the server would compute. */
  cashSessions?: MockCashSession[];
  cashOutside?: { id: string; receipt_number: string; received_at: string; site_name: string; timezone: string;
    received_by_name: string; cash_minor: number; reversed: boolean }[];
  /** Expenses (07.02-07.04): categories, and expenses as the commands return them (can_* worked out by the mock). */
  expenseCategories?: { id: string; name: string; archived: boolean; row_version: number }[];
  /** Group 17: suppliers, their bills, the report answers and the export (07.09-07.14). */
  suppliers?: { id: string; name: string; phone: string | null; note: string | null; archived: boolean; row_version: number }[];
  supplierBills?: Record<string, unknown>[];
  reports?: Record<string, unknown>;
  /** Backlog task 21: the months without a visit after which a patient counts as lapsed. */
  lapsedAfterMonths?: number;
  /** Backlog task 22: patient segments and News. Patients in a segment search come from `segmentPatients`. */
  segmentPatients?: { id: string; patient_number: string; family_name: string; given_names: string; sex: string;
    date_of_birth: string | null; city: string | null; last_visit: string | null; news: "yes" | "no" | null; whatsapp: boolean;
    /** TD-292: the record asks this patient again (reminders-only or clinic-messages-only consent). */
    askAgain?: boolean }[];
  segments?: { id: string; name: string; filter: Record<string, unknown> }[];
  newsSends?: Record<string, unknown>[];
  /** What is left of the month's message budget (null: no limit). */
  messageBudgetLeft?: number | null;
  exportResult?: { columns: string[]; rows: unknown[][] };
  /** Group 18: stock setup as list_stock_setup returns it, the batches on hand, and the movements recorded. */
  stockSetup?: { categories: Record<string, unknown>[]; items: Record<string, unknown>[]; locations: Record<string, unknown>[];
    departments: { id: string; facility_id: string; name: string }[]; suppliers: { id: string; name: string }[] };
  stockLots?: { lot_id: string; location_id: string; item_id: string; batch_number: string | null; expiry_date: string | null;
    quantity: number }[];
  stockMovements?: Record<string, unknown>[];
  /** 11.01: prescriptions as get_prescription_dispensing returns them, and what was given out (list_dispensations). */
  pharmacyRx?: Record<string, unknown>[];
  dispensations?: Record<string, unknown>[];
  batchRecipients?: Record<string, unknown>[];
  /** Screen standard, phase 4: a database older than the app (no pharmacy board, no visit lines). */
  oldPharmacy?: boolean;
  /** A database older than ADR 0018 (TD-330): To pay is a step of the laboratory, and there is no check-in command. */
  oldLabCheckIn?: boolean;
  /** TD-334: a database older than ADR 0019: To pay is a step of Today and check_in_visit is not there. */
  oldTodayCheckIn?: boolean;
  /** ADR 0019: the log of check-ins on Today, and the answers already given (idempotency). */
  visitCheckIns?: { visit_id: string; action: string; how?: string; unpaid_minor?: number; reason_code?: string | null; note?: string | null }[];
  visitAnswers?: Record<string, unknown>;
  /** ADR 0018: the log of check-ins and undos, and the answers kept by idempotency key. */
  labCheckIns?: Record<string, unknown>[]; labAnswers?: Record<string, unknown>;
  /** 11.01 part 2: counter sales (their bill is in invoices, kind "counter"). */
  counterSales?: { sale_id: string; invoice_id: string; location_id: string; created_at: string; handed_over_at: string | null;
    lines: { line_id: string; index: number; item_id: string; item_name: string; unit: string; quantity: number; unit_price_minor: number;
      returned: number; batches: Record<string, unknown>[];
      /** TD-194 */ prescription_only?: boolean; prescriber?: string | null; prescription_from?: string | null }[] }[];
  /** Group 19: adjustments, counts, reagents per lab test (test id → reagents) and lab shortfalls. */
  stockAdjustments?: Record<string, unknown>[];
  stockCounts?: Record<string, unknown>[];
  labReagents?: Record<string, { item_id: string; item_name: string; unit: string; quantity: number }[]>;
  stockShortfalls?: Record<string, unknown>[];
  /** Group 20: purchase orders (as list_purchase_orders returns them) and canned alerts and valuation answers. */
  purchaseOrders?: Record<string, unknown>[];
  stockAlerts?: Record<string, unknown>;
  stockValuation?: Record<string, unknown>;
  expenses?: Record<string, unknown>[];
  /** What transaction_register returns. */
  register?: Record<string, unknown>;
  /** Permissions of the signed-in person's roles (default: owner with staff, audit and settings). */
  permissions?: string[];
  /** 11.13: the clinic's FHIR API switch. */
  fhirApi?: { enabled: boolean; enabled_at: string | null; enabled_by: string | null };
  /** Assurance level of a password sign-in: "aal2" by default so screens are not gated; "aal1" to test the second factor. */
  aal?: "aal1" | "aal2";
  /** Web names already used by other clinics (create_organization answers SLUG_TAKEN). */
  takenSlugs?: string[];
  /** Authenticator apps set up for the user (01.05). */
  factors?: { id: string; status: "verified" | "unverified" }[];
  /** Setup checklist (01.02): tasks the test marks done, beyond those read from the mock's own data; hidden date. */
  setup?: { done?: string[]; dismissed_at?: string | null };
  /** dashboard_summary figures (09.01-09.05); sections still follow the permissions. */
  dashboard?: Record<string, Record<string, unknown>>;
  /** today_board extras the visits do not give: { pharmacy: { has_pharmacy, to_dispense }, stock_low, lab_pending, activity }. */
  board?: Record<string, unknown>;
  /** menu_counts: the database is older than the app (TD-321); tickets at "To give". */
  oldMenu?: boolean; toGive?: number;
  /** 09.15: a database older than Home for every role: no record_expense, no my_clinical_day. */
  oldHome?: boolean;
  /** Main role per membership. */
  mainRoles?: Record<string, string | null>;
  /** my_clinical_day: the person's unsigned notes; the visits seen come from closed_by_me. */
  myNotes?: { note_id: string; visit_id: string; day: string; family_name: string; given_names: string }[];
  /** The next upload to storage fails. */
  failNextUpload?: boolean;
  /** Fixed "now" for today_board (ISO), when the test also fixes the browser clock. */
  clockNow?: string;
  /** today_trends figures ({ today, yesterday } per key); zeros unless set. */
  trends?: Record<string, { today: number; yesterday: number }>;
  /** list_patient_prescriptions rows (raw server shape), per patient id. */
  patientPrescriptions?: Record<string, unknown[]>;
  /** UAT-52: search texts answered after this many ms. */
  slowSearches?: Record<string, number>;
  /** UAT-31: town and last visit of a patient, for the segment filters of the patient list. */
  patientInfo?: Record<string, { city?: string; last_visit?: string; ask_again?: boolean }>;
  org: { name: string; slug: string; default_locale: string; default_currency: string; logo_path: string | null;
    require_date_of_birth: boolean; patient_identifier_types: string[];
    discount_threshold_percent: number; discount_threshold_minor: number | null; lab_second_validation?: boolean; require_second_factor?: boolean;
    message_confirmation?: boolean; message_day_before?: boolean; message_hour_before?: boolean; message_recall?: boolean;
    message_evening_time?: string; appointment_slot_minutes?: number; row_version: number;
    queue_services?: { service: string; prefix: string; enabled: boolean }[]; queue_stale_hours?: number };
  patients: { id: string; patient_number: string; family_name: string; given_names: string; sex: string; date_of_birth: string | null;
    dob_is_estimated: boolean; phone_primary: string | null; created_at: string; status: string; ids: { type: string; value: string }[];
    merged_into_number?: string | null; registered_at_lab?: boolean;
    /** 02.12: the old paper register number, book and page; source "register" when imported. */
    legacy_register_number?: string | null; register_book?: string | null; register_page?: string | null; source?: string;
    imported_at?: string | null; register_rv?: number }[];
  facility: { id: string; name: string; code: string; timezone: string; address: string | null; phone: string | null; email: string | null; row_version: number;
    /** Appointments v2: one block per open weekday; null when not set. */
    opening_hours?: { day: number; start: string; end: string }[] | null };
  /** Error code the next settings command should fail with, if any. */
  failNextSettings?: string;
  uploads: string[];
  departments: { id: string; facility_id: string; name: string; archived_at: string | null; row_version: number }[];
  specialties: { id: string; name: string; archived_at: string | null; row_version: number }[];
  /** Specialties per membership id. */
  memberSpecialties: Record<string, string[]>;
  removed: string[];
  resetRedirect?: string | null;
}

/**
 * 10.09: every browser test runs with the security headers the live site sends (vercel.json), with the test's
 * Supabase address in place of the real one. Anything the browser blocks under them fails the test.
 */
const PRODUCTION_HEADERS = (JSON.parse(readFileSync("vercel.json", "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
}).headers.find((h) => h.source === "/(.*)")!.headers.map(({ key, value }) =>
  [key.toLowerCase(), value.replaceAll("https://*.supabase.co", "http://supabase.test").replaceAll("wss://*.supabase.co", "ws://supabase.test")] as const);

async function applyProductionHeaders(page: Page): Promise<void> {
  await page.route((url) => url.host === "localhost:4173", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, headers: { ...response.headers(), ...Object.fromEntries(PRODUCTION_HEADERS) } });
  });
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) {
      expect.soft(message.text(), "blocked by the live site's security policy (vercel.json)").toBe("");
    }
  });
}

/**
 * TD-297: the mock server's clock. Real time, unless the test fixes it with `state.clockNow` (and the browser's with
 * page.clock.setFixedTime), so that "today" is the same day for the browser and the mock whatever time the tests run.
 * freshState() puts it back to real time for the next test.
 */
let frozenNow: number | null = null;
function nowMs() { return frozenNow ?? Date.now(); }

/**
 * TD-297, TD-298: the clinic morning the browser tests run at: 10:00 in Douala (UTC+1) on the real Douala date when the
 * test file loads. The calendar stays real (dates written in tests still make sense); only the hour is fixed, so
 * "today", "in 30 minutes" and "2 hours ago" are the same day for the browser and the mock whenever the tests run.
 */
export const CLINIC_MORNING = `${new Date(Date.now() + 3_600_000).toISOString().slice(0, 10)}T09:00:00Z`;
export const CLINIC_MORNING_MS = Date.parse(CLINIC_MORNING);

/** TD-297: freeze the browser's clock and the mock's at the same instant. Call before mockSupabase (signIn). */
export async function fixClinicClock(page: Page, state: MockState, at = CLINIC_MORNING) {
  state.clockNow = at;
  await page.clock.setFixedTime(Date.parse(at));
}

export async function mockSupabase(page: Page, state: MockState): Promise<void> {
  frozenNow = state.clockNow ? Date.parse(state.clockNow) : null;
  await applyProductionHeaders(page);
  const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });

  const userJson = () => ({
    id: USER.id, aud: "authenticated", role: "authenticated", email: USER.email,
    user_metadata: { full_name: USER.fullName }, app_metadata: {}, created_at: "2026-01-01T00:00:00Z",
    factors: (state.factors ?? []).map((f) => ({ id: f.id, status: f.status, factor_type: "totp", friendly_name: "QlinicPal",
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" })),
  });
  const tokenResponse = (aal: "aal1" | "aal2") => {
    const now = Math.floor(nowMs() / 1000);
    return { access_token: fakeJwt(aal), token_type: "bearer", expires_in: 3600, expires_at: now + 3600,
      refresh_token: "refresh-token", user: userJson() };
  };

  await page.route("http://supabase.test/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (path === "/auth/v1/token" && url.searchParams.get("grant_type") === "refresh_token") {
      return json(route, tokenResponse(state.aal ?? "aal2"));
    }
    if (path === "/auth/v1/token") {
      const body = request.postDataJSON() as { password?: string };
      if (body.password !== "correct-horse") {
        return json(route, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }, 400);
      }
      return json(route, tokenResponse(state.aal ?? "aal2"));
    }
    if (path === "/auth/v1/logout") return route.fulfill({ status: 204 });
    if (path === "/auth/v1/user" && request.method() === "GET") return json(route, userJson());
    if (path === "/auth/v1/factors" && request.method() === "POST") {
      const id = `factor-${(state.factors ?? []).length + 1}`;
      state.factors = [...(state.factors ?? []), { id, status: "unverified" }];
      return json(route, { id, type: "totp", friendly_name: "QlinicPal",
        totp: { qr_code: "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>", secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/QlinicPal" } });
    }
    const factorPath = /^\/auth\/v1\/factors\/([^/]+)(?:\/(challenge|verify))?$/.exec(path);
    if (factorPath) {
      const [, id, step] = factorPath;
      if (!step) {
        state.factors = (state.factors ?? []).filter((f) => f.id !== id);
        // Without a confirmed app, a fresh token is "password only" again.
        if (!state.factors.some((f) => f.status === "verified")) state.aal = "aal1";
        return json(route, { id });
      }
      if (step === "challenge") return json(route, { id: `challenge-${id}`, type: "totp", expires_at: Math.floor(nowMs() / 1000) + 300 });
      if ((request.postDataJSON() as { code: string }).code !== TOTP_CODE) {
        return json(route, { code: 422, error_code: "mfa_verification_failed", msg: "Invalid TOTP code entered" }, 422);
      }
      state.factors = (state.factors ?? []).map((f) => (f.id === id ? { ...f, status: "verified" as const } : f));
      state.aal = "aal2";
      return json(route, tokenResponse("aal2"));
    }
    if (path === "/auth/v1/recover") {
      state.resetRequestedFor = (request.postDataJSON() as { email: string }).email;
      state.resetRedirect = url.searchParams.get("redirect_to");
      return json(route, {});
    }
    if (path === "/auth/v1/user" && request.method() === "PUT") {
      state.passwordSet = (request.postDataJSON() as { password: string }).password;
      return json(route, { id: USER.id, aud: "authenticated", email: USER.email, user_metadata: { full_name: USER.fullName }, app_metadata: {} });
    }

    // 09.15: the main role, asked for apart; an older database has no such column.
    if (path === "/rest/v1/memberships" && url.searchParams.get("select") === "main_role_key") {
      if (state.oldHome) return json(route, { code: "42703", message: "column memberships.main_role_key does not exist", details: null, hint: null }, 400);
      const id = url.searchParams.get("id")!.replace("eq.", "");
      return json(route, [{ main_role_key: state.mainRoles?.[id] ?? null }]);
    }
    if (path === "/rest/v1/memberships" && url.searchParams.has("user_id")) {
      const rows: unknown[] = [];
      if (state.hasClinic) rows.push({
        id: "m-owner", organization_id: ORG_ID, status: "active",
        organizations: { name: state.org.name, slug: state.org.slug, logo_path: state.org.logo_path, default_locale: state.org.default_locale,
          default_currency: state.org.default_currency, require_second_factor: state.org.require_second_factor ?? false,
          country_code: (state.org as { country_code?: string }).country_code ?? "CM" },
        membership_roles: (state.roleKeys ?? [state.roleKey ?? "owner"]).map((key) => ({ roles: { key, role_permissions: (state.permissions ?? ["staff.manage", "audit.read", "clinic.settings.manage"]).map((permission_key) => ({
          permission_key, permissions: { requires_second_factor: SENSITIVE_PERMISSIONS.includes(permission_key) } })) } })),
      });
      if (state.suspended) rows.push({
        id: "m-suspended", organization_id: "org-old", status: "suspended",
        organizations: { name: "Clinique Ancienne", slug: "ancienne" }, membership_roles: [],
      });
      for (const invitation of state.invitations) rows.push({
        id: invitation.id, organization_id: `org-${invitation.id}`, status: "invited",
        organizations: { name: invitation.clinic, slug: invitation.id },
        membership_roles: invitation.roles.map((key) => ({ roles: { key, role_permissions: [] } })),
      });
      return json(route, rows);
    }
    if (path === "/rest/v1/memberships") {
      return json(route, state.members.filter((m) => m.status !== "removed").map((m) => ({
        id: m.id, user_id: m.user_id, status: m.status, job_title: m.job_title,
        profiles: { full_name: m.full_name },
        membership_roles: m.roles.map((key) => ({ roles: { key } })),
        membership_specialties: (state.memberSpecialties[m.id] ?? []).map((specialty_id) => ({ specialty_id })),
      })));
    }
    if (path === "/rest/v1/facilities") {
      return json(route, [{ ...state.facility }, ...(state.otherSites ?? [])]);
    }
    if (path === "/rest/v1/departments") return json(route, state.departments);
    if (path === "/rest/v1/specialties") return json(route, state.specialties);
    if (path === "/rest/v1/organizations") {
      const row = { id: ORG_ID, country_code: "CM", ...state.org };
      // .single() asks for one object rather than a list.
      return json(route, (request.headers()["accept"] ?? "").includes("vnd.pgrst.object") ? row : [row]);
    }
    if (path.startsWith("/storage/v1/object/sign/clinic-files/") && request.method() === "POST") {
      const file = path.replace("/storage/v1/object/sign/clinic-files/", "");
      return json(route, { signedURL: `/object/sign/clinic-files/${file}?token=t` });
    }
    if (path.startsWith("/storage/v1/object/sign/") && request.method() === "GET") {
      // A 1x1 PNG stands in for the logo picture.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      return route.fulfill({ status: 200, contentType: "image/png", body: png });
    }
    if (path.startsWith("/storage/v1/object/clinic-files/") && request.method() === "POST") {
      if (state.failNextUpload) {
        state.failNextUpload = false;
        return json(route, { statusCode: "500", error: "Internal", message: "down" }, 500);
      }
      const file = path.replace("/storage/v1/object/", "");
      state.uploads.push(file.replace("clinic-files/", ""));
      return json(route, { Key: file, Id: "obj-1" });
    }
    if (path === "/storage/v1/object/clinic-files" && request.method() === "DELETE") {
      state.removed.push(...((request.postDataJSON() as { prefixes: string[] }).prefixes));
      return json(route, []);
    }
    if (path === "/functions/v1/invite-staff") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.functionCalls.push({ name: "invite-staff", body, authorization: request.headers()["authorization"] ?? null });
      if (state.failNextInvite) {
        const code = state.failNextInvite;
        state.failNextInvite = undefined;
        return json(route, { error: code }, 409);
      }
      const id = `m-invited-${state.members.length}`;
      state.members.push({ id, user_id: `u-${id}`, status: "invited", job_title: (body.job_title as string | null) ?? null,
        full_name: body.full_name as string, roles: body.role_keys as string[] });
      return json(route, { membership_id: id, delivery: "email_sent" });
    }
    if (path === "/functions/v1/register-page-read") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.functionCalls.push({ name: "register-page-read", body, authorization: request.headers()["authorization"] ?? null });
      const answer = readPageFunction(state, body);
      return json(route, answer.body, answer.status);
    }
    if (path === "/functions/v1/send-test-message") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.functionCalls.push({ name: "send-test-message", body, authorization: request.headers()["authorization"] ?? null });
      const m = state.messaging ??= { sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: null, row_version: 0, spent_minor: 0, log: [] };
      const phone = String(body.phone);
      const cost = body.channel === "sms" ? 100 : 20;
      const over = m.monthly_budget_minor !== null && m.spent_minor + cost > m.monthly_budget_minor;
      const failed = !over && phone.endsWith("0000");
      const status = over || failed ? "failed" : "sent";
      const error = over ? "BUDGET_EXCEEDED" : failed ? "FAKE_FAILED" : null;
      if (status === "sent") m.spent_minor += cost;
      const id = `msg-${m.log.length + 1}`;
      m.log.unshift({ id, created_at: new Date(nowMs()).toISOString(), channel: body.channel, template: "test",
        to: `${phone.slice(0, 5)}${"*".repeat(Math.max(phone.length - 7, 0))}${phone.slice(-2)}`, status, error_code: error,
        cost_minor: status === "sent" ? cost : 0, provider: "fake", patient_id: null, patient_number: null, patient_name: null,
        sent_by: "Aline Mbarga" });
      return json(route, { id, status, error_code: error, provider: "fake" });
    }
    if (path.startsWith("/rest/v1/rpc/")) {
      const name = path.replace("/rest/v1/rpc/", "");
      oldToday = !!state.oldTodayCheckIn;
      if (name === "get_messaging" || name === "list_message_log") {
        const m = state.messaging ??= { sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: null, row_version: 0, spent_minor: 0, log: [] };
        if (name === "get_messaging") {
          return json(route, { ...m, log: undefined, auto_send: m.auto_send ?? false, prices: { sms: 100, whatsapp: 20 },
            month: { spent_minor: m.spent_minor, count: m.log.filter((r) => r.status !== "failed").length,
              left_minor: m.monthly_budget_minor === null ? null : Math.max(m.monthly_budget_minor - m.spent_minor, 0) } });
        }
        const b = request.postDataJSON() as Record<string, unknown>;
        state.rpcCalls.push({ name, body: b });
        const rows = m.log.filter((r) => !b.p_channel || r.channel === b.p_channel);
        const count = (f: (r: Record<string, unknown>) => boolean) => rows.filter(f).length;
        return json(route, { rows, total: { count: rows.length, cost_minor: rows.reduce((n, r) => n + Number(r.cost_minor), 0),
          sent: count((r) => ["sent", "delivered", "read"].includes(String(r.status))),
          delivered: count((r) => ["delivered", "read"].includes(String(r.status))),
          failed: count((r) => ["failed", "undelivered"].includes(String(r.status))) } });
      }
      if (name === "list_my_notices") {
        state.rpcCalls.push({ name, body: request.postDataJSON() as Record<string, unknown> });
        return json(route, state.notices ?? { clinician: false });
      }
      if (name === "mark_notices_seen") {
        const b = request.postDataJSON() as Record<string, unknown>;
        state.rpcCalls.push({ name, body: b });
        if (state.notices) {
          state.notices.unseen = 0;
          state.notices.notices = (state.notices.notices as Record<string, unknown>[]).map((n) => ({ ...n, new: false }));
          if (Array.isArray(state.notices.lab)) state.notices.lab = (state.notices.lab as Record<string, unknown>[]).map((n) => ({ ...n, new: false }));
        }
        return json(route, { seen_up_to: b.p_up_to });
      }
      if (name === "get_my_day_summary") {
        return json(route, state.daySummary ?? null);
      }
      if (name === "save_my_day_summary") {
        const b = request.postDataJSON() as Record<string, unknown>;
        state.rpcCalls.push({ name, body: b });
        state.daySummary = { morning_summary: Boolean(b.p_on), whatsapp_phone: (b.p_whatsapp_phone as string | null) ?? null,
          auto_send: state.daySummary?.auto_send ?? false };
        return json(route, { morning_summary: b.p_on, whatsapp_phone: b.p_whatsapp_phone });
      }
      if (name === "set_auto_reminders") {
        const b = request.postDataJSON() as Record<string, unknown>;
        state.rpcCalls.push({ name, body: b });
        const m = state.messaging ??= { sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: null, row_version: 0, spent_minor: 0, log: [] };
        m.auto_send = Boolean(b.p_on);
        m.row_version += 1;
        return json(route, { auto_send: m.auto_send });
      }
      if (name === "save_messaging_settings") {
        const b = request.postDataJSON() as Record<string, unknown>;
        state.rpcCalls.push({ name, body: b });
        const m = state.messaging ??= { sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: null, row_version: 0, spent_minor: 0, log: [] };
        if (b.p_row_version !== m.row_version) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        const nameOk = b.p_sms_sender_name === null || /^(?=.*[A-Za-z])[A-Za-z0-9 ]{3,11}$/.test(String(b.p_sms_sender_name));
        const wa = b.p_whatsapp_sender === null ? null : String(b.p_whatsapp_sender).replace(/[\s.-]/g, "");
        if (!nameOk || (wa !== null && !/^\+[1-9][0-9]{7,14}$/.test(wa))) {
          return json(route, { code: "P0001", message: "INVALID_REQUEST", details: null, hint: null }, 400);
        }
        Object.assign(m, { sms_sender_name: b.p_sms_sender_name, whatsapp_sender: wa,
          monthly_budget_minor: b.p_monthly_budget_minor, row_version: m.row_version + 1 });
        return json(route, { row_version: m.row_version });
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      if (name === "dashboard_summary") return json(route, dashboardSummary(state));
      if (name === "today_trends") return json(route, todayTrends(state));
      if (name === "my_clinical_day") {
        if (state.oldHome) return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
        if (!(state.permissions ?? []).includes("clinical.write")) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        return json(route, { notes: state.myNotes ?? [], seen: state.visits.filter((v) => v.closed_by_me).map((v) => v.id) });
      }
      if (name === "today_board") return json(route, todayBoard(state));
      if (name === "menu_counts") {
        if (state.oldMenu) return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
        const board = todayBoard(state) as Record<string, unknown>;
        return json(route, { approvals: dashboardSummary(state).approvals, stock_low: board.stock_low, my_to_close: board.my_to_close,
          ...((state.permissions ?? []).includes("pharmacy.dispense") ? { to_give: state.toGive ?? 0 } : {}) });
      }
      if (name === "list_patient_prescriptions") {
        const perms = state.permissions ?? [];
        if (!(perms.includes("clinical.read") && perms.includes("clinical.write"))) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        return json(route, state.patientPrescriptions?.[String(body.p_patient_id)] ?? []);
      }
      // Read-only: not kept in rpcCalls.
      if (name === "get_message_sender") return json(route, state.sender ?? { kind: "platform", display_name: null, own_status: null });
      if (name === "list_patient_notifications") return json(route, state.notifications?.[String(body.p_patient_id)] ?? []);
      if (name === "list_messages_to_send") {
        const s = state.toSend ?? { clinic_name: "Clinique Espoir", site_phone: null, due: [], done: [] };
        return json(route, { ...s, timezone: "Africa/Douala", auto_send: state.messaging?.auto_send ?? false });
      }
      if (name === "get_message_log") {
        if (!(state.permissions ?? ["clinic.settings.manage"]).includes("clinic.settings.manage")) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        return json(route, state.messageLog ?? { today: { whatsapp: 0, called: 0, failed: 0, missed: 0, waiting: 0 },
          month: { manual: 0, platform: 0, clinic: 0, called: 0, failed: 0 }, delivery_rate: null, failures: [] });
      }
      if (name === "mark_message_sent" || name === "undo_message_sent") {
        state.rpcCalls.push({ name, body });
        const s = state.toSend!;
        if (name === "mark_message_sent") {
          const i = s.due.findIndex((x) => x.id === body.p_notification_id);
          if (i < 0) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
          const [item] = s.due.splice(i, 1);
          s.done.unshift({ ...item, status: body.p_outcome === "sent" ? "sent" : "failed", done_by: "Aline Mbarga",
            error_code: body.p_outcome === "no_answer" ? "no_answer" : null });
          return json(route, { id: item!.id, status: s.done[0]!.status });
        }
        const i = s.done.findIndex((x) => x.id === body.p_notification_id);
        const [item] = s.done.splice(i, 1);
        s.due.push({ ...item, status: "scheduled", done_by: null, error_code: null });
        return json(route, { id: item!.id, status: "scheduled" });
      }
      if (name === "setup_progress" || name === "dismiss_setup_checklist") {
        if (!(state.permissions ?? ["clinic.settings.manage"]).includes("clinic.settings.manage")) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        state.setup ??= {};
        if (name === "dismiss_setup_checklist") {
          state.rpcCalls.push({ name, body });
          state.setup.dismissed_at ??= new Date(nowMs()).toISOString();
          return json(route, { dismissed_at: state.setup.dismissed_at });
        }
        const marked = state.setup.done ?? [];
        const tasks = {
          clinic_details: Boolean(state.org.logo_path || state.facility.address || state.facility.phone),
          departments: state.departments.some((d) => !d.archived_at),
          team: state.members.filter((m) => m.status === "active" || m.status === "invited").length > 1,
          prices: false, medicine_prices: false, reagents: false, opening_hours: false, first_patient: false, first_visit: false,
        } as Record<string, boolean>;
        for (const k of marked) tasks[k] = true;
        return json(route, { dismissed_at: state.setup.dismissed_at ?? null, tasks });
      }
      if (name === "record_report_export") {
        state.rpcCalls.push({ name, body });
        if (!(state.permissions ?? []).includes("data.export")) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        return json(route, { recorded: true });
      }
      if (name === "report_client_error") {
        state.rpcCalls.push({ name, body });
        return route.fulfill({ status: 204 });
      }
      if (["find_segment_patients", "list_patient_segments", "save_patient_segment", "archive_patient_segment", "preview_news",
        "send_news", "list_news_broadcasts"].includes(name)) {
        state.rpcCalls.push({ name, body });
        const perms = state.permissions ?? [];
        const f = (body.p_filter ?? {}) as Record<string, unknown>;
        // TD-293: one patient alone (no saved segment) needs patient.message; anything else, the segments rights.
        const onePatient = ["preview_news", "send_news"].includes(name) && !body.p_segment_id
          && Object.keys(f).filter((k) => f[k] !== null && f[k] !== undefined).join() === "patient_id"
          && perms.includes("patient.message") && perms.includes("patient.read");
        if (!onePatient && !["reports.operational.read", "clinic.settings.manage", "patient.read"].every((k) => perms.includes(k))) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        // A small version of the server's filter: sex, town and to ask again (enough for the browser tests).
        // UAT-32: one patient (Send message on the record), with what the record says they agreed to.
        const one = f.patient_id ? state.patients.filter((x) => x.id === f.patient_id).map((x) => ({ id: x.id,
          news: (state.details[x.id]?.news?.consent ?? null) as "yes" | "no" | null,
          whatsapp: !!state.details[x.id]?.messages?.whatsapp_phone, sex: x.sex, city: null as string | null })) : null;
        const matched = (one ?? (state.segmentPatients ?? [])).filter((p) => (!f.sex || p.sex === f.sex)
          && (!f.town || (p.city ?? "").trim().toLowerCase() === String(f.town).trim().toLowerCase())
          && (f.messages !== "ask_again" || ("askAgain" in p && !!p.askAgain)));
        const news = matched.filter((p) => p.news === "yes");
        const estimate = () => {
          const wa = news.filter((p) => p.whatsapp).length;
          return { matched: matched.length, recipients: news.length, whatsapp: wa, sms: news.length - wa, cost_minor: wa * 20 + (news.length - wa) * 100,
            currency: "XAF", budget_left_minor: state.messageBudgetLeft ?? null };
        };
        if (name === "find_segment_patients") {
          const offset = Number(body.p_offset ?? 0);
          return json(route, { total: matched.length, with_news: news.length,
            patients: matched.slice(offset, offset + Number(body.p_limit ?? 50)) });
        }
        if (name === "list_patient_segments") return json(route, state.segments ?? []);
        if (name === "save_patient_segment") {
          const segment = { id: `seg-${(state.segments ?? []).length + 1}`, name: String(body.p_name), filter: f };
          state.segments = [...(state.segments ?? []), segment];
          return json(route, segment);
        }
        if (name === "archive_patient_segment") {
          state.segments = (state.segments ?? []).filter((x) => x.id !== body.p_segment_id);
          return json(route, { archived: true });
        }
        if (name === "preview_news") return json(route, estimate());
        if (name === "send_news") {
          const e = estimate();
          if (e.recipients !== body.p_expected_recipients) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
          if (e.budget_left_minor !== null && e.cost_minor > e.budget_left_minor) {
            return json(route, { code: "P0001", message: "BUDGET_EXCEEDED", details: null, hint: null }, 400);
          }
          const sent = { id: `news-${(state.newsSends ?? []).length + 1}`, body: body.p_body, created_at: new Date(nowMs()).toISOString(),
            recipients: e.recipients, estimated_cost_minor: e.cost_minor, currency: "XAF",
            segment_name: (state.segments ?? []).find((x) => x.id === body.p_segment_id)?.name ?? null, by: "Aline Mbarga",
            pending: e.recipients, skipped: 0, delivered: 0, failed: 0 };
          state.newsSends = [sent, ...(state.newsSends ?? [])];
          for (const p of news) {
            (state.patientMessages ??= {})[p.id] = [{ kind: "news", body: String(body.p_body), at: sent.created_at, status: "pending",
              channel: null, to: null, by: "Aline Mbarga" }, ...(state.patientMessages?.[p.id] ?? [])];
          }
          return json(route, { id: sent.id, recipients: e.recipients, cost_minor: e.cost_minor });
        }
        return json(route, state.newsSends ?? []);
      }
      if (name === "set_lapsed_after_months") {
        state.rpcCalls.push({ name, body });
        if (!(state.permissions ?? []).includes("clinic.settings.manage")) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        state.lapsedAfterMonths = Number(body.p_months);
        return json(route, { lapsed_after_months: state.lapsedAfterMonths });
      }
      if (name.startsWith("report_")) {
        state.rpcCalls.push({ name, body });
        // An answer can depend on the request (e.g. the period before, for the change shown on each tile).
        const raw = state.reports?.[name];
        const answer = typeof raw === "function" ? (raw as (b: Record<string, unknown>) => unknown)(body) : raw;
        return answer ? json(route, answer) : json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
      }
      if (name === "list_queue") {
        // Queue v2: waiting, in care, or after the doctor; earlier days flagged.
        const order = (v: MockState["visits"][number]) => (v.priority === "urgent" ? 0 : 1);
        const today = localDate(new Date(nowMs()).toISOString());
        const active = state.visits.filter((v) => ["waiting_nurse", "waiting_doctor", "being_seen", "after_doctor"]
          .includes(visitFlow(state, v).journey))
          .sort((a, b) => order(a) - order(b) || a.checked_in_at.localeCompare(b.checked_in_at) || a.ticket_number - b.ticket_number);
        return json(route, active.map((v) => {
          const flow = visitFlow(state, v);
          const day = v.ticket_date ?? localDate(v.checked_in_at);
          const p = state.patients.find((x) => x.id === v.patient_id)!;
          const dept = state.departments.find((d) => d.id === v.department_id);
          const who = state.clinicians.find((c) => c.membership_id === v.assigned_membership_id);
          return { ...visitJson(state, v), visit_id: v.id, patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name,
            given_names: p.given_names, sex: p.sex, date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated,
            department_id: dept?.id ?? null, department_name: dept?.name ?? null, assigned_membership_id: who?.membership_id ?? null,
            assigned_name: who?.full_name ?? null, with_membership_id: v.with_name ? "m-me" : null, with_name: v.with_name,
            ...flow, ticket_date: day, earlier: day < today, closed_at: v.closed_at ?? null, closed_by: v.closed_by_me ? USER.id : null };
        }));
      }
      if (["reception_board", "arrival_quote", "arrive_visit", "start_visit", "add_walk_in_card", "patient_left", "request_visit_waiver",
        "list_waiver_approvers", "remove_walk_in_card", "settle_visit", "move_visit_to", "list_visit_moves", "close_earlier_visit",
        "record_payment_decision", "step_back", "close_consultation", "list_backlog", "schedule_follow_up", "add_follow_up_card",
        "send_lab_to_payment", "check_in_visit", "pay_visit", "undo_visit_check_in"].includes(name)) {
        if (state.oldTodayCheckIn && ["check_in_visit", "pay_visit", "undo_visit_check_in"].includes(name)) {
          return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
        }
        // ADR 0018: the gate of a request does not check it in.
        const asked = state.oldLabCheckIn || name !== "record_payment_decision" ? null : state.labOrders.find((o) => o.id === body.p_lab_order_id);
        if (asked && !mockCheckedIn(asked)) asked.checked_in_at = null;
        return receptionRpc(route, state, name, body);
      }
      if (["take_visit_payment", "bill_visit_later"].includes(name)) {
        state.rpcCalls.push({ name, body });
        return queueFlowRpc(route, state, name, body);
      }
      if (name === "leave_queue") {
        state.rpcCalls.push({ name, body });
        const v = state.visits.find((x) => x.id === body.p_visit_id);
        if (!v) return json(route, { code: "P0001", message: "NOT_FOUND", details: null, hint: null }, 400);
        if (body.p_row_version !== v.row_version) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        if (v.status !== "clinically_closed" || v.left_queue_at) {
          return json(route, { code: "P0001", message: "INVALID_TRANSITION", details: null, hint: null }, 400);
        }
        Object.assign(v, { left_queue_at: new Date(nowMs()).toISOString(), left_reason: "finished", next_stop: null, row_version: v.row_version + 1 });
        return json(route, { ...visitJson(state, v), left_queue_at: v.left_queue_at });
      }
      if (name === "search_patients") {
        // A simplified search: name words, patient number, phone digits and sex. Enough for browser tests.
        state.searches.push(body);
        // UAT-52: a slow answer, to check an older answer never replaces a newer one.
        const slow = state.slowSearches?.[String(body.p_query ?? "").trim()];
        if (slow) await new Promise((done) => setTimeout(done, slow));
        const fold = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        const q = fold(String(body.p_query ?? "").trim());
        const digits = q.replace(/\D/g, "");
        // UAT-31: the segment filters (town and last visit here), for the owner and clinic admin.
        const seg = (body.p_segment ?? null) as Record<string, string> | null;
        if (seg && !["reports.operational.read", "clinic.settings.manage"].every((k) => (state.permissions ?? []).includes(k))) {
          return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        }
        const info = (id: string) => state.patientInfo?.[id] ?? {};
        let rows = [...state.patients].reverse().filter((p) => (!body.p_sex || p.sex === body.p_sex))
          .filter((p) => !seg || ((!seg.town || (info(p.id).city ?? "").toLowerCase() === seg.town.toLowerCase())
            && (!seg.last_visit_from || (info(p.id).last_visit ?? "") >= seg.last_visit_from)
            && (seg.messages !== "ask_again" || !!info(p.id).ask_again))).map((p) => {
          let match: string | null = null;
          if (q) {
            if (p.patient_number.toLowerCase() === q || (/^\d{1,6}$/.test(q) && p.patient_number.endsWith(`-${q.padStart(6, "0")}`))) match = "number";
            else if (digits.length >= 6 && digits.length === q.replace(/[\s+().-]/g, "").length && p.phone_primary?.includes(digits)) match = "phone";
            else if (p.legacy_register_number && registerKey(p.legacy_register_number) === registerKey(q)) match = "register";
            else if (q.split(/\s+/).every((w) => fold(`${p.family_name} ${p.given_names}`).includes(w))) match = "name";
          }
          return { ...p, match };
        }).filter((p) => !q || p.match);
        if (body.p_sort === "name") rows = rows.sort((a, b) => a.family_name.localeCompare(b.family_name));
        const offset = Number(body.p_offset ?? 0);
        return json(route, rows.slice(offset, offset + Number(body.p_limit ?? 25)).map(({ ids, id, ...p }) => ({
          ...p, patient_id: id, identifier_count: ids.length, city: info(id).city ?? null, registered_facility_id: state.facility.id,
          last_visit: seg ? info(id).last_visit ?? null : null, total_count: rows.length,
        })));
      }
      state.rpcCalls.push({ name, body });
      if (name === "create_organization") {
        if ((state.takenSlugs ?? []).includes(String(body.p_slug))) return json(route, { code: "P0001", message: "SLUG_TAKEN", details: null, hint: null }, 400);
        state.hasClinic = true;
        return json(route, { organization_id: ORG_ID, facility_id: "f-1", membership_id: "m-owner" });
      }
      if (name === "set_member_roles") {
        if (state.failNextRoleChange) {
          const code = state.failNextRoleChange;
          state.failNextRoleChange = undefined;
          return json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
        }
        const member = state.members.find((m) => m.id === body.p_membership_id);
        if (member) member.roles = body.p_role_keys as string[];
        return json(route, { membership_id: body.p_membership_id });
      }
      if (name === "set_member_status") {
        const member = state.members.find((m) => m.id === body.p_membership_id);
        if (member) member.status = body.p_status as string;
        return json(route, { membership_id: body.p_membership_id });
      }
      if (name === "update_clinic_profile" || name === "update_facility" || name === "set_clinic_logo") {
        if (state.failNextSettings) {
          const code = state.failNextSettings;
          state.failNextSettings = undefined;
          // Someone else saved first: their version is what the page reloads.
          if (code === "CONFLICT") { state.org.name = "Saved by someone else"; state.org.row_version += 1; }
          return json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
        }
        if (name === "update_clinic_profile") {
          Object.assign(state.org, { name: body.p_name, default_locale: body.p_default_locale, default_currency: body.p_default_currency });
          state.org.row_version += 1;
          return json(route, { organization_id: ORG_ID, row_version: state.org.row_version });
        }
        if (name === "update_facility") {
          Object.assign(state.facility, { name: body.p_name, code: body.p_code, timezone: body.p_timezone,
            address: body.p_address, phone: body.p_phone, email: body.p_email });
          state.facility.row_version += 1;
          return json(route, { facility_id: state.facility.id, row_version: state.facility.row_version });
        }
        const previous = state.org.logo_path;
        state.org.logo_path = (body.p_logo_path as string | null) ?? null;
        state.org.row_version += 1;
        return json(route, { organization_id: ORG_ID, row_version: state.org.row_version, previous_logo_path: previous });
      }
      if (name === "find_similar_patients") {
        const family = String(body.p_family_name).trim().toLowerCase();
        const matches = state.patients.filter((p) =>
          p.family_name.toLowerCase() === family || (body.p_phone && p.phone_primary === body.p_phone));
        return json(route, matches.map((p) => ({ ...p, patient_id: p.id, reason: p.phone_primary === body.p_phone ? "phone" : "name" })));
      }
      if (name === "register_patient") {
        const ids = body.p_identifiers as { type: string; value: string }[];
        if (ids.some((i) => state.patients.some((p) => p.ids.some((x) => x.type === i.type && x.value === i.value)))) {
          return json(route, { code: "P0001", message: "IDENTIFIER_TAKEN", details: null, hint: null }, 400);
        }
        const number = `${state.facility.code}-${String(state.patients.length + 1).padStart(6, "0")}`;
        const age = body.p_estimated_age_years as number | null;
        state.patients.push({
          id: `p-${state.patients.length + 1}`, patient_number: number, family_name: String(body.p_family_name).trim(),
          given_names: String(body.p_given_names).trim(), sex: String(body.p_sex),
          date_of_birth: (body.p_date_of_birth as string | null) ?? (age !== null ? `${new Date(nowMs()).getFullYear() - age}-01-01` : null),
          dob_is_estimated: age !== null, phone_primary: (body.p_phone_primary as string | null) ?? null,
          created_at: new Date(nowMs()).toISOString(), status: "active", ids,
        });
        state.details[`p-${state.patients.length}`] = { address_text: (body.p_address_text as string | null) ?? null };
        return json(route, { patient_id: `p-${state.patients.length}`, patient_number: number });
      }
      // Reception flow A: patients with no address ("Incomplete"). Seeded patients have one (see recordJson).
      if (name === "incomplete_patients") {
        if (!(state.permissions ?? []).includes("patient.read")) return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        const ids = body.p_patient_ids as string[];
        return json(route, ids.filter((id) => { const d = state.details[id]; return !!d && "address_text" in d && !d.address_text?.trim(); }));
      }
      if (name === "set_appointment_slot_minutes") {
        if (!(state.permissions ?? []).includes("clinic.settings.manage")) return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        const m = Number(body.p_minutes);
        if (![15, 20, 30, 45, 60].includes(m)) return json(route, { code: "P0001", message: "INVALID_SLOT_LENGTH", details: null, hint: null }, 400);
        if (state.schedules.some((sc) => sc.blocks.some((b) => minutes(b.end) - minutes(b.start) < m))) {
          return json(route, { code: "P0001", message: "SLOT_LONGER_THAN_HOURS", details: null, hint: null }, 400);
        }
        state.org.appointment_slot_minutes = m;
        for (const sc of state.schedules) { sc.slot_minutes = m; sc.row_version += 1; }
        state.rpcCalls.push({ name, body });
        return json(route, { slot_minutes: m, outside_count: 0 });
      }
      if (name === "open_patient_record") {
        const p = state.patients.find((x) => x.id === body.p_patient_id);
        if (!p) return json(route, { code: "P0001", message: "NOT_FOUND", details: null, hint: null }, 400);
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.open", section: null, fields: [] });
        const active = state.visits.find((v) => v.patient_id === p.id && ["checked_in", "in_care"].includes(v.status));
        return json(route, { ...recordJson(state, p), active_visit: active ? { ...visitJson(state, active), facility_name: state.facility.name } : null });
      }
      if (["update_patient", "set_patient_emergency_contacts", "set_patient_insurance"].includes(name)) {
        const p = state.patients.find((x) => x.id === body.p_patient_id)!;
        const d = (state.details[p.id] ??= {});
        const version = d.row_version ?? 1;
        if (state.conflictNextSave || body.p_row_version !== version) {
          // Someone else saved first: their change is what the record now holds.
          state.conflictNextSave = false;
          d.row_version = version + 1;
          d.city = "Yaoundé (changed by a colleague)";
          return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        }
        let section = "details";
        let fields: string[];
        if (name === "update_patient") {
          fields = ["phone_primary", "city"].filter((f) => (f === "city" ? body.p_city !== (d.city ?? "Douala") : body.p_phone_primary !== p.phone_primary));
          Object.assign(p, { family_name: body.p_family_name, given_names: body.p_given_names, phone_primary: body.p_phone_primary,
            ids: body.p_identifiers as { type: string; value: string }[] });
          Object.assign(d, { city: body.p_city, address_text: body.p_address_text, occupation: body.p_occupation, phone_secondary: body.p_phone_secondary });
        } else if (name === "set_patient_emergency_contacts") {
          section = "emergency_contacts";
          fields = [section];
          d.emergency_contacts = (body.p_contacts as Record<string, unknown>[]).map((c, i) => ({ id: `c-${i}`, ...c }));
        } else {
          section = "insurance";
          fields = [section];
          d.insurance = (body.p_policies as Record<string, unknown>[]).map((n, i) => ({ id: `n-${i}`, ...n }));
        }
        d.row_version = version + 1;
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.update", section, fields });
        return json(route, { row_version: d.row_version, changed_fields: fields, record: recordJson(state, p) });
      }
      if (name === "list_patient_messages") return json(route, state.patientMessages?.[String(body.p_patient_id)] ?? []);
      if (name === "set_patient_messaging") {
        const p = state.patients.find((x) => x.id === body.p_patient_id)!;
        const d = (state.details[p.id] ??= {});
        const version = d.row_version ?? 1;
        if (body.p_row_version !== version) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        const yes = body.p_consent === "yes";
        const channel = yes ? body.p_channel : null;
        const phone = yes && channel === "whatsapp" ? body.p_whatsapp_phone as string | null : null;
        if (yes && channel === "whatsapp" && !/^\+2376\d{8}$/.test(phone ?? "")) {
          return json(route, { code: "P0001", message: "INVALID_PHONE", details: null, hint: null }, 400);
        }
        d.messages = { consent: body.p_consent, channel, whatsapp_phone: phone,
          language: body.p_language ?? (d.messages?.language as string | undefined) ?? null,
          recorded_at: new Date(nowMs()).toISOString(), recorded_by: "Aline Mbarga", text_version: "v2" };
        // UAT-33: one answer for reminders and clinic messages.
        d.news = { consent: body.p_consent, recorded_at: new Date(nowMs()).toISOString(), recorded_by: "Aline Mbarga", source: "staff" };
        d.row_version = version + 1;
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.update",
          section: "messages", fields: ["message_consent"] });
        return json(route, { row_version: d.row_version, changed_fields: ["message_consent"], record: recordJson(state, p) });
      }
      if (name === "update_message_settings") {
        if (body.p_row_version !== state.org.row_version) {
          return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        }
        Object.assign(state.org, { message_confirmation: body.p_confirmation, message_day_before: body.p_day_before,
          message_hour_before: body.p_hour_before, message_recall: body.p_recall, message_evening_time: `${String(body.p_evening_time)}:00` });
        state.org.row_version += 1;
        return json(route, { row_version: state.org.row_version });
      }
      if (name === "list_patient_access") return json(route, state.access);
      const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
      const docJson = (d: MockState["documents"][number]) => ({ id: d.id, category: d.category, title: d.title, mime_type: d.mime_type,
        size_bytes: d.size_bytes, uploaded_at: d.uploaded_at, uploaded_by: d.uploaded_by,
        register_book: d.register_book ?? null, register_page: d.register_page ?? null });
      const logAccess = (action: string, section: string | null) =>
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action, section, fields: [] });
      const serviceJson = (x: MockState["services"][number]) => ({ id: x.id, name: x.name, code: x.code, category: x.category,
        archived: x.archived, row_version: x.row_version, amount_minor: x.prices[0]?.amount_minor ?? null, currency: state.org.default_currency,
        price_since: x.prices[0]?.valid_from ?? null, price_set_by: x.prices[0]?.set_by ?? null });
      if (name === "list_services") {
        return json(route, state.services.filter((x) => body.p_include_archived || !x.archived).map(serviceJson));
      }
      const checkInRows = () => Object.entries(state.checkInServices ?? {}).sort(([a], [b]) => a.localeCompare(b))
        .map(([visit_type, service_id]) => ({ visit_type, service_id }));
      if (name === "list_visit_type_services") return json(route, checkInRows());
      if (name === "set_visit_type_service") {
        if (!(state.permissions ?? []).includes("service.catalog.manage")) return fail("PERMISSION_DENIED");
        const next = { ...state.checkInServices };
        if (body.p_service_id) next[String(body.p_visit_type)] = String(body.p_service_id);
        else delete next[String(body.p_visit_type)];
        state.checkInServices = next;
        return json(route, checkInRows());
      }
      const labJson = (x: MockState["labTests"][number]) => {
        const svc = state.services.find((v) => v.id === x.service_id);
        const amount = svc && !svc.archived ? svc.prices[0]?.amount_minor ?? null : null;
        return { ...x, service_name: svc?.name ?? null, amount_minor: svc?.prices[0]?.amount_minor ?? null,
          currency: svc ? state.org.default_currency : null, updated_at: new Date(nowMs()).toISOString(), updated_by_name: "Aline Mbarga",
          // UAT-50/51: a price (0 = free) makes it orderable; the picker shows the most ordered first.
          orderable: !x.archived && amount !== null,
          recent_orders: state.labOrders.reduce((n, o) => n + o.items.filter((i) => i.test_id === x.id && i.status !== "cancelled").length, 0) };
      };
      const unpriced = (ids: string[]) => ids.some((id) => !labJson(state.labTests.find((t) => t.id === id)!).orderable);
      if (name === "list_lab_services_without_test") {
        return json(route, state.services.filter((v) => v.category === "laboratory" && !v.archived && v.prices.length > 0
          && !state.labTests.some((t) => t.service_id === v.id && !t.archived))
          .map((v) => ({ id: v.id, name: v.name, code: v.code, amount_minor: v.prices[0]!.amount_minor, currency: state.org.default_currency })));
      }
      if (name === "list_lab_tests") {
        return json(route, state.labTests.filter((x) => body.p_include_archived || !x.archived).map(labJson));
      }
      if (name === "create_lab_test" || name === "update_lab_test") {
        if (!(state.permissions ?? []).includes("lab.catalog.manage")) return fail("PERMISSION_DENIED");
        const d = body.p_definition as Record<string, unknown>;
        const params = d.parameters as Record<string, unknown>[];
        if (!params.length || params.some((x) => !String(x.name ?? "").trim())) return fail("INVALID_PARAMETERS");
        for (const x of params) {
          for (const r of (x.ranges ?? []) as Record<string, number | null>[]) {
            if (r.low === null && r.high === null) return fail("INVALID_RANGE");
            if (r.low !== null && r.high !== null && r.low! > r.high!) return fail("INVALID_RANGE");
          }
        }
        const existing = state.labTests.find((x) => x.id === body.p_test_id);
        const archived = name === "update_lab_test" ? Boolean(body.p_archived) : false;
        if (!archived && state.labTests.some((x) => x !== existing && !x.archived && x.name.toLowerCase() === String(d.name).trim().toLowerCase())) {
          return fail("NAME_TAKEN");
        }
        const fields = { name: String(d.name).trim(), code: d.code ? String(d.code).toUpperCase() : null, section: String(d.section),
          sample_type: String(d.sample_type), turnaround_hours: (d.turnaround_hours as number | null) ?? null,
          service_id: (d.service_id as string | null) ?? null, parameters: params, archived };
        if (existing) {
          if (existing.row_version !== body.p_row_version) return fail("CONFLICT");
          Object.assign(existing, fields, { row_version: existing.row_version + 1 });
          return json(route, labJson(existing));
        }
        const created = { id: `lt-${state.labTests.length + 1}`, ...fields, row_version: 1 };
        state.labTests.push(created);
        return json(route, labJson(created));
      }
      const validatedOf = (o: MockState["labOrders"][number]) => o.items
        .filter((i) => (i.validated_version ?? 0) > 0 && i.status !== "cancelled").map((i) => {
          const r = state.labResults[i.id]!.find((x) => x.version === i.validated_version)!;
          const sp = state.labSpecimens.find((x) => x.id === i.specimen_id);
          return { item_id: i.id, test_name: i.test_name, specimen_number: sp?.specimen_number ?? null, collected_at: sp?.collected_at ?? null,
            version: r.version, values: r.values, flag: r.flag, comment: r.comment, validated_at: i.validated_at,
            validated_by_name: i.validated_by_name, correcting: i.status === "resulted" };
        });
      const labPatient = (patientId: string) => {
        const p = state.patients.find((x) => x.id === patientId)!;
        return { patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
          date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated, phone_primary: p.phone_primary,
          registered_at_lab: p.registered_at_lab ?? false };
      };
      // Lab redesign: the stage, pay-before-sample and the bill, as private.lab_order_json adds them.
      const labStage = (o: MockState["labOrders"][number]) => {
        const live = o.items.filter((i) => i.status !== "cancelled").map((i) => i.status);
        if (live.length === 0) return "cancelled";
        if (live.includes("requested")) return "to_sample";
        if (live.includes("collected")) return "in_progress";
        if (live.includes("resulted")) return "to_validate";
        return "done";
      };
      const unpaid = (o: MockState["labOrders"][number]) => o.items.filter((i) => i.status !== "cancelled" && ["draft", "to_pay"].includes(i.billing));
      // ADR 0018: everything not settled, also what was billed for later. An older database does not say it.
      const owed = (o: MockState["labOrders"][number]) => o.items
        .filter((i) => i.status !== "cancelled" && ["draft", "to_pay", "invoiced"].includes(i.billing)).reduce((sum, i) => sum + (i.price_minor ?? 0), 0);
      const checkInFields = (o: MockState["labOrders"][number], v: MockState["visits"][number] | undefined) => (state.oldLabCheckIn ? {} : {
        checked_in_at: mockCheckedIn(o) ? o.checked_in_at ?? o.created_at : null, unpaid_minor: owed(o),
        in_clinic: !!v && ["checked_in", "in_care"].includes(v.status) && localDate(v.checked_in_at) === localDate(new Date(nowMs()).toISOString()),
        usual_reason: ["invoiced", "pay_later"].includes(v?.gate_outcome ?? "") ? "pay_later" : null });
      const enrich = (o: MockState["labOrders"][number]) => {
        const v = state.visits.find((x) => x.id === o.visit_id);
        // As private.lab_unpaid_before_sample: never for an urgent request or an urgent visit (UAT-44).
        const urgent = o.urgent || v?.priority === "urgent";
        return { ...o, urgent, stage: labStage(o), delivered_at: o.delivered_at ?? null, ...checkInFields(o, v),
          // 03.08d: the board stage and the gate (a request from before the gate has passed it).
          board_stage: mockLabBoardStage(o, state.oldLabCheckIn), for_doctor: v?.visit_type !== "lab_only", gate_outcome: o.gate_outcome === undefined ? "before_gate" : o.gate_outcome,
          waiver: o.waiver ?? null, due_minor: unpaid(o).reduce((sum, i) => sum + (i.price_minor ?? 0), 0),
          pay_first: state.oldLabCheckIn ? !urgent && billingInUse(state) && unpaid(o).length > 0 : !mockCheckedIn(o) && !o.cancelled_at,
          bill: { lab_visit: v?.visit_type === "lab_only", state: unpaid(o).length ? "to_pay" : "paid",
            due_minor: unpaid(o).reduce((sum, i) => sum + (i.price_minor ?? 0), 0), currency: state.org.default_currency } };
      };
      const addLabOrder = (visitId: string, source: string, tests: { id: string; note: string | null }[], extra: {
        urgent: boolean; clinical_info: string | null; prescriber: string | null }) => {
        const o = { id: `lo-${state.labOrders.length + 1}`, order_number: `KIN-LAB-2026-${String(state.labOrders.length + 1).padStart(6, "0")}`,
          visit_id: visitId, source, ...extra, requested_by_me: source === "consultation", created_at: new Date(nowMs()).toISOString(), row_version: 1,
          gate_outcome: null, sent_to_payment_at: null, checked_in_at: null,
          items: tests.map((x, i) => {
            const t = state.labTests.find((v) => v.id === x.id)!;
            const price = state.services.find((v) => v.id === t.service_id)?.prices[0]?.amount_minor ?? null;
            return { id: `li-${state.labOrders.length + 1}-${i + 1}`, test_id: t.id, test_name: t.name, note: x.note, status: "requested",
              price_minor: price, billing: price === null ? "no_price" : "draft", cancel_reason: null, row_version: 1,
              specimen_id: null, specimen_number: null, result_flag: null, result_version: 0, validated_version: 0 };
          }) };
        state.labOrders.push(o);
        mockLabRequested(state, o);
        return o;
      };
      if (name === "list_lab_worklist") {
        const perms = state.permissions ?? [];
        if (!perms.includes("lab.worklist.read")) return fail("PERMISSION_DENIED");
        const visitOf = (id: string) => state.visits.find((v) => v.id === id)!;
        // UAT-43: a request leaves the worklist once given to the patient.
        const orders = state.labOrders.filter((o) => labStage(o) !== "cancelled" && !o.delivered_at)
          .map(enrich).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.created_at.localeCompare(b.created_at))
          .map((o) => ({ ...o, requested_by_me: null, ...labPatient(visitOf(o.visit_id).patient_id),
            service_label: mockLabel(visitOf(o.visit_id)) }));
        const counts = Object.fromEntries(["to_sample", "in_progress", "to_validate", "done"]
          .map((k) => [k, orders.filter((o) => o.stage === k).length]));
        const waiting = state.visits.filter((v) => v.visit_type === "lab_only" && ["checked_in", "in_care"].includes(v.status)
          && !state.labOrders.some((o) => o.visit_id === v.id))
          .map((v) => ({ visit_id: v.id, ticket_number: v.ticket_number, checked_in_at: v.checked_in_at, priority: v.priority,
            service_label: v.service_label ?? null, ...labPatient(v.patient_id) }));
        return json(route, { orders, waiting, counts });
      }
      if (name === "list_visit_lab_orders") {
        return json(route, state.labOrders.filter((o) => o.visit_id === body.p_visit_id).map((o) => ({ ...enrich(o), results: validatedOf(o) })));
      }
      if (name === "create_lab_order") {
        const perms = state.permissions ?? [];
        if (!perms.includes("lab.specimen.manage") && !perms.includes("lab.request")) return fail("PERMISSION_DENIED");
        const ids = (body.p_test_ids ?? []) as string[];
        if (!ids.length || ids.some((id) => !state.labTests.some((t) => t.id === id && !t.archived))) return fail("INVALID_TESTS");
        if (!body.p_urgent && unpriced(ids)) return fail("TEST_NO_PRICE");
        const prescriber = String(body.p_prescriber ?? "").trim() || null;
        if (body.p_source === "external" && !prescriber) return fail("PRESCRIBER_REQUIRED");
        return json(route, addLabOrder(String(body.p_visit_id), String(body.p_source), ids.map((id) => ({ id, note: null })),
          { urgent: Boolean(body.p_urgent), clinical_info: (body.p_clinical_info as string | null) ?? null, prescriber }));
      }
      if (name === "cancel_lab_item") {
        const o = state.labOrders.find((x) => x.items.some((i) => i.id === body.p_item_id));
        const item = o?.items.find((i) => i.id === body.p_item_id);
        if (!o || !item) return fail("NOT_FOUND");
        if (item.row_version !== body.p_row_version) return fail("CONFLICT");
        if (item.status !== "requested") return fail("INVALID_TRANSITION");
        const reason = String(body.p_reason ?? "").trim();
        if (!reason) return fail("REASON_REQUIRED");
        Object.assign(item, { status: "cancelled", cancel_reason: reason, billing: item.billing === "draft" ? "removed" : item.billing,
          row_version: item.row_version + 1 });
        o.row_version += 1;
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_cancel",
          section: "lab", fields: [] });
        return json(route, o);
      }
      const labDetail = (o: MockState["labOrders"][number]) => {
        const v = state.visits.find((x) => x.id === o.visit_id)!;
        return { ...enrich(o), requested_by_me: o.requested_by_me || null, ...labPatient(v.patient_id), deliveries: o.deliveries ?? [], timezone: state.facility.timezone, facility_name: state.facility.name,
          second_validation: state.org.lab_second_validation ?? false,
          specimens: state.labSpecimens.filter((x) => x.order_id === o.id),
          results: o.items.filter((i) => i.status !== "cancelled").map((i) => {
            const t = state.labTests.find((x) => x.id === i.test_id)!;
            const r = (state.labResults[i.id] ?? []).at(-1);
            return { item_id: i.id, sample_type: t.sample_type, parameters: t.parameters, version: r?.version ?? null, values: r?.values ?? null,
              flag: r?.flag ?? null, comment: r?.comment ?? null, entered_at: r?.entered_at ?? null, entered_by_name: r?.entered_by_name ?? null,
              entered_by_me: r ? r.entered_by_name === "Aline Mbarga" : null, correction_reason: r?.correction_reason ?? null,
              validated_version: i.validated_version ?? 0, validated_at: i.validated_at ?? null, validated_by_name: i.validated_by_name ?? null };
          }) };
      };
      const labOrderOf = (itemId: string) => state.labOrders.find((x) => x.items.some((i) => i.id === itemId));
      if (name === "get_lab_order") {
        if (!(state.permissions ?? []).some((k) => k === "lab.worklist.read" || k === "lab.result.confirm_abnormal")) return fail("PERMISSION_DENIED");
        const o = state.labOrders.find((x) => x.id === body.p_order_id);
        if (!o) return fail("NOT_FOUND");
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_open", section: "lab", fields: [] });
        mockResultOpened(state, o);
        return json(route, labDetail(o));
      }
      if (name === "record_lab_extra_use") {
        // Backlog task 15: reagents used again for a rerun or a failed test.
        state.rpcCalls.push({ name, body });
        if (!(state.permissions ?? []).includes("lab.result.enter")) return fail("PERMISSION_DENIED");
        const o = labOrderOf(String(body.p_item_id));
        const it = o?.items.find((i) => i.id === body.p_item_id);
        if (!it) return fail("NOT_FOUND");
        const used = (state.labReagents ?? {})[it.test_id] ?? [];
        if (used.length === 0) return fail("NO_REAGENTS");
        return json(route, { item_id: it.id, reason: body.p_reason, no_laboratory: false,
          used: used.map((r) => ({ ...r, missing: 0 })) });
      }
      if (name === "collect_lab_samples") {
        if (!(state.permissions ?? []).includes("lab.specimen.manage")) return fail("PERMISSION_DENIED");
        const o = state.labOrders.find((x) => x.id === body.p_order_id)!;
        const ids = (body.p_item_ids ?? []) as string[];
        if (!ids.length) return fail("INVALID_TESTS");
        const items = o.items.filter((i) => ids.includes(i.id));
        if (items.some((i) => i.status !== "requested")) return fail("INVALID_TRANSITION");
        // 03.08d: no sample before the gate decides (Paid, Free, Invoiced, Pay later or covered).
        if (state.oldLabCheckIn ? o.gate_outcome === null : !mockCheckedIn(o)) return fail(state.oldLabCheckIn ? "PAYMENT_REQUIRED" : "CHECK_IN_REQUIRED");
        const types = [...new Set(items.map((i) => state.labTests.find((t) => t.id === i.test_id)!.sample_type))];
        for (const type of types) {
          const mine = items.filter((i) => state.labTests.find((t) => t.id === i.test_id)!.sample_type === type);
          const sp = { id: `sp-${state.labSpecimens.length + 1}`, order_id: o.id,
            specimen_number: `KIN-S-2026-${String(state.labSpecimens.length + 1).padStart(6, "0")}`, sample_type: type,
            item_ids: mine.map((i) => i.id), collected_at: new Date(nowMs()).toISOString(), collected_by_name: "Aline Mbarga", rejected_at: null,
            reject_reason: null, row_version: 1 };
          state.labSpecimens.push(sp);
          for (const i of mine) Object.assign(i, { status: "collected", specimen_id: sp.id, specimen_number: sp.specimen_number, row_version: i.row_version + 1 });
        }
        o.row_version += 1;
        return json(route, labDetail(o));
      }
      if (name === "reject_lab_sample") {
        const sp = state.labSpecimens.find((x) => x.id === body.p_specimen_id)!;
        const o = state.labOrders.find((x) => x.id === sp.order_id)!;
        if (sp.row_version !== body.p_row_version) return fail("CONFLICT");
        const items = o.items.filter((i) => i.specimen_id === sp.id);
        if (sp.rejected_at || items.some((i) => i.status !== "collected")) return fail("INVALID_TRANSITION");
        const reason = String(body.p_reason ?? "").trim();
        if (!reason) return fail("REASON_REQUIRED");
        Object.assign(sp, { rejected_at: new Date(nowMs()).toISOString(), reject_reason: reason, row_version: sp.row_version + 1 });
        for (const i of items) Object.assign(i, { status: "requested", specimen_id: null, specimen_number: null, row_version: i.row_version + 1 });
        o.row_version += 1;
        return json(route, labDetail(o));
      }
      if (name === "enter_lab_result") {
        if (!(state.permissions ?? []).includes("lab.result.enter")) return fail("PERMISSION_DENIED");
        const o = labOrderOf(String(body.p_item_id))!;
        const item = o.items.find((i) => i.id === body.p_item_id)!;
        if (item.row_version !== body.p_row_version) return fail("CONFLICT");
        if (!["collected", "resulted", "validated"].includes(item.status)) return fail("INVALID_TRANSITION");
        const reason = String(body.p_reason ?? "").trim();
        if ((item.validated_version ?? 0) > 0 && reason.length < 3) return fail("REASON_REQUIRED");
        const test = state.labTests.find((t) => t.id === item.test_id)!;
        const given = body.p_values as Record<string, unknown>;
        const sex = state.patients.find((p) => p.id === state.visits.find((v) => v.id === o.visit_id)!.patient_id)!.sex;
        let worst = -1;
        const values = [];
        for (const p of test.parameters as Record<string, unknown>[]) {
          const raw = given[String(p.key)];
          let flag: string | null = null;
          let range: Record<string, unknown> | null = null;
          if (p.kind === "number") {
            if (typeof raw !== "number") return fail("INVALID_RESULT");
            const r = ((p.ranges ?? []) as Record<string, number | null | string>[]).find((x) => x.sex === "any" || x.sex === undefined || x.sex === sex);
            if (r) {
              range = { low: r.low ?? null, high: r.high ?? null, critical_low: r.critical_low ?? null, critical_high: r.critical_high ?? null };
              const n = (k: string) => (r[k] ?? null) as number | null;
              flag = n("critical_low") !== null && raw < n("critical_low")! ? "critical_low"
                : n("critical_high") !== null && raw > n("critical_high")! ? "critical_high"
                : n("low") !== null && raw < n("low")! ? "low" : n("high") !== null && raw > n("high")! ? "high" : "normal";
            }
          } else if (p.kind === "choice") {
            if (!((p.choices ?? []) as string[]).includes(String(raw))) return fail("INVALID_RESULT");
            flag = ((p.abnormal ?? []) as string[]).includes(String(raw)) ? "abnormal" : "normal";
          }
          worst = Math.max(worst, flag?.startsWith("critical") ? 2 : flag && flag !== "normal" ? 1 : flag === "normal" ? 0 : -1);
          values.push({ key: p.key, name: p.name, kind: p.kind, unit: p.unit ?? null, value: raw ?? null, range, flag });
        }
        const flag = [null, "normal", "abnormal", "critical"][worst + 1] ?? null;
        const list = (state.labResults[item.id] ??= []);
        list.push({ version: list.length + 1, values, flag, comment: (body.p_comment as string | null) ?? null,
          entered_at: new Date(nowMs()).toISOString(), entered_by_name: "Aline Mbarga", correction_reason: reason || null });
        Object.assign(item, { status: "resulted", result_flag: flag, result_version: list.length, row_version: item.row_version + 1 });
        return json(route, labDetail(o));
      }
      if (name === "validate_lab_result") {
        const perms = state.permissions ?? [];
        const doctor = perms.includes("lab.result.confirm_abnormal");
        if (!perms.includes("lab.result.validate") && !doctor) return fail("PERMISSION_DENIED");
        const o = labOrderOf(String(body.p_item_id))!;
        const item = o.items.find((i) => i.id === body.p_item_id)!;
        if (item.row_version !== body.p_row_version) return fail("CONFLICT");
        if (item.status !== "resulted") return fail("INVALID_TRANSITION");
        // UAT-46: only a doctor confirms a result that is not normal.
        if (item.result_flag !== "normal" && !doctor) return fail("DOCTOR_CONFIRMS");
        const last = state.labResults[item.id]!.at(-1)!;
        if (state.org.lab_second_validation && last.entered_by_name === "Aline Mbarga") return fail("SAME_VALIDATOR");
        Object.assign(item, { status: "validated", validated_version: last.version, validated_at: new Date(nowMs()).toISOString(),
          validated_by_name: "Aline Mbarga", row_version: item.row_version + 1 });
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_validate", section: "lab", fields: [] });
        return json(route, labDetail(o));
      }
      if (name === "get_lab_report") {
        const o = state.labOrders.find((x) => x.id === body.p_order_id);
        if (!o) return fail("NOT_FOUND");
        const v = state.visits.find((x) => x.id === o.visit_id)!;
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_report", section: "lab", fields: [] });
        mockResultOpened(state, o);
        return json(route, { ...o, ...labPatient(v.patient_id), results: validatedOf(o), clinic: { name: state.org.name },
          site: { name: state.facility.name, address: null, phone: null, timezone: state.facility.timezone },
          pending: o.items.filter((i) => !(i.validated_version ?? 0) && i.status !== "cancelled").map((i) => i.test_name),
          // UAT-53: the patient's language, else the clinic's; the normal answers of choice results.
          language: (state.patients.find((x) => x.id === v.patient_id) as { preferred_language?: string | null } | undefined)?.preferred_language
            ?? state.org.default_locale.slice(0, 2),
          choice_normals: Object.fromEntries(o.items.filter((i) => (i.validated_version ?? 0) > 0 && i.status !== "cancelled").map((i) => {
            const params = (state.labTests.find((t) => t.id === i.test_id)?.parameters ?? []) as { key: string; kind: string; choices?: string[]; abnormal?: string[] }[];
            return [i.id, Object.fromEntries(params.filter((x) => x.kind === "choice")
              .map((x) => [x.key, (x.choices ?? []).filter((c) => !(x.abnormal ?? []).includes(c))]))];
          })) });
      }
      // Lab redesign: the lab on its own.
      if (name === "search_lab_patients") {
        if (!(state.permissions ?? []).includes("lab.walk_in")) return fail("PERMISSION_DENIED");
        const q = String(body.p_query ?? "").trim().toLowerCase();
        const digits = q.replace(/\D/g, "");
        const hits = state.patients.filter((x) => x.status !== "merged").map((x) => {
          const m = x.patient_number.toLowerCase() === q ? "number"
            : digits.length >= 6 && (x.phone_primary ?? "").includes(digits) ? "phone"
            : q.split(/\s+/).every((w) => `${x.family_name} ${x.given_names}`.toLowerCase().includes(w)) ? "name" : null;
          return m ? { ...labPatient(x.id), match: m } : null;
        }).filter(Boolean).slice(0, Number(body.p_limit ?? 10));
        return json(route, hits);
      }
      if (name === "create_walk_in_lab_request") {
        if (!(state.permissions ?? []).includes("lab.walk_in")) return fail("PERMISSION_DENIED");
        const ids = (body.p_test_ids ?? []) as string[];
        if (!ids.length || ids.some((id) => !state.labTests.some((t) => t.id === id && !t.archived))) return fail("INVALID_TESTS");
        if (!body.p_urgent && unpriced(ids)) return fail("TEST_NO_PRICE");
        let patientId = body.p_patient_id as string | null;
        let created = false;
        if (!patientId) {
          const n = body.p_new_patient as Record<string, unknown>;
          const family = String(n.family_name ?? "").trim();
          const given = String(n.given_names ?? "").trim();
          if (!family || !given) return fail("INVALID_NAME");
          if (state.org.require_date_of_birth && !n.date_of_birth) return fail("DATE_OF_BIRTH_REQUIRED");
          if (!body.p_confirm_new_patient && state.patients.some((x) => x.family_name.toLowerCase() === family.toLowerCase()
            && x.given_names.toLowerCase() === given.toLowerCase())) return fail("POSSIBLE_DUPLICATE");
          const age = n.estimated_age_years as number | null;
          const number = `${state.facility.code}-${String(state.patients.length + 1).padStart(6, "0")}`;
          patientId = `p-${state.patients.length + 1}`;
          state.patients.push({ id: patientId, patient_number: number, family_name: family, given_names: given, sex: String(n.sex),
            date_of_birth: (n.date_of_birth as string | null) ?? (age !== null && age !== undefined ? `${new Date(nowMs()).getFullYear() - age}-01-01` : null),
            dob_is_estimated: !n.date_of_birth && age !== null && age !== undefined, phone_primary: (n.phone as string | null) ?? null,
            created_at: new Date(nowMs()).toISOString(), status: "active", ids: [], registered_at_lab: true });
          created = true;
        }
        let visit = state.visits.find((v) => v.patient_id === patientId && ["checked_in", "in_care"].includes(v.status));
        if (!visit) {
          visit = { id: `v-lab-${state.visits.length + 1}`, patient_id: patientId, ticket_number: state.visits.length + 1, visit_type: "lab_only",
            priority: body.p_urgent ? "urgent" : "normal", status: "checked_in", waiting_for: "lab", checked_in_at: new Date(nowMs()).toISOString(),
            called_at: null, row_version: 1, with_name: null, department_id: null, assigned_membership_id: null };
          state.visits.push(visit);
        }
        const prescriber = String(body.p_prescriber ?? "").trim() || null;
        const o = addLabOrder(visit.id, prescriber ? "external" : "walk_in", ids.map((id) => ({ id, note: null })),
          { urgent: Boolean(body.p_urgent), clinical_info: null, prescriber });
        o.requested_by_me = true;
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_walk_in", section: "lab", fields: [] });
        return json(route, { ...labDetail(o), patient_created: created, visit_id: visit.id });
      }
      if (name === "cancel_lab_order") {
        const o = state.labOrders.find((x) => x.id === body.p_order_id);
        if (!o) return fail("NOT_FOUND");
        if (o.row_version !== body.p_row_version) return fail("CONFLICT");
        if (o.items.some((i) => !["requested", "cancelled"].includes(i.status))) return fail("INVALID_TRANSITION");
        const reason = String(body.p_reason ?? "").trim();
        if (reason.length < 3) return fail("REASON_REQUIRED");
        for (const i of o.items.filter((x) => x.status === "requested")) {
          Object.assign(i, { status: "cancelled", cancel_reason: reason, billing: i.billing === "draft" ? "removed" : i.billing, row_version: i.row_version + 1 });
        }
        Object.assign(o, { cancelled_at: new Date(nowMs()).toISOString(), row_version: o.row_version + 1 });
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_cancel", section: "lab", fields: [] });
        return json(route, labDetail(o));
      }
      if (name === "record_lab_delivery") {
        // UAT-43 / UAT-49: anyone who reads results logs a print; only the lab marks "given"; no SMS or WhatsApp yet.
        const perms = state.permissions ?? [];
        const method = String(body.p_method);
        if (method === "print" ? !perms.some((k) => ["lab.worklist.read", "lab.result.read", "lab.result.confirm_abnormal"].includes(k))
          : !perms.includes("lab.specimen.manage")) return fail("PERMISSION_DENIED");
        if (!["print", "given", "sms", "whatsapp"].includes(method)) return fail("INVALID_REQUEST");
        if (method === "sms" || method === "whatsapp") return fail("NOT_AVAILABLE");
        const o = state.labOrders.find((x) => x.id === body.p_order_id);
        if (!o) return fail("NOT_FOUND");
        if (labStage(o) !== "done") return fail("NOT_VALIDATED");
        const at = new Date(nowMs()).toISOString();
        (o.deliveries ??= []).push({ method, status: "done", delivered_at: at, delivered_by_name: "Aline Mbarga" });
        if (method === "print") return json(route, labDetail(o));
        o.delivered_at ??= at;
        const v = state.visits.find((x) => x.id === o.visit_id)!;
        if (v.visit_type === "lab_only" && v.waiting_for === "lab") Object.assign(v, { status: "completed", outcome: "completed", closed_at: at });
        return json(route, labDetail(o));
      }
      // ADR 0018: check-in, payment at any step, and Undo.
      if (["check_in_lab_order", "pay_lab_order", "undo_lab_step"].includes(name)) {
        if (state.oldLabCheckIn) return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
        const perms = state.permissions ?? [];
        const key = `${name}:${String(body.p_idempotency_key)}`;
        const again = state.labAnswers?.[key];
        if (again) return json(route, again);
        const o = state.labOrders.find((x) => x.id === body.p_order_id);
        if (!o) return fail("NOT_FOUND");
        const pays = ["payment.record", "lab.payment.record"].some((k) => perms.includes(k));
        const at = new Date(nowMs()).toISOString();
        const log = (action: string, extra: Record<string, unknown> = {}) => (state.labCheckIns ??= []).push({ order_id: o.id, action, at, ...extra });
        const answer = (extra: Record<string, unknown> = {}) => {
          const r = { ...labDetail(o), ...extra };
          (state.labAnswers ??= {})[key] = structuredClone(r);
          return json(route, r);
        };
        const receipts: string[] = [];
        const take = (p: { amount_minor: number; method: string; provider: string | null; reference: string | null }) => {
          if (!pays) return "PERMISSION_DENIED";
          if (o.waiver === "pending") return "WAIVER_PENDING";
          if (owed(o) === 0) return "NOTHING_TO_PAY";
          if (p.amount_minor !== owed(o)) return "AMOUNT_CHANGED";
          if (p.method === "mobile_money" && !p.reference) return "REFERENCE_REQUIRED";
          const id = `r-${state.receipts.length + 1}`;
          state.receipts.push({ id, receipt_number: `${state.facility.code}-REC-2026-${String(state.receipts.length + 1).padStart(6, "0")}`,
            invoice_id: `inv-lab-${o.id}`, total_minor: p.amount_minor, received_at: at,
            parts: [{ method: p.method, provider: p.provider, reference: p.reference, amount_minor: p.amount_minor }],
            invoice_after: null } as unknown as (typeof state.receipts)[number]);
          receipts.push(id);
          for (const i of o.items) if (["draft", "to_pay", "invoiced"].includes(i.billing)) i.billing = "paid";
          if (o.checked_in_at === undefined && o.gate_outcome === null) o.checked_in_at = null;
          o.gate_outcome ??= "paid";
          return null;
        };
        const payment = body.p_payment as Parameters<typeof take>[0] | null;
        if (name === "pay_lab_order") {
          const refused = take(payment!);
          return refused ? fail(refused) : answer({ receipt_ids: receipts });
        }
        if (!["visit.checkin", "payment.record", "lab.specimen.manage", "lab.walk_in", "lab.payment.record"].some((k) => perms.includes(k))) {
          return fail("PERMISSION_DENIED");
        }
        if (o.row_version !== body.p_row_version) return fail("CONFLICT");
        const stage = mockLabBoardStage(o);
        if (name === "undo_lab_step") {
          if (body.p_step === "check_in") {
            if (stage !== "take_sample") return fail("INVALID_TRANSITION");
            o.checked_in_at = null;
            log("undo_check_in");
          } else {
            if (stage !== "enter_result") return fail("INVALID_TRANSITION");
            for (const sp of state.labSpecimens.filter((x) => x.order_id === o.id && !x.rejected_at)) Object.assign(sp, { rejected_at: at, reject_reason: "Undo" });
            for (const i of o.items.filter((x) => x.status === "collected")) Object.assign(i, { status: "requested", specimen_id: null, specimen_number: null });
            log("undo_sample");
          }
          o.row_version += 1;
          return answer();
        }
        if (stage !== "requested") return fail("INVALID_TRANSITION");
        const refused = payment ? take(payment) : null;
        if (refused) return fail(refused);
        const left = owed(o);
        const reason = body.p_reason_code as string | null;
        const note = body.p_note as string | null;
        if (left > 0) {
          if (!reason) return fail("PAYMENT_NOT_RECEIVED");
          if (reason === "other" && String(note ?? "").trim().length < 3) return fail("REASON_REQUIRED");
          for (const i of o.items) if (["draft", "to_pay"].includes(i.billing)) i.billing = "invoiced";
          Object.assign(o, { unpaid_reason: reason, unpaid_note: note, gate_outcome: o.gate_outcome ?? "pay_later" });
        } else o.gate_outcome ??= "covered";
        o.checked_in_at = at;
        o.row_version += 1;
        log("check_in", { unpaid_minor: left, reason_code: left > 0 ? reason : null });
        return answer({ receipt_ids: receipts });
      }
      if (name === "list_lab_to_confirm") {
        if (!(state.permissions ?? []).includes("lab.result.confirm_abnormal")) return fail("PERMISSION_DENIED");
        const waits = (o: MockState["labOrders"][number]) => o.items.filter((i) => i.status === "resulted" && i.result_flag !== "normal");
        const orders = state.labOrders.filter((o) => waits(o).length > 0).map(enrich)
          .sort((a, b) => Number(waits(b).some((i) => i.result_flag === "critical")) - Number(waits(a).some((i) => i.result_flag === "critical"))
            || Number(b.urgent) - Number(a.urgent) || a.created_at.localeCompare(b.created_at))
          .map((o) => ({ ...o, requested_by_me: null, ...labPatient(state.visits.find((v) => v.id === o.visit_id)!.patient_id) }));
        return json(route, { orders });
      }
      if (name === "list_lab_history") {
        if (!(state.permissions ?? []).includes("lab.worklist.read")) return fail("PERMISSION_DENIED");
        const q = String(body.p_query ?? "").trim().toLowerCase();
        const found = state.labOrders.filter((o) => labStage(o) === "done" && o.delivered_at).map((o) => ({ ...enrich(o), requested_by_me: null,
          ...labPatient(state.visits.find((v) => v.id === o.visit_id)!.patient_id) }))
          .filter((o) => !q || `${o.family_name} ${o.given_names} ${o.patient_number} ${o.order_number} ${o.items.map((i) => i.test_name).join(" ")}`
            .toLowerCase().includes(q))
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        const offset = Number(body.p_offset ?? 0);
        return json(route, { orders: found.slice(offset, offset + Number(body.p_limit ?? 50)), total: found.length, timezone: state.facility.timezone });
      }
      if (name === "set_lab_test_price") {
        const perms = state.permissions ?? [];
        if (!perms.includes("lab.price.manage") && !perms.includes("price.manage")) return fail("PERMISSION_DENIED");
        const test = state.labTests.find((x) => x.id === body.p_test_id);
        if (!test) return fail("NOT_FOUND");
        const price = Number(body.p_price_minor);
        if (!Number.isInteger(price) || price < 0) return fail("INVALID_PRICE");
        let svc = state.services.find((v) => v.id === test.service_id);
        if (!svc) {
          svc = { ...(state.services[0] ?? {}), id: `svc-lab-${state.services.length + 1}`, name: test.name, category: "laboratory",
            archived: false, prices: [] } as unknown as MockState["services"][number];
          state.services.push(svc);
          test.service_id = svc.id;
        }
        svc.prices.unshift({ amount_minor: price, valid_from: new Date(nowMs()).toISOString(), set_by: "Aline Mbarga" });
        return json(route, labJson(test));
      }
      if (name === "list_patient_lab_results") {
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_results_open", section: "lab", fields: [] });
        return json(route, state.labOrders
          .filter((o) => state.visits.find((v) => v.id === o.visit_id)?.patient_id === body.p_patient_id && validatedOf(o).length > 0)
          .map((o) => ({ ...o, results: validatedOf(o), timezone: state.facility.timezone, facility_name: state.facility.name })));
      }
      if (name === "export_patient_fhir") {
        // 11.13: the mapper's input, as public.export_patient_fhir returns it (a small synthetic record).
        const perms = state.permissions ?? [];
        if (!["data.export", "patient.record.export", "clinical.read", "clinical.write"].every((k) => perms.includes(k))) return fail("PERMISSION_DENIED");
        const p = state.patients.find((x) => x.id === body.p_patient_id);
        if (!p) return fail("NOT_FOUND");
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.fhir_export",
          section: String(body.p_reason), fields: [] });
        const at = new Date(nowMs()).toISOString();
        const fac = { id: state.facility.id, name: state.facility.name, code: state.facility.code, address: null, phone: null, timezone: state.facility.timezone };
        const visits = state.visits.filter((v) => v.patient_id === p.id);
        return json(route, {
          generated_at: at, reason: body.p_reason, exported_by: USER.fullName,
          organization: { id: ORG_ID, name: state.org.name, country_code: "CM", currency: state.org.default_currency },
          facilities: [fac], practitioners: [],
          patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
            date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated, phone_primary: p.phone_primary, phone_secondary: null,
            address_text: null, city: "Douala", preferred_language: "fr", occupation: null, status: "active", merged_into_id: null,
            registered_facility_id: fac.id, updated_at: at, identifiers: [], contacts: [] },
          allergies: [{ id: "00000000-0000-4000-8000-0000000000a1", label: "Pénicilline", allergy_type: "drug", severity: "severe", detail: "Urticaire", recorded_at: at }],
          encounters: visits.map((v) => ({ id: v.id, patient_id: p.id, facility_id: fac.id, facility_name: fac.name, visit_type: v.visit_type,
            service: "consultation", priority: v.priority, status: v.status, outcome: v.outcome ?? null, ticket: `C-${String(v.ticket_number).padStart(3, "0")}`,
            ticket_date: v.checked_in_at.slice(0, 10), checked_in_at: v.checked_in_at, closed_at: v.closed_at ?? null, cancelled_at: null,
            cancel_reason: null, assigned_id: null, assigned_name: v.with_name })),
          vitals: [], requests: [], lab_reports: [], invoices: [], medications: [],
          conditions: visits.slice(0, 1).map((v) => ({ id: "00000000-0000-4000-8000-0000000000c1", note_id: "00000000-0000-4000-8000-0000000000d1",
            visit_id: v.id, position: 1, recorded_at: at, recorder_id: null, code: "J02.9", label: "Pharyngite aiguë", certainty: "confirmed" })),
        });
      }
      if (name === "get_fhir_api" || name === "set_fhir_api") {
        if (!(state.permissions ?? ["clinic.settings.manage"]).includes("clinic.settings.manage")) return fail("PERMISSION_DENIED");
        state.fhirApi ??= { enabled: false, enabled_at: null, enabled_by: null };
        if (name === "set_fhir_api") {
          if ((state.roleKey ?? "owner") !== "owner") return fail("PERMISSION_DENIED");
          state.fhirApi = body.p_enabled ? { enabled: true, enabled_at: new Date(nowMs()).toISOString(), enabled_by: USER.fullName }
            : { enabled: false, enabled_at: null, enabled_by: null };
        }
        return json(route, state.fhirApi);
      }
      if (name === "export_patient_record") {
        // TD-171: the whole record, as public.export_patient_record returns it (signed notes only, oldest first).
        state.rpcCalls.push({ name, body });
        const perms = state.permissions ?? [];
        if (!["patient.record.export", "clinical.read", "clinical.write"].every((k) => perms.includes(k))) return fail("PERMISSION_DENIED");
        const p = state.patients.find((x) => x.id === body.p_patient_id);
        if (!p) return fail("NOT_FOUND");
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.record_export",
          section: String(body.p_reason), fields: [] });
        const visits = state.visits.filter((v) => v.patient_id === p.id).sort((a, b) => a.checked_in_at.localeCompare(b.checked_in_at));
        return json(route, {
          clinic: { name: state.org.name }, site: { name: state.facility.name, address: null, phone: null, timezone: state.facility.timezone },
          sites: [state.facility.name], printed_at: new Date(nowMs()).toISOString(), printed_by: USER.fullName, reason: body.p_reason,
          patient: recordJson(state, p), clinical: clinicalJson(state, p.id),
          visits: visits.map((v) => ({ ...visitJson(state, v), ticket_date: v.ticket_date ?? v.checked_in_at.slice(0, 10),
            outcome: v.outcome ?? null, closed_at: v.closed_at ?? null, facility_name: state.facility.name, timezone: state.facility.timezone,
            assigned_name: v.with_name, notes: state.notes.filter((n) => n.visit_id === v.id && n.current_version > 0)
              .map((n) => { const copy: Record<string, unknown> = { ...n, is_mine: n.mine }; delete copy.draft; delete copy.amend_reason; return copy; }) })),
          lab: state.labOrders.filter((o) => visits.some((v) => v.id === o.visit_id) && validatedOf(o).length > 0)
            .map((o) => ({ ...o, results: validatedOf(o), timezone: state.facility.timezone, facility_name: state.facility.name })),
          documents: state.documents.filter((d) => d.patient_id === p.id && !d.removed).map(docJson),
        });
      }
      if (["list_pharmacy_queue", "get_prescription_dispensing", "dispense_prescription", "return_dispensed", "list_dispensations",
        "list_batch_recipients", "link_item_service", "add_medicine", "set_medicine_price", "set_prescription_only", "bill_prescription",
        "list_pharmacy_board"].includes(name)) {
      return pharmacyRpc(route, state, name, body);
    }
      if (["create_counter_sale", "list_counter_sales", "hand_over_counter_sale", "cancel_counter_sale", "list_counter_bills",
        "get_counter_sale", "get_counter_bill"].includes(name)) return counterRpc(route, state, name, body);
      if (["list_stock_setup", "save_stock_category", "save_inventory_item", "save_stock_location", "receive_stock", "issue_stock",
        "stock_on_hand", "list_stock_movements", "transfer_stock", "list_lab_test_reagents", "set_lab_test_reagents",
        "request_stock_adjustment", "decide_stock_adjustment", "cancel_stock_adjustment", "list_stock_adjustments",
        "start_stock_count", "save_stock_count", "decide_stock_count", "cancel_stock_count", "list_stock_counts", "stock_consumption",
        "stock_alerts", "stock_valuation", "list_purchase_orders", "save_purchase_order", "place_purchase_order", "end_purchase_order",
        "receive_purchase_order",
      ].includes(name)) return stockRpc(route, state, name, body);
      if (name.includes("supplier") || ["accounts_receivable", "accounts_payable", "finance_statement", "cash_flow", "export_finance"]
        .includes(name)) return payablesRpc(route, state, name, body);
      if (name.includes("expense") || name === "transaction_register") return expenseRpc(route, state, name, body);
      if (name.endsWith("cash_session") || name === "list_cash_sessions" || name === "cash_discrepancies") {
        return cashSessionRpc(route, state, name, body);
      }
      if (name === "lab_revenue") {
        if (!(state.permissions ?? []).includes("finance.reports.read")) return fail("PERMISSION_DENIED");
        const rows = new Map<string, Record<string, unknown>>();
        for (const o of state.labOrders) for (const i of o.items) {
          if (i.status === "cancelled") continue;
          const r = (rows.get(i.test_id) ?? rows.set(i.test_id, { test_id: i.test_id, test_name: i.test_name, done: 0, billed_minor: 0,
            paid_minor: 0, to_pay_minor: 0, no_price: 0, not_billed: 0, validated: 0, avg_turnaround_hours: null }).get(i.test_id))! as Record<string, number>;
          r.done! += 1;
          if (i.price_minor === null) r.no_price! += 1;
          else if (i.billing === "paid") { r.billed_minor! += i.price_minor; r.paid_minor! += i.price_minor; }
          else if (i.billing === "removed") r.not_billed! += 1;
          else { r.billed_minor! += i.price_minor; r.to_pay_minor! += i.price_minor; }
          if (i.validated_at) { r.validated! += 1; r.avg_turnaround_hours = 1.5; }
        }
        return json(route, { currency: state.org.default_currency, from: body.p_from, to: body.p_to,
          tests: [...rows.values()].sort((a, b) => String(a.test_name).localeCompare(String(b.test_name))) });
      }
      if (name === "update_security_settings") {
        if (body.p_row_version !== state.org.row_version) return fail("CONFLICT");
        state.org.require_second_factor = Boolean(body.p_require_second_factor);
        state.org.row_version += 1;
        return json(route, { require_second_factor: state.org.require_second_factor, row_version: state.org.row_version });
      }
      // Queue services (queue-services.md): walk-ins for Lab, Pharmacy or Imaging, each with its own number of the day.
      if (["check_in_service", "service_queue", "finish_service_visit", "set_queue_services"].includes(name)) {
        const perms = state.permissions ?? [];
        const has = (...k: string[]) => k.some((x) => perms.includes(x));
        const desk = has("visit.checkin", "payment.record", "invoice.bill_later");
        const services = state.org.queue_services ?? ["consultation", "lab", "pharmacy", "imaging"]
          .map((service, n) => ({ service, prefix: "CLPI"[n]!, enabled: n < 2 }));
        const kind = (v: MockState["visits"][number]) => v.service ?? (v.visit_type === "lab_only" ? "lab" : "consultation");
        if (name === "set_queue_services") {
          if (!has("clinic.settings.manage")) return fail("PERMISSION_DENIED");
          if (body.p_row_version !== state.org.row_version) return fail("CONFLICT");
          const list = (body.p_services as { service: string; prefix: string; enabled: boolean }[]).map((s) => ({
            service: s.service, prefix: String(s.prefix).trim().toUpperCase(), enabled: s.service === "consultation" || (s.service !== "pharmacy" && s.enabled !== false) }));
          if (list.length !== 4 || list.some((s) => !/^[A-Z]{1,3}$/.test(s.prefix)) || new Set(list.map((s) => s.prefix)).size !== 4) {
            return fail("INVALID_SERVICES");
          }
          state.org.queue_services = list;
          state.org.row_version += 1;
          return json(route, { queue_services: list, row_version: state.org.row_version });
        }
        if (name === "check_in_service") {
          const service = String(body.p_service);
          if (!(desk || (service === "lab" && has("lab.walk_in")))) {
            return fail("PERMISSION_DENIED");
          }
          const setting = services.find((s) => s.service === service);
          if (!setting?.enabled || service === "pharmacy") return fail("SERVICE_OFF");
          if (state.visits.some((v) => v.patient_id === body.p_patient_id && ["checked_in", "in_care"].includes(v.status))) {
            return fail("ALREADY_CHECKED_IN");
          }
          const n = state.visits.filter((v) => kind(v) === service && v.service_label).length + 1;
          const label = `${setting.prefix}-${String(n).padStart(3, "0")}`;
          const v: MockState["visits"][number] = { id: `v-${service}-${state.visits.length + 1}`, patient_id: String(body.p_patient_id),
            ticket_number: state.visits.length + 1, visit_type: `${service}_only`, priority: body.p_urgent ? "urgent" : "normal",
            status: "checked_in", waiting_for: service, checked_in_at: new Date(nowMs()).toISOString(), called_at: null, row_version: 1,
            with_name: null, department_id: null, assigned_membership_id: null, service, service_label: label };
          state.visits.push(v);
          return json(route, { id: v.id, ticket_number: v.ticket_number, status: v.status, service, service_label: label });
        }
        if (name === "service_queue") {
          const rows = state.visits.filter((v) => v.status === "checked_in" && ["lab", "pharmacy", "imaging"].includes(v.waiting_for))
            .map((v) => {
              const pt = state.patients.find((x) => x.id === v.patient_id)!;
              return { visit_id: v.id, row_version: v.row_version, service: v.waiting_for, service_label: v.service_label ?? null,
                ticket_number: v.ticket_number, priority: v.priority, checked_in_at: v.checked_in_at,
                has_tests: state.labOrders.some((o) => o.visit_id === v.id), patient_id: pt.id, patient_number: pt.patient_number,
                family_name: pt.family_name, given_names: pt.given_names, sex: pt.sex, date_of_birth: pt.date_of_birth,
                dob_is_estimated: pt.dob_is_estimated };
            });
          return json(route, rows);
        }
        const v = state.visits.find((x) => x.id === body.p_visit_id);
        if (!v) return fail("NOT_FOUND");
        const ok = v.waiting_for === "pharmacy" ? desk || has("pharmacy.dispense")
          : v.waiting_for === "lab" ? desk || has("lab.walk_in")
          : v.waiting_for === "imaging" ? desk || has("triage.record", "visit.close_clinical") : true;
        if (!ok) return fail("PERMISSION_DENIED");
        if (v.row_version !== body.p_row_version) return fail("CONFLICT");
        if (v.status !== "checked_in" || !["lab", "pharmacy", "imaging"].includes(v.waiting_for)) return fail("INVALID_TRANSITION");
        if (!mockSettled(state, v)) return fail("NOT_SETTLED");
        v.left_reason = "finished";
        v.status = "clinically_closed";
        v.outcome = "home";
        v.closed_at = new Date(nowMs()).toISOString();
        v.left_queue_at = v.closed_at;
        v.row_version += 1;
        return json(route, { id: v.id, status: v.status, row_version: v.row_version });
      }
      if (name === "update_lab_settings") {
        if (body.p_row_version !== state.org.row_version) return fail("CONFLICT");
        state.org.lab_second_validation = Boolean(body.p_second_validation);
        state.org.row_version += 1;
        return json(route, { lab_second_validation: state.org.lab_second_validation, row_version: state.org.row_version });
      }
      if (name === "list_service_prices") {
        const x = state.services.find((v) => v.id === body.p_service_id)!;
        return json(route, x.prices.map((p) => ({ ...p, currency: state.org.default_currency })));
      }
      if (name === "create_service" || name === "update_service") {
        const nameValue = String(body.p_name).trim().replace(/\s+/g, " ");
        const code = body.p_code ? String(body.p_code).toUpperCase() : null;
        const others = state.services.filter((v) => !v.archived && v.id !== body.p_service_id);
        if (!body.p_archived && others.some((v) => v.name.toLowerCase() === nameValue.toLowerCase())) return fail("NAME_TAKEN");
        if (!body.p_archived && code && others.some((v) => v.code === code)) return fail("SERVICE_CODE_TAKEN");
        if (name === "create_service") {
          const x = { id: `svc-${state.services.length + 1}`, name: nameValue, code, category: String(body.p_category), archived: false,
            row_version: 1, prices: [{ amount_minor: Number(body.p_amount_minor), valid_from: new Date(nowMs()).toISOString(), set_by: "Aline Mbarga" }] };
          state.services.push(x);
          return json(route, serviceJson(x));
        }
        const x = state.services.find((v) => v.id === body.p_service_id)!;
        if (x.row_version !== body.p_row_version) return fail("CONFLICT");
        Object.assign(x, { name: nameValue, code, category: String(body.p_category), archived: Boolean(body.p_archived) });
        x.row_version += 1;
        return json(route, serviceJson(x));
      }
      if (name === "set_service_price") {
        const x = state.services.find((v) => v.id === body.p_service_id)!;
        if (x.row_version !== body.p_row_version) return fail("CONFLICT");
        x.prices.unshift({ amount_minor: Number(body.p_amount_minor), valid_from: new Date(nowMs()).toISOString(), set_by: "Aline Mbarga" });
        x.row_version += 1;
        return json(route, serviceJson(x));
      }
      if (DHIS2_RPCS.includes(name)) return dhis2Rpc(route, state, name, body);
      if (BULK_RPCS.includes(name)) return bulkImportRpc(route, state, name, body, logAccess);
      // 02.12 register import (docs/feature-specs/02.12-register-import.md), simplified.
      if (["check_patient_import", "import_patient", "add_register_page", "get_register_info", "list_register_diagnoses",
        "set_patient_register", "update_register_import"].includes(name)) {
        const perms = state.permissions ?? ["patient.create", "patient.read", "patient.update", "clinical.read", "clinical.write",
          "patient.documents.read", "patient.documents.upload"];
        const clinician = perms.includes("clinical.read") && perms.includes("clinical.write");
        const imports = (state.registerImports ??= []);
        const importJson = (i: (typeof imports)[number], withHistory: boolean) => ({
          id: i.id, legacy_register_number: i.legacy_register_number, register_book: i.register_book, register_page: i.register_page,
          decision: i.decision, imported_at: i.imported_at, imported_by: "Aline Mbarga", row_version: i.row_version,
          ...(withHistory ? { first_visit_on: i.first_visit_on, first_visit_approximate: i.first_visit_approximate,
            history_summary: i.history_summary, key_diagnoses: i.key_diagnoses, other_conditions: i.other_conditions ?? [],
            override_reason: i.override_reason } : {}),
        });
        const record = (body.p_record ?? {}) as Record<string, unknown>;
        const matchesFor = () => {
          const family = String(record.family_name ?? "").trim().toLowerCase();
          const given = String(record.given_names ?? "").trim().toLowerCase();
          const key = record.legacy_register_number ? registerKey(String(record.legacy_register_number)) : null;
          return state.patients.filter((p) => p.status !== "merged").map((p) => ({ p, reasons: [
            p.family_name.toLowerCase() === family && p.given_names.toLowerCase() === given ? "name" : null,
            record.phone && p.phone_primary === record.phone ? "phone" : null,
            key && p.legacy_register_number && registerKey(p.legacy_register_number) === key ? "register" : null,
          ].filter(Boolean) })).filter((m) => m.reasons.length > 0).slice(0, 5);
        };
        if (name === "check_patient_import" || name === "import_patient") {
          if (!perms.includes("patient.create") || !perms.includes("patient.read")) return fail("PERMISSION_DENIED");
          if (!record.sex) return fail("SEX_REQUIRED");
          if (!record.phone && !record.legacy_register_number) return fail("PHONE_OR_REGISTER_REQUIRED");
        }
        if (name === "check_patient_import") {
          return json(route, { matches: matchesFor().map(({ p, reasons }) => ({ patient_id: p.id, patient_number: p.patient_number,
            family_name: p.family_name, given_names: p.given_names, sex: p.sex, date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated,
            phone: p.phone_primary, legacy_register_number: p.legacy_register_number ?? null, register_book: p.register_book ?? null, reasons })) });
        }
        if (name === "import_patient") {
          state.rpcCalls.push({ name, body });
          let patient: (typeof state.patients)[number] | undefined;
          let decision = "linked";
          if (body.p_decision === "use_existing") {
            patient = state.patients.find((p) => p.id === body.p_patient_id);
            if (!patient) return fail("NOT_FOUND");
            if (!patient.legacy_register_number) Object.assign(patient, { legacy_register_number: record.legacy_register_number ?? null,
              register_book: record.register_book ?? null, register_page: record.register_page ?? null });
          } else {
            const matches = matchesFor();
            const reason = String(body.p_reason ?? "").trim();
            if (matches.length > 0 && !reason) return fail("POSSIBLE_DUPLICATE");
            if (reason && (reason.length < 3 || reason.length > 300)) return fail("REASON_REQUIRED");
            decision = matches.length > 0 ? "created_anyway" : "created";
            const age = (record.estimated_age_years as number | null) ?? null;
            patient = { id: `p-${state.patients.length + 1}`, patient_number: `${state.facility.code}-${String(state.patients.length + 1).padStart(6, "0")}`,
              family_name: String(record.family_name), given_names: String(record.given_names), sex: String(record.sex),
              date_of_birth: (record.date_of_birth as string | null) ?? (age !== null ? `${new Date(nowMs()).getFullYear() - age}-01-01` : null),
              dob_is_estimated: age !== null, phone_primary: (record.phone as string | null) ?? null, created_at: new Date(nowMs()).toISOString(),
              status: "active", ids: [], legacy_register_number: (record.legacy_register_number as string | null) ?? null,
              register_book: (record.register_book as string | null) ?? null, register_page: (record.register_page as string | null) ?? null,
              source: "register", imported_at: new Date(nowMs()).toISOString() };
            state.patients.push(patient);
          }
          const imp = { id: `imp-${imports.length + 1}`, patient_id: patient.id, decision,
            legacy_register_number: (record.legacy_register_number as string | null) ?? null, register_book: (record.register_book as string | null) ?? null,
            register_page: (record.register_page as string | null) ?? null, first_visit_on: (record.first_visit_on as string | null) ?? null,
            first_visit_approximate: record.first_visit_approximate === true, history_summary: (record.history_summary as string | null) ?? null,
            key_diagnoses: (record.key_diagnoses as string[] | undefined) ?? [],
            other_conditions: (record.other_conditions as string[] | undefined) ?? [], override_reason: decision === "created_anyway" ? String(body.p_reason) : null,
            imported_at: new Date(nowMs()).toISOString(), row_version: 1 };
          imports.push(imp);
          logAccess("patient.import", null);
          return json(route, { patient_id: patient.id, patient_number: patient.patient_number, import_id: imp.id, decision });
        }
        if (name === "add_register_page") {
          if (!perms.includes("patient.documents.upload")) return fail("PERMISSION_DENIED");
          const upload = state.uploads.find((u) => u.includes(`/patients/${String(body.p_patient_id)}/${String(body.p_document_id)}.`));
          if (!upload) return fail("FILE_NOT_FOUND");
          state.rpcCalls.push({ name, body });
          const existing = state.documents.find((d) => d.id === body.p_document_id);
          if (existing) return json(route, docJson(existing));
          const book = (body.p_book as string | null) ?? null;
          const page = (body.p_page as string | null) ?? null;
          const d = { id: String(body.p_document_id), patient_id: String(body.p_patient_id), category: "register_page",
            title: ["Register", book, page].filter(Boolean).join(" · "), mime_type: "image/jpeg", size_bytes: 245_760,
            uploaded_at: new Date(nowMs()).toISOString(), uploaded_by: "Aline Mbarga", register_book: book, register_page: page };
          state.documents.push(d);
          logAccess("patient.document_add", "register_page");
          return json(route, docJson(d));
        }
        const p = state.patients.find((x) => x.id === body.p_patient_id);
        if (name === "get_register_info") {
          if (!p) return fail("NOT_FOUND");
          const mine = imports.filter((i) => i.patient_id === p.id);
          if (clinician && mine.length > 0) logAccess("patient.import_open", null);
          return json(route, { row_version: p.register_rv ?? 1, legacy_register_number: p.legacy_register_number ?? null,
            register_book: p.register_book ?? null, register_page: p.register_page ?? null, source: p.source ?? "qlinicpal",
            imported_at: p.imported_at ?? null, imported_by: p.imported_at ? "Aline Mbarga" : null,
            page_count: state.documents.filter((d) => d.patient_id === p.id && d.category === "register_page" && !d.removed).length,
            with_history: clinician, imports: mine.map((i) => importJson(i, clinician)) });
        }
        if (name === "list_register_diagnoses") {
          if (!clinician) return fail("PERMISSION_DENIED");
          const open = (pid: string) => (state.clinical[pid]?.chronic ?? []).filter((c) => !c.ended_at).map((c) => c.programme);
          return json(route, imports.filter((i) => !body.p_patient_id || i.patient_id === body.p_patient_id).flatMap((i) => {
            const pt = state.patients.find((x) => x.id === i.patient_id)!;
            return i.key_diagnoses.filter((d) => !open(pt.id).includes(d)).map((programme) => ({ patient_id: pt.id, patient_number: pt.patient_number,
              family_name: pt.family_name, given_names: pt.given_names, programme, imported_at: i.imported_at }));
          }));
        }
        if (name === "set_patient_register") {
          if (!p) return fail("NOT_FOUND");
          if ((p.register_rv ?? 1) !== body.p_row_version) return fail("CONFLICT");
          state.rpcCalls.push({ name, body });
          Object.assign(p, { legacy_register_number: body.p_number ?? null, register_book: body.p_book ?? null, register_page: body.p_page ?? null,
            register_rv: (p.register_rv ?? 1) + 1 });
          logAccess("patient.register_edit", null);
          return json(route, { row_version: p.register_rv });
        }
        // update_register_import
        if (!clinician) return fail("PERMISSION_DENIED");
        const i = imports.find((x) => x.id === body.p_import_id);
        if (!i) return fail("NOT_FOUND");
        if (i.row_version !== body.p_row_version) return fail("CONFLICT");
        state.rpcCalls.push({ name, body });
        Object.assign(i, { first_visit_on: body.p_first_visit_on ?? null, first_visit_approximate: body.p_first_visit_approximate === true,
          history_summary: body.p_history_summary ?? null, key_diagnoses: body.p_key_diagnoses ?? [],
          other_conditions: (body.p_other_conditions as string[] | null | undefined) ?? i.other_conditions ?? [], row_version: i.row_version + 1 });
        logAccess("patient.import_edit", null);
        return json(route, importJson(i, true));
      }
      if (name === "list_patient_documents") {
        return json(route, state.documents.filter((d) => d.patient_id === body.p_patient_id && !d.removed).reverse().map(docJson));
      }
      if (name === "add_patient_document") {
        const upload = state.uploads.find((u) => u.includes(`/patients/${String(body.p_patient_id)}/${String(body.p_document_id)}.`));
        if (!upload) return fail("FILE_NOT_FOUND");
        const existing = state.documents.find((d) => d.id === body.p_document_id);
        if (existing) return json(route, docJson(existing));
        const d = { id: String(body.p_document_id), patient_id: String(body.p_patient_id), category: String(body.p_category),
          title: String(body.p_title).trim(), mime_type: upload.endsWith(".pdf") ? "application/pdf" : "image/jpeg", size_bytes: 245_760,
          uploaded_at: new Date(nowMs()).toISOString(), uploaded_by: "Aline Mbarga" };
        state.documents.push(d);
        logAccess("patient.document_add", d.category);
        return json(route, docJson(d));
      }
      if (name === "open_patient_document") {
        const d = state.documents.find((x) => x.id === body.p_document_id && !x.removed);
        if (!d) return fail("NOT_FOUND");
        logAccess("patient.document_open", d.category);
        const ext = d.mime_type === "application/pdf" ? "pdf" : "jpg";
        return json(route, { ...docJson(d), storage_path: `org/${ORG_ID}/patients/${d.patient_id}/${d.id}.${ext}` });
      }
      if (name === "remove_patient_document") {
        const d = state.documents.find((x) => x.id === body.p_document_id && !x.removed);
        if (!d) return fail("NOT_FOUND");
        d.removed = String(body.p_reason);
        logAccess("patient.document_remove", null);
        return json(route, { id: d.id, removed: true });
      }
      if (name === "list_possible_duplicates") {
        const active = state.patients.filter((p) => p.status !== "merged");
        const rows = [];
        for (const a of active) {
          for (const b of active) {
            if (a.id >= b.id || state.dismissed.includes(`${a.id}:${b.id}`)) continue;
            const sameName = a.family_name.toLowerCase() === b.family_name.toLowerCase();
            const samePhone = a.phone_primary !== null && a.phone_primary === b.phone_primary;
            if (!sameName && !samePhone) continue;
            const side = (x: typeof a, k: string) => ({ [`patient_${k}`]: x.id, [`${k}_number`]: x.patient_number,
              [`${k}_family_name`]: x.family_name, [`${k}_given_names`]: x.given_names, [`${k}_sex`]: x.sex,
              [`${k}_date_of_birth`]: x.date_of_birth, [`${k}_dob_is_estimated`]: x.dob_is_estimated, [`${k}_phone`]: x.phone_primary });
            rows.push({ ...side(a, "a"), ...side(b, "b"), reason: sameName ? "name" : "phone" });
          }
        }
        return json(route, rows);
      }
      if (name === "possible_duplicate_patients") {
        if (!(state.permissions ?? []).includes("patient.merge")) return json(route, { code: "P0001", message: "PERMISSION_DENIED", details: null, hint: null }, 400);
        const active = state.patients.filter((p) => p.status !== "merged");
        const rows = [];
        for (const id of body.p_patient_ids as string[]) {
          const a = active.find((p) => p.id === id);
          if (!a) continue;
          const b = active.find((x) => x.id !== a.id && !state.dismissed.includes([a.id, x.id].sort().join(":"))
            && (x.family_name.toLowerCase() === a.family_name.toLowerCase() || (a.phone_primary !== null && a.phone_primary === x.phone_primary)));
          if (b) rows.push({ patient_id: a.id, other_id: b.id, reason: a.phone_primary === b.phone_primary ? "phone" : "name" });
        }
        return json(route, rows);
      }
      if (name === "dismiss_possible_duplicate") {
        const [a, b] = [String(body.p_patient_a), String(body.p_patient_b)].sort();
        state.dismissed.push(`${a}:${b}`);
        return json(route, { dismissed: true });
      }
      if (name === "merge_patients") {
        const keep = state.patients.find((x) => x.id === body.p_keep_id)!;
        const merge = state.patients.find((x) => x.id === body.p_merge_id)!;
        const version = (id: string) => state.details[id]?.row_version ?? 1;
        if (version(keep.id) !== body.p_keep_version || version(merge.id) !== body.p_merge_version) return fail("CONFLICT");
        if (state.visits.some((v) => v.patient_id === merge.id && ["checked_in", "in_care"].includes(v.status))) return fail("PATIENT_IN_VISIT");
        const visits = state.visits.filter((v) => v.patient_id === merge.id).map((v) => v.id);
        state.visits.forEach((v) => { if (v.patient_id === merge.id) v.patient_id = keep.id; });
        const documents = state.documents.filter((d) => d.patient_id === merge.id).map((d) => d.id);
        state.documents.forEach((d) => { if (d.patient_id === merge.id) d.patient_id = keep.id; });
        const identifiers = merge.ids.map((_, i) => `i-${i}`);
        keep.ids = [...keep.ids, ...merge.ids];
        merge.ids = [];
        const fields = !keep.phone_primary && merge.phone_primary ? ["phone_primary"] : [];
        keep.phone_primary ??= merge.phone_primary;
        Object.assign(merge, { status: "merged", merged_into_number: keep.patient_number });
        (state.details[keep.id] ??= {}).row_version = version(keep.id) + 1;
        return json(route, { kept_patient_id: keep.id, merged_patient_id: merge.id,
          moved: { visits, documents, identifiers, emergency_contacts: false, insurance: false, fields_filled: fields } });
      }
      if (name === "list_billing_visits") {
        // Visits without a ticket date are today's.
        const day = (v: MockState["visits"][number]) => v.ticket_date ?? null;
        return json(route, state.visits.filter((v) => day(v) === ((body.p_date as string | undefined) ?? null)).map((v) => {
          const p = state.patients.find((x) => x.id === v.patient_id)!;
          const issued = state.invoices.filter((i) => i.visit_id === v.id && i.status !== "draft");
          const total = issued.reduce((sum, i) => sum + i.total_minor, 0);
          const paid = issued.reduce((sum, i) => sum + i.paid_minor, 0);
          return { visit_id: v.id, ticket_number: v.ticket_number, ticket_date: v.ticket_date ?? "2026-12-06", visit_status: v.status, priority: v.priority,
            checked_in_at: v.checked_in_at, patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name,
            given_names: p.given_names, billing_state: visitBillingState(state, v.id), total_minor: total, paid_minor: paid,
            due_minor: total - paid, currency: state.org.default_currency };
        }));
      }
      if (name === "get_visit_billing") {
        const v = state.visits.find((x) => x.id === body.p_visit_id);
        if (!v) return fail("NOT_FOUND");
        const p = state.patients.find((x) => x.id === v.patient_id)!;
        const invoices = state.invoices.filter((i) => i.visit_id === v.id);
        return json(route, {
          visit: { id: v.id, ticket_number: v.ticket_number, ticket_date: "2026-12-06", status: v.status, priority: v.priority,
            facility_name: state.facility.name, timezone: state.facility.timezone },
          patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names },
          billing_state: visitBillingState(state, v.id), payment_required: paymentRequired(state, v), currency: state.org.default_currency,
          other_due_minor: state.invoices.filter((i) => i.status !== "draft" && i.visit_id !== v.id
            && state.visits.find((x) => x.id === i.visit_id)?.patient_id === v.patient_id)
            .reduce((sum, i) => sum + i.total_minor - i.paid_minor, 0),
          invoices: invoices.map((i) => invoiceJson(state, i)),
          discount_threshold: { percent: state.org.discount_threshold_percent, fixed_minor: state.org.discount_threshold_minor },
          receipts: state.receipts.filter((r) => invoices.some((i) => i.id === r.invoice_id))
            .map((r) => ({ id: r.id, receipt_number: r.receipt_number, total_minor: r.total_minor, received_at: r.received_at,
              reversed: !!r.reversed_at, invoice_ids: [r.invoice_id] })),
          // 03.08d: the visit's decision at the payment gate (the mock keeps one per visit, made by the signed-in person).
          decisions: v.gate_outcome ? [{ id: `pd-${v.id}`, lab_order_id: null, lab_order_number: null, outcome: v.gate_outcome,
            prepaid: !!v.prepaid, source: "board", reason: v.gate_reason ?? null, payer_kind: null, payer_name: null, due_on: null, amount_minor: null,
            method: null, decided_at: v.gate_at ?? v.checked_in_at, decided_by_name: USER.fullName, requested_by_name: null }] : [],
        });
      }
      if (name === "list_unbilled_visits") {
        // Paid later while no price was linked, and only tests or medicines on the bill (ADR 0016).
        return json(route, state.visits.filter((v) => v.gate_outcome === "pay_later" && v.status !== "cancelled"
          && !state.invoices.some((i) => i.visit_id === v.id && i.status !== "void" && i.items.some((it) =>
            !["laboratory", "medication"].includes(state.services.find((x) => x.id === it.service_id)?.category ?? ""))))
          .map((v) => {
            const p = state.patients.find((x) => x.id === v.patient_id)!;
            return { visit_id: v.id, ticket_date: v.ticket_date ?? localDate(v.checked_in_at), service_label: v.service_label ?? "",
              facility_id: state.facility.id, facility_name: state.facility.name, patient_id: p.id, patient_number: p.patient_number,
              family_name: p.family_name, given_names: p.given_names, visit_type: v.visit_type, gate_reason: v.gate_reason ?? null,
              unpaid_reason: state.visitCheckIns?.find((x) => x.visit_id === v.id && x.reason_code)?.reason_code ?? null };
          }));
      }
      if (name === "list_unpaid_invoices") {
        // UAT-12: open (draft) visit bills are owed too, flagged bill_open (private.owed_bills).
        const rows = mockOwedBills(state)
          .sort((a, b) => String(a.issued_at ?? a.created_at).localeCompare(String(b.issued_at ?? b.created_at)));
        return json(route, rows.map((i) => ({ ...unpaidRow(i), bill_open: i.status === "draft", bill_for: mockBillFor(state, i),
          issued_at: i.issued_at ?? i.created_at, paid_minor: i.status === "draft" ? 0 : i.paid_minor,
          due_minor: i.status === "draft" ? i.total_minor : i.total_minor - i.paid_minor })));
        function unpaidRow(i: MockState["invoices"][number]) {
          if (i.kind === "counter") {
            return { invoice_id: i.id, invoice_number: i.invoice_number, status: i.status, issued_at: i.issued_at, visit_id: null,
              ticket_date: null, ticket_number: null, facility_id: state.facility.id, facility_name: state.facility.name, patient_id: null,
              patient_number: null, family_name: null, given_names: null, total_minor: i.total_minor, paid_minor: i.paid_minor,
              due_minor: i.total_minor - i.paid_minor, currency: state.org.default_currency, invoice_kind: "counter", buyer_name: i.buyer_name ?? null };
          }
          if (i.kind === "patient") {
            const pp = state.patients.find((x) => x.id === i.patient_id)!;
            return { invoice_id: i.id, invoice_number: i.invoice_number, status: i.status, issued_at: i.issued_at, visit_id: null,
              ticket_date: null, ticket_number: null, facility_id: state.facility.id, facility_name: state.facility.name, patient_id: pp.id,
              patient_number: pp.patient_number, family_name: pp.family_name, given_names: pp.given_names, total_minor: i.total_minor,
              paid_minor: i.paid_minor, due_minor: i.total_minor - i.paid_minor, currency: state.org.default_currency, invoice_kind: "patient",
              buyer_name: null };
          }
          const v = state.visits.find((x) => x.id === i.visit_id)!;
          const p = state.patients.find((x) => x.id === v.patient_id)!;
          return { gate_outcome: v.gate_outcome ?? null, gate_reason: v.gate_reason ?? null,
            // ADR 0018: why it went on unpaid, and who allowed it.
            unpaid_reason: i.unpaid_reason ?? null, unpaid_note: i.unpaid_note ?? null, approved_by: i.approved_by ?? null,
            invoice_id: i.id, invoice_number: i.invoice_number, status: i.status, issued_at: i.issued_at, visit_id: v.id,
            ticket_date: v.ticket_date ?? "2026-12-06", ticket_number: v.ticket_number, facility_id: state.facility.id,
            facility_name: state.facility.name, patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name,
            given_names: p.given_names, total_minor: i.total_minor, paid_minor: i.paid_minor, due_minor: i.total_minor - i.paid_minor,
            currency: state.org.default_currency, payer_kind: i.billed_later_at ? i.payer_kind ?? "patient" : null,
            payer_name: i.payer_name ?? null, due_on: i.due_on ?? null };
        }
      }
      if (name === "get_patient_billing") {
        const p = state.patients.find((x) => x.id === body.p_patient_id);
        if (!p) return fail("NOT_FOUND");
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.billing_open" });
        const visits = state.visits.filter((v) => v.patient_id === p.id);
        const invoices = state.invoices.filter((i) => visits.some((v) => v.id === i.visit_id) || i.patient_id === p.id && i.kind === "patient")
          .sort((a, b) => String(b.issued_at ?? b.created_at).localeCompare(String(a.issued_at ?? a.created_at)));
        const receipts = state.receipts.filter((r) => invoices.some((i) => i.id === r.invoice_id)).reverse();
        return json(route, {
          patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, status: p.status },
          currency: state.org.default_currency,
          due_minor: invoices.filter((i) => i.status !== "draft").reduce((sum, i) => sum + i.total_minor - i.paid_minor, 0),
          invoices: invoices.map((i) => ({ id: i.id, kind: i.kind ?? "visit", visit_id: i.visit_id, invoice_number: i.invoice_number, status: i.status,
            ticket_date: state.visits.find((v) => v.id === i.visit_id)?.ticket_date ?? "2026-12-06", facility_name: state.facility.name,
            timezone: state.facility.timezone, created_at: i.created_at, issued_at: i.issued_at, total_minor: i.total_minor,
            paid_minor: i.paid_minor, due_minor: i.status === "draft" ? 0 : i.total_minor - i.paid_minor, item_count: i.items.length })),
          receipts: receipts.map((r) => ({ id: r.id, receipt_number: r.receipt_number, received_at: r.received_at, total_minor: r.total_minor,
            facility_name: state.facility.name, timezone: state.facility.timezone, methods: [...new Set(r.parts.map((x) => x.method))] })),
        });
      }
      if (name === "start_patient_bill") {
        const patient = state.patients.find((x) => x.id === body.p_patient_id);
        if (!patient) return fail("NOT_FOUND");
        if (patient.status === "merged") return fail("PATIENT_MERGED");
        const draft = state.invoices.find((i) => i.kind === "patient" && i.patient_id === patient.id && i.status === "draft");
        if (draft) return json(route, invoiceJson(state, draft));
        const inv = { id: `inv-${state.invoices.length + 1}`, visit_id: null, kind: "patient" as const, patient_id: patient.id,
          invoice_number: null, status: "draft", total_minor: 0, paid_minor: 0, created_at: new Date(nowMs()).toISOString(), issued_at: null,
          row_version: 1, items: [] };
        state.invoices.push(inv);
        return json(route, invoiceJson(state, inv));
      }
      if (name === "get_patient_bill") {
        const inv = state.invoices.find((i) => i.id === body.p_invoice_id && i.kind === "patient");
        if (!inv) return fail("NOT_FOUND");
        const p = state.patients.find((x) => x.id === inv.patient_id)!;
        return json(route, { invoice: invoiceJson(state, inv), facility_name: state.facility.name, timezone: state.facility.timezone,
          currency: state.org.default_currency,
          patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names },
          discount_threshold: { percent: state.org.discount_threshold_percent, fixed_minor: state.org.discount_threshold_minor },
          receipts: state.receipts.filter((r) => r.invoice_id === inv.id).map((r) => ({ id: r.id, receipt_number: r.receipt_number,
            total_minor: r.total_minor, received_at: r.received_at, reversed: !!r.reversed_at })) });
      }
      if (name === "start_invoice") {
        const draft = state.invoices.find((i) => i.visit_id === body.p_visit_id && i.status === "draft");
        if (draft) return json(route, invoiceJson(state, draft));
        const inv = { id: `inv-${state.invoices.length + 1}`, visit_id: String(body.p_visit_id), invoice_number: null, status: "draft",
          total_minor: 0, paid_minor: 0, created_at: new Date(nowMs()).toISOString(), issued_at: null, row_version: 1, items: [] };
        state.invoices.push(inv);
        return json(route, invoiceJson(state, inv));
      }
      if (["add_invoice_item", "remove_invoice_item", "issue_invoice", "record_payment"].includes(name)) {
        const inv = state.invoices.find((i) => i.id === body.p_invoice_id)!;
        if (inv.row_version !== body.p_row_version) return fail("CONFLICT");
        if (name === "add_invoice_item") {
          const x = state.services.find((v) => v.id === body.p_service_id)!;
          const price = x.prices[0]!.amount_minor;
          const quantity = Number(body.p_quantity);
          inv.items.push({ id: `it-${inv.id}-${inv.items.length + 1}`, service_id: x.id, description: x.name, unit_price_minor: price,
            quantity, line_total_minor: price * quantity });
        } else if (name === "remove_invoice_item") {
          inv.items = inv.items.filter((it) => it.id !== body.p_item_id);
        } else if (name === "issue_invoice") {
          inv.invoice_number = `${state.facility.code}-INV-2026-${String(state.invoices.filter((i) => i.invoice_number).length + 1).padStart(6, "0")}`;
          inv.issued_at = new Date(nowMs()).toISOString();
          inv.status = inv.total_minor === 0 ? "paid" : "issued";
        } else {
          const parts = body.p_parts as { method: string; amount_minor: number; provider?: string; reference?: string }[];
          const total = parts.reduce((sum, x) => sum + x.amount_minor, 0);
          if (total > inv.total_minor - inv.paid_minor) return fail("AMOUNT_TOO_HIGH");
          if (parts.some((x) => x.method === "mobile_money" && !x.reference)) return fail("REFERENCE_REQUIRED");
          inv.paid_minor += total;
          inv.status = inv.paid_minor === inv.total_minor ? "paid" : "partially_paid";
          inv.row_version += 1;
          const receipt = { id: `r-${state.receipts.length + 1}`,
            receipt_number: `${state.facility.code}-REC-2026-${String(state.receipts.length + 1).padStart(6, "0")}`,
            invoice_id: inv.id, total_minor: total, received_at: new Date(nowMs()).toISOString(),
            parts: parts.map((x) => ({ method: x.method, provider: x.provider ?? null, reference: x.reference ?? null, amount_minor: x.amount_minor })),
            invoice_after: invoiceJson(state, inv) };
          state.receipts.push(receipt);
          return json(route, { receipt_id: receipt.id, receipt_number: receipt.receipt_number, invoice: invoiceJson(state, inv) });
        }
        inv.total_minor = inv.items.reduce((sum, it) => sum + it.line_total_minor, 0);
        inv.row_version += 1;
        return json(route, invoiceJson(state, inv));
      }
      if (name === "get_receipt") {
        const r = state.receipts.find((x) => x.id === body.p_receipt_id)!;
        const inv = state.invoices.find((i) => i.id === r.invoice_id)!;
        const v = state.visits.find((x) => x.id === inv.visit_id);
        const pid = v?.patient_id ?? inv.patient_id;
        const p = pid ? state.patients.find((x) => x.id === pid)! : null;
        return json(route, { counter_sale: inv.kind === "counter", buyer_name: inv.buyer_name ?? null, id: r.id, receipt_number: r.receipt_number, currency: state.org.default_currency, total_minor: r.total_minor,
          received_at: r.received_at, received_by: "Aline Mbarga", reversed_at: r.reversed_at ?? null, clinic: { name: state.org.name, logo_path: null },
          site: { name: state.facility.name, address: state.facility.address, phone: state.facility.phone, timezone: state.facility.timezone },
          patient: p ? { patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names } : null,
          parts: r.parts, invoices: [{ ...r.invoice_after, paid_now_minor: r.total_minor }],
          // 04.12: where to send the receipt on WhatsApp.
          contact: p ? { whatsapp_phone: state.details[p.id]?.messages?.consent === "yes" ? state.details[p.id]?.messages?.whatsapp_phone ?? null : null,
            phone: p.phone_primary, language: (state.details[p.id]?.messages?.language as string | undefined) ?? null }
            : { whatsapp_phone: null, phone: (inv as { buyer_phone?: string | null }).buyer_phone ?? null, language: null } });
      }
      if (name === "record_receipt_shared") {
        const r = state.receipts.find((x) => x.id === body.p_receipt_id);
        if (!r) return json(route, { code: "P0001", message: "NOT_FOUND", details: null, hint: null }, 400);
        if (r.reversed_at) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        return json(route, { id: r.id, shared: true });
      }
      if (name === "apply_discount") {
        const inv = state.invoices.find((i) => i.id === body.p_invoice_id)!;
        if (inv.row_version !== body.p_row_version) return fail("CONFLICT");
        const subtotal = inv.total_minor + (inv.discount_minor ?? 0);
        const amount = Number(body.p_amount_minor);
        if (amount * 100 > subtotal * state.org.discount_threshold_percent) return fail("DISCOUNT_NEEDS_APPROVAL");
        Object.assign(inv, { discount_minor: amount, total_minor: subtotal - amount, discount_reason: amount ? String(body.p_reason) : null });
        inv.row_version += 1;
        return json(route, invoiceJson(state, inv));
      }
      if (name === "request_adjustment") {
        const inv = state.invoices.find((i) => i.id === body.p_invoice_id)!;
        if (inv.row_version !== body.p_row_version) return fail("CONFLICT");
        if (state.adjustments.some((a) => a.invoice_id === inv.id && a.status === "pending")) return fail("ADJUSTMENT_PENDING");
        const a = { id: `adj-${state.adjustments.length + 1}`, invoice_id: inv.id, kind: String(body.p_kind), status: "pending",
          amount_minor: (body.p_amount_minor as number | null) ?? null, reason: String(body.p_reason), method: (body.p_method as string | null) ?? null,
          provider: (body.p_provider as string | null) ?? null, reference: (body.p_reference as string | null) ?? null,
          receipt_id: (body.p_receipt_id as string | null) ?? null, requested_by: USER.id, requested_by_name: USER.fullName,
          requested_at: new Date(nowMs()).toISOString(), decided_by_name: null, decided_at: null, decision_note: null };
        state.adjustments.push(a);
        return json(route, adjustmentJson(state, a));
      }
      if (name === "request_credit_refund") {
        const inv = state.invoices.find((i) => i.credits?.some((c) => c.id === body.p_credit_id));
        const credit = inv?.credits?.find((c) => c.id === body.p_credit_id);
        if (!inv || !credit) return fail("NOT_FOUND");
        if (state.adjustments.some((a) => a.invoice_id === inv.id && a.status === "pending")) return fail("ADJUSTMENT_PENDING");
        if (body.p_method === "mobile_money" && !body.p_provider) return fail("PROVIDER_REQUIRED");
        const a = { id: `adj-${state.adjustments.length + 1}`, invoice_id: inv.id, kind: "refund", status: "pending",
          amount_minor: credit.refund_due_minor, reason: `Cancelled test: ${credit.description}`, method: String(body.p_method),
          provider: (body.p_provider as string | null) ?? null, reference: (body.p_reference as string | null) ?? null,
          receipt_id: null, requested_by: USER.id, requested_by_name: USER.fullName, credit_id: credit.id,
          requested_at: new Date(nowMs()).toISOString(), decided_by_name: null, decided_at: null, decision_note: null };
        state.adjustments.push(a);
        return json(route, adjustmentJson(state, a));
      }
      if (name === "cancel_adjustment") {
        const a = state.adjustments.find((x) => x.id === body.p_adjustment_id)!;
        Object.assign(a, { status: "cancelled", decided_at: new Date(nowMs()).toISOString() });
        return json(route, adjustmentJson(state, a));
      }
      if (name === "decide_adjustment") {
        const a = state.adjustments.find((x) => x.id === body.p_adjustment_id)!;
        if (a.requested_by === USER.id) return fail("SELF_APPROVAL");
        const inv = state.invoices.find((i) => i.id === a.invoice_id)!;
        if (body.p_approve) {
          if (a.kind === "discount") {
            const subtotal = inv.total_minor + (inv.discount_minor ?? 0);
            Object.assign(inv, { discount_minor: a.amount_minor, total_minor: subtotal - a.amount_minor!, discount_reason: a.reason });
          } else if (a.kind === "void") {
            Object.assign(inv, { status: "void", voided_at: new Date(nowMs()).toISOString(), void_reason: a.reason });
          } else if (a.kind === "refund") {
            inv.refunded_minor = (inv.refunded_minor ?? 0) + a.amount_minor!;
          } else {
            const r = state.receipts.find((x) => x.id === a.receipt_id)!;
            r.reversed_at = new Date(nowMs()).toISOString();
            inv.paid_minor -= r.total_minor;
            inv.status = inv.paid_minor === 0 ? "issued" : "partially_paid";
          }
          inv.row_version += 1;
        }
        Object.assign(a, { status: body.p_approve ? "approved" : "rejected", decided_by_name: "Owner Synthia",
          decided_at: new Date(nowMs()).toISOString(), decision_note: (body.p_note as string | null) ?? null });
        return json(route, { ...adjustmentJson(state, a), invoice: invoiceJson(state, inv) });
      }
      if (name === "list_pending_waivers") {
        const approvers = state.waiverApprovers ?? [];
        return json(route, state.visits.filter((v) => v.waiver === "pending").map((v) => {
          const p = state.patients.find((x) => x.id === v.patient_id)!;
          return { id: `w-${v.id}`, visit_id: v.id, reason: v.waiver_reason ?? "", requested_at: v.checked_in_at,
            requested_by_name: USER.fullName, can_decide: v.waiver_approver === USER.id,
            approver_name: v.waiver_approver === USER.id ? USER.fullName : approvers.find((a) => a.user_id === v.waiver_approver)?.name ?? "",
            ticket: v.service_label ?? null, facility_name: state.facility.name, due_minor: visitPayment(state, v).due_minor,
            currency: state.org.default_currency, patient: { id: p.id, family_name: p.family_name, given_names: p.given_names } };
        }));
      }
      if (name === "decide_visit_waiver") {
        state.rpcCalls.push({ name, body });
        const v = state.visits.find((x) => `w-${x.id}` === body.p_waiver_id);
        if (!v || v.waiver !== "pending") return fail(v ? "ALREADY_DECIDED" : "NOT_FOUND");
        if (v.waiver_approver !== USER.id) return fail("NOT_THE_APPROVER");
        if (body.p_approve === true) {
          mockWaive(state, v); v.waiver = "approved";
          // 03.08d: an approved Free passes the gate.
          if (v.gate_outcome === null) Object.assign(v, { gate_outcome: "free", gate_at: new Date(nowMs()).toISOString() });
        }
        else { mockIssue(state, v); Object.assign(v, { waiver: "rejected", pay_choice: "unpaid" }); }
        v.row_version += 1;
        return json(route, { waiver_id: body.p_waiver_id, status: v.waiver });
      }
      if (name === "list_adjustments") {
        return json(route, state.adjustments.filter((a) => a.status === "pending").map((a) => {
          const inv = state.invoices.find((i) => i.id === a.invoice_id)!;
          const v = state.visits.find((x) => x.id === inv.visit_id)!;
          const p = state.patients.find((x) => x.id === v.patient_id)!;
          return { adjustment: adjustmentJson(state, a), invoice_number: inv.invoice_number, invoice_status: inv.status, visit_id: v.id,
            facility_name: state.facility.name, patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name,
            given_names: p.given_names, currency: state.org.default_currency,
            can_decide: a.requested_by !== USER.id && (state.permissions ?? []).includes(
              a.kind === "discount" ? "discount.approve" : a.kind === "void" ? "invoice.void" : "refund.issue") };
        }));
      }
      if (name === "update_discount_settings") {
        if (body.p_row_version !== state.org.row_version) return fail("CONFLICT");
        Object.assign(state.org, { discount_threshold_percent: body.p_percent, discount_threshold_minor: body.p_fixed_minor });
        state.org.row_version += 1;
        return json(route, { row_version: state.org.row_version });
      }
      if (name === "list_schedules") {
        return json(route, state.clinicians.map((c) => {
          const sc = state.schedules.find((x) => x.membership_id === c.membership_id);
          return { membership_id: c.membership_id, full_name: c.full_name, roles: c.roles,
            schedule: sc ? { slot_minutes: sc.slot_minutes, blocks: sc.blocks, row_version: sc.row_version } : null,
            time_off: sc?.time_off ?? [] };
        }));
      }
      if (name === "set_opening_hours") {
        if (body.p_row_version !== state.facility.row_version) return fail("CONFLICT");
        const hours = body.p_hours as { day: number; start: string; end: string }[];
        if (!hours.length || hours.some((h) => h.start >= h.end)) return fail("INVALID_OPENING_HOURS");
        if (state.schedules.some((sc) => !withinOpening(sc.blocks, hours))) return fail("STAFF_OUTSIDE_OPENING");
        state.facility.opening_hours = [...hours].sort((a, b) => a.day - b.day);
        state.facility.row_version += 1;
        return json(route, { facility_id: state.facility.id, opening_hours: state.facility.opening_hours, row_version: state.facility.row_version });
      }
      if (name === "set_clinician_schedule") {
        const blocks = body.p_blocks as { day: number; start: string; end: string }[];
        if (blocks.some((b) => b.start >= b.end)) return fail("INVALID_SCHEDULE");
        if (!withinOpening(blocks, state.facility.opening_hours ?? null)) return fail("HOURS_OUTSIDE_OPENING");
        let sc = state.schedules.find((x) => x.membership_id === body.p_membership_id);
        if ((sc?.row_version ?? null) !== body.p_row_version) return fail("CONFLICT");
        if (!sc) {
          sc = { membership_id: String(body.p_membership_id), slot_minutes: 20, blocks: [], row_version: 0, time_off: [] };
          state.schedules.push(sc);
        }
        // Reception flow A: the person's length is always the clinic's.
        Object.assign(sc, { slot_minutes: state.org.appointment_slot_minutes ?? 20, blocks, row_version: sc.row_version + 1 });
        return json(route, { slot_minutes: sc.slot_minutes, blocks, row_version: sc.row_version, outside_count: 0 });
      }
      if (name === "add_time_off") {
        if (String(body.p_ends_on) < String(body.p_starts_on)) return fail("INVALID_DATES");
        const sc = state.schedules.find((x) => x.membership_id === body.p_membership_id)!;
        const o = { id: `off-${sc.time_off.length + 1}`, starts_on: String(body.p_starts_on), ends_on: String(body.p_ends_on), reason: String(body.p_reason) };
        sc.time_off.push(o);
        const affected = state.appointments.filter((a) => a.membership_id === sc.membership_id && a.status === "booked"
          && localDate(a.starts_at) >= o.starts_on && localDate(a.starts_at) <= o.ends_on).length;
        return json(route, { ...o, affected_count: affected });
      }
      if (name === "remove_time_off") {
        for (const sc of state.schedules) sc.time_off = sc.time_off.filter((o) => o.id !== body.p_time_off_id);
        return json(route, { id: body.p_time_off_id });
      }
      if (name === "list_free_slots") return json(route, freeSlots(state, String(body.p_membership_id), String(body.p_date)));
      if (name === "list_calendar_range") {
        const from = String(body.p_from), to = String(body.p_to);
        const who = (body.p_membership_id as string | null) ?? null;
        const rows = state.appointments.filter((a) => localDate(a.starts_at) >= from && localDate(a.starts_at) <= to
          && (!who || a.membership_id === who)).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        // Appointments v2: visits that did not come from an appointment, by check-in time.
        const linked = new Set(state.appointments.map((a) => a.visit_id).filter(Boolean));
        const walkIns = state.visits.filter((v) => !linked.has(v.id) && v.status !== "cancelled"
          && localDate(v.checked_in_at) >= from && localDate(v.checked_in_at) <= to)
          .map((v) => ({ v, who: v.assigned_membership_id ?? (v.with_name ? "m-me" : null) }))
          .filter((x) => !who || x.who === who);
        return json(route, {
          timezone: state.facility.timezone,
          opening_hours: state.facility.opening_hours ?? null,
          walk_ins: walkIns.map(({ v, who: m }) => {
            const pt = state.patients.find((x) => x.id === v.patient_id)!;
            return { visit_id: v.id, ticket_number: v.ticket_number, checked_in_at: v.checked_in_at, status: v.status,
              patient_number: pt.patient_number, family_name: pt.family_name, given_names: pt.given_names, membership_id: m,
              clinician_name: state.clinicians.find((c) => c.membership_id === m)?.full_name ?? null };
          }),
          appointments: rows.map((a) => {
            const pt = state.patients.find((x) => x.id === a.patient_id)!;
            return { ...appointmentJson(state, a), patient_number: pt.patient_number, family_name: pt.family_name, given_names: pt.given_names,
              phone: pt.phone_primary, clinician_name: state.clinicians.find((c) => c.membership_id === a.membership_id)?.full_name ?? "",
              visit_status: state.visits.find((v) => v.id === a.visit_id)?.status ?? null };
          }),
        });
      }
      if (name === "get_day_calendar") {
        const date = String(body.p_date);
        const dow = isoDay(date);
        const today = state.appointments.filter((a) => a.status !== "cancelled" && localDate(a.starts_at) === date);
        return json(route, {
          date, timezone: state.facility.timezone, has_schedules: state.schedules.some((x) => x.blocks.length > 0),
          clinicians: state.clinicians.filter((c) => {
            const sc = state.schedules.find((x) => x.membership_id === c.membership_id);
            return sc?.blocks.some((b) => b.day === dow) || today.some((a) => a.membership_id === c.membership_id);
          }).map((c) => {
            const sc = state.schedules.find((x) => x.membership_id === c.membership_id);
            return { membership_id: c.membership_id, full_name: c.full_name, roles: c.roles, slot_minutes: sc?.slot_minutes ?? null,
              blocks: (sc?.blocks ?? []).filter((b) => b.day === dow).map((b) => ({ start: b.start, end: b.end })),
              off: sc?.time_off.find((o) => date >= o.starts_on && date <= o.ends_on)?.reason ?? null,
              free: freeSlots(state, c.membership_id, date) };
          }),
          appointments: today.map((a) => {
            const pt = state.patients.find((x) => x.id === a.patient_id)!;
            return { ...appointmentJson(state, a), patient_number: pt.patient_number, family_name: pt.family_name, given_names: pt.given_names,
              phone: pt.phone_primary, clinician_name: state.clinicians.find((c) => c.membership_id === a.membership_id)?.full_name ?? "" };
          }),
        });
      }
      if (name === "book_appointment" || name === "reschedule_appointment") {
        const member = String(body.p_membership_id);
        const startsAt = new Date(String(body.p_starts_at)).toISOString();
        if (!freeSlots(state, member, localDate(startsAt)).includes(startsAt)) return fail("SLOT_TAKEN");
        const slot = state.schedules.find((x) => x.membership_id === member)!.slot_minutes;
        const endsAt = new Date(new Date(startsAt).getTime() + slot * 60_000).toISOString();
        if (name === "book_appointment") {
          const a = { id: `a-${state.appointments.length + 1}`, patient_id: String(body.p_patient_id), membership_id: member, starts_at: startsAt,
            ends_at: endsAt, appointment_type: String(body.p_appointment_type), note: (body.p_note as string | null) ?? null, status: "booked",
            cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 };
          state.appointments.push(a);
          return json(route, appointmentJson(state, a));
        }
        const a = state.appointments.find((x) => x.id === body.p_appointment_id)!;
        if (a.row_version !== body.p_row_version) return fail("CONFLICT");
        Object.assign(a, { membership_id: member, starts_at: startsAt, ends_at: endsAt, reschedule_count: a.reschedule_count + 1,
          row_version: a.row_version + 1 });
        return json(route, appointmentJson(state, a));
      }
      if (name === "set_appointment_payment") {
        state.rpcCalls.push({ name, body });
        const a = state.appointments.find((x) => x.id === body.p_appointment_id)!;
        const perms = state.permissions;
        const may = (...keys: string[]) => !perms || keys.some((k) => perms.includes(k));
        const choice = String(body.p_choice);
        if (!may("visit.checkin", "payment.record", "invoice.bill_later")) return fail("PERMISSION_DENIED");
        if (choice === "paid" && !may("payment.record")) return fail("PERMISSION_DENIED");
        if (choice === "invoiced" && !may("invoice.bill_later")) return fail("PERMISSION_DENIED");
        if (a.row_version !== body.p_row_version) return fail("CONFLICT");
        if (a.status !== "booked") return fail("APPOINTMENT_CLOSED");
        if (a.pay_choice === "paid") return fail("ALREADY_PAID");
        if (choice === "invoiced" && body.p_payer_kind !== "patient" && String(body.p_payer_name ?? "").trim().length < 2) {
          return fail("PAYER_NAME_REQUIRED");
        }
        if (choice === "paid") {
          const fee = mockFee(state, a.appointment_type) ?? 0;
          if (!fee) return fail("NO_VISIT_FEE");
          if (body.p_method === "mobile_money" && !body.p_reference) return fail("REFERENCE_REQUIRED");
          Object.assign(a, { paid_minor: fee, money: "held" });
        }
        const inv = choice === "invoiced";
        Object.assign(a, { pay_choice: choice, payer_kind: inv ? body.p_payer_kind : null, payer_name: inv ? body.p_payer_name ?? null : null,
          payer_due_on: inv ? body.p_due_on ?? null : null, row_version: a.row_version + 1 });
        return json(route, appointmentJson(state, a));
      }
      if (name === "cancel_appointment" || name === "mark_no_show" || name === "check_in_appointment") {
        const a = state.appointments.find((x) => x.id === body.p_appointment_id)!;
        if (a.row_version !== body.p_row_version) return fail("CONFLICT");
        if (a.status !== "booked") return fail("APPOINTMENT_CLOSED");
        if (name === "cancel_appointment") {
          if (body.p_reason === "other" && !String(body.p_note ?? "").trim()) return fail("REASON_REQUIRED");
          state.rpcCalls.push({ name, body });
        }
        if (name === "mark_no_show" && new Date(a.starts_at).getTime() > nowMs()) return fail("TOO_EARLY");
        if (name === "cancel_appointment" && a.money === "held") {
          if (body.p_money !== "refund" && body.p_money !== "credit") return fail("MONEY_CHOICE_REQUIRED");
          a.money = body.p_money === "refund" ? "refund_requested" : "credit";
        }
        a.row_version += 1;
        if (name === "cancel_appointment") Object.assign(a, { status: "cancelled", cancel_reason: body.p_reason });
        if (name === "mark_no_show") a.status = "no_show";
        if (name === "check_in_appointment") {
          if (state.visits.some((v) => v.patient_id === a.patient_id && ["checked_in", "in_care"].includes(v.status))) return fail("ALREADY_CHECKED_IN");
          const v = { id: `v-${state.visits.length + 1}`, patient_id: a.patient_id, ticket_number: state.visits.length + 1,
            visit_type: a.appointment_type, priority: String(body.p_priority), status: "checked_in", waiting_for: String(body.p_waiting_for),
            checked_in_at: new Date(nowMs()).toISOString(), called_at: null, row_version: 1, with_name: null,
            department_id: (body.p_department_id as string | null) ?? null, assigned_membership_id: a.membership_id };
          state.visits.push(v);
          Object.assign(a, { status: "checked_in", visit_id: v.id });
          return json(route, { ...appointmentJson(state, a), visit: visitJson(state, v) });
        }
        return json(route, appointmentJson(state, a));
      }
      if (name === "list_patient_appointments") {
        return json(route, state.appointments.filter((a) => a.patient_id === body.p_patient_id)
          .sort((x, y) => x.starts_at.localeCompare(y.starts_at))
          .map((a) => ({ ...appointmentJson(state, a), facility_name: state.facility.name, timezone: state.facility.timezone,
            clinician_name: state.clinicians.find((c) => c.membership_id === a.membership_id)?.full_name ?? "",
            upcoming: a.status === "booked" && localDate(a.starts_at) >= localDate(new Date(nowMs()).toISOString()) })));
      }
      // Part D (new-patient-search.md): confirm an appointment; find the appointments to come by phone, name or number.
      if (name === "confirm_appointment") {
        const perms = state.permissions;
        if (perms && !perms.includes("appointment.manage")) return fail("PERMISSION_DENIED");
        const a = state.appointments.find((x) => x.id === body.p_appointment_id)!;
        if (a.row_version !== body.p_row_version) return fail("CONFLICT");
        if (a.status !== "booked" || localDate(a.starts_at) < localDate(new Date(nowMs()).toISOString())) return fail("APPOINTMENT_CLOSED");
        if (a.confirmed_starts_at !== a.starts_at) {
          Object.assign(a, { confirmed_at: new Date(nowMs()).toISOString(), confirmed_starts_at: a.starts_at, row_version: a.row_version + 1 });
        }
        return json(route, appointmentJson(state, a));
      }
      if (name === "search_upcoming_appointments") {
        const perms = state.permissions;
        if (perms && !perms.includes("appointment.manage") && !perms.includes("visit.assign")) return fail("PERMISSION_DENIED");
        const fold = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        const q = fold(String(body.p_query ?? "").trim());
        if (q.length < 2) return fail("INVALID_REQUEST");
        const digits = q.replace(/\D/g, "");
        const today = localDate(new Date(nowMs()).toISOString());
        const found = [...state.patients].reverse().filter((p) => p.patient_number.toLowerCase() === q
          || (digits.length >= 6 && digits.length === q.replace(/[\s+().-]/g, "").length && !!p.phone_primary?.includes(digits))
          || q.split(/\s+/).every((w) => fold(`${p.family_name} ${p.given_names}`).includes(w))).slice(0, 10)
          .map((p) => ({ patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names,
            phone: p.phone_primary, appointments: state.appointments
              .filter((a) => a.patient_id === p.id && a.status === "booked" && localDate(a.starts_at) >= today)
              .sort((x, y) => x.starts_at.localeCompare(y.starts_at)).slice(0, 5)
              .map((a) => ({ ...appointmentJson(state, a), facility_name: state.facility.name, timezone: state.facility.timezone,
                clinician_name: state.clinicians.find((c) => c.membership_id === a.membership_id)?.full_name ?? "" })) }));
        return json(route, [...found.filter((p) => p.appointments.length > 0), ...found.filter((p) => p.appointments.length === 0)]);
      }
      if (name === "next_appointments") {
        state.rpcCalls.push({ name, body });
        const perms = state.permissions;
        if (perms && !perms.includes("appointment.manage") && !perms.includes("visit.assign")) return json(route, []);
        const ids = body.p_patient_ids as string[];
        const today = localDate(new Date(nowMs()).toISOString());
        const rows = ids.map((id) => state.appointments
          .filter((a) => a.patient_id === id && a.status === "booked" && localDate(a.starts_at) >= today)
          .sort((x, y) => x.starts_at.localeCompare(y.starts_at))[0]).filter((a) => !!a)
          .map((a) => ({ patient_id: a.patient_id, appointment_id: a.id, starts_at: a.starts_at, timezone: state.facility.timezone,
            clinician_name: state.clinicians.find((c) => c.membership_id === a.membership_id)?.full_name ?? "",
            appointment_type: a.appointment_type, pay_choice: a.pay_choice ?? null }));
        return json(route, rows);
      }
      if (name === "list_site_clinicians") return json(route, state.clinicians);
      if (name === "check_in_patient") {
        if (state.visits.some((v) => v.patient_id === body.p_patient_id && ["checked_in", "in_care"].includes(v.status))) {
          return json(route, { code: "P0001", message: "ALREADY_CHECKED_IN", details: null, hint: null }, 400);
        }
        const v = mockOpenVisit(state, String(body.p_patient_id), String(body.p_visit_type), String(body.p_priority),
          String(body.p_waiting_for), (body.p_department_id as string | null) ?? null, (body.p_assigned_membership_id as string | null) ?? null);
        return json(route, visitJson(state, v));
      }
      if (name === "move_visit" || name === "update_visit_assignment") {
        const v = state.visits.find((x) => x.id === body.p_visit_id)!;
        if (body.p_row_version !== v.row_version) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        if (name === "update_visit_assignment") {
          Object.assign(v, { priority: body.p_priority, department_id: body.p_department_id, assigned_membership_id: body.p_assigned_membership_id });
        } else {
          const action = body.p_action;
          if (action === "call" && v.waiting_for === "doctor" && paymentRequired(state, v)) {
            return json(route, { code: "P0001", message: "PAYMENT_REQUIRED", details: null, hint: null }, 400);
          }
          if (action === "call") Object.assign(v, { status: "in_care", called_at: new Date(nowMs()).toISOString(), with_name: "Aline Mbarga" });
          if (action === "send_to_doctor") Object.assign(v, { status: "checked_in", waiting_for: "doctor", with_name: null });
          if (action === "return") Object.assign(v, { status: "checked_in", with_name: null });
          if (action === "close") return fail("OUTCOME_REQUIRED");
          if (action === "cancel") Object.assign(v, { status: "cancelled" });
        }
        v.row_version += 1;
        return json(route, visitJson(state, v));
      }
      if (["get_patient_clinical", "record_vital_signs", "strike_vital_signs", "add_background_item", "update_background_item",
        "remove_background_item", "confirm_no_known_allergies"].includes(name)) {
        const allItems = Object.values(state.clinical).flatMap((c) => c.items);
        const allVitals = Object.values(state.clinical).flatMap((c) => c.vitals);
        const visit = state.visits.find((v) => v.id === body.p_visit_id);
        const patientId = String(body.p_patient_id ?? visit?.patient_id
          ?? Object.keys(state.clinical).find((k) => state.clinical[k]!.items.some((i) => i.id === body.p_item_id)
            || state.clinical[k]!.vitals.some((v) => v.id === body.p_vital_signs_id)));
        const c = (state.clinical[patientId] ??= { vitals: [], items: [], no_known_allergies: null });
        const now = new Date(nowMs()).toISOString();
        if (name === "get_patient_clinical") {
          state.access.unshift({ occurred_at: now, actor_name: "Aline Mbarga", action: "patient.clinical_open", section: "clinical", fields: [] });
        }
        if (name === "record_vital_signs") {
          const m = body.p_measures as Record<string, number>;
          if (Object.keys(m).length === 0) return fail("NO_MEASURE");
          if ((m.temperature ?? 37) > 45 || (m.systolic === undefined) !== (m.diastolic === undefined)) return fail("VITAL_OUT_OF_RANGE");
          c.vitals.unshift({ id: `vs-${allVitals.length + 1}`, visit_id: visit!.id, ticket_number: visit!.ticket_number,
            ticket_date: localDate(now), facility_name: state.facility.name, recorded_at: now, recorded_by_name: "Aline Mbarga",
            temperature: null, pulse: null, respiratory_rate: null, systolic: null, diastolic: null, spo2: null, weight: null, height: null,
            glucose: null, pain: null, ...m, note: body.p_note ?? null, struck_at: null, struck_reason: null, can_strike: true });
        }
        if (name === "strike_vital_signs") {
          const v = c.vitals.find((x) => x.id === body.p_vital_signs_id)!;
          Object.assign(v, { struck_at: now, struck_reason: body.p_reason, can_strike: false });
        }
        const fields = () => ({ label: body.p_label, detail: body.p_detail ?? null, year: body.p_year ?? null,
          allergy_type: body.p_allergy_type ?? null, severity: body.p_allergy_type ? (body.p_severity ?? "unknown") : null });
        if (name === "add_background_item") {
          const kind = String(body.p_kind);
          const status = kind === "allergy" ? "active" : kind === "medication" ? (body.p_status ?? "current")
            : kind === "condition" ? (body.p_status ?? "ongoing") : null;
          c.items.push({ id: `bi-${allItems.length + 1}`, kind, ...fields(), status, updated_at: now, updated_by_name: "Aline Mbarga", row_version: 1 });
          if (kind === "allergy") c.no_known_allergies = null;
        }
        if (name === "update_background_item" || name === "remove_background_item") {
          const item = c.items.find((i) => i.id === body.p_item_id)!;
          if (item.row_version !== body.p_row_version) return fail("CONFLICT");
          if (name === "remove_background_item") c.items = c.items.filter((i) => i !== item);
          else Object.assign(item, fields(), { status: item.kind === "allergy" ? "active" : body.p_status ?? null,
            row_version: (item.row_version as number) + 1 });
        }
        if (name === "confirm_no_known_allergies") {
          if (c.items.some((i) => i.kind === "allergy")) return fail("HAS_ALLERGIES");
          c.no_known_allergies = { confirmed_at: now, confirmed_by_name: "Aline Mbarga" };
        }
        return json(route, clinicalJson(state, patientId));
      }
      if (["enrol_chronic", "update_chronic", "end_chronic"].includes(name)) {
        const perms = state.permissions ?? [];
        if (!perms.includes("visit.close_clinical")) return fail("PERMISSION_DENIED");
        const patientId = String(body.p_patient_id ?? Object.keys(state.clinical).find((k) =>
          (state.clinical[k]!.chronic ?? []).some((e) => e.id === body.p_enrolment_id)));
        const c = (state.clinical[patientId] ??= { vitals: [], items: [], no_known_allergies: null });
        const list = (c.chronic ??= []);
        const targets = (body.p_targets ?? {}) as Record<string, number>;
        const every = Number(body.p_review_every_days);
        if (name !== "end_chronic") {
          if ((targets.systolic_max === undefined) !== (targets.diastolic_max === undefined)) return fail("INVALID_TARGET");
          if (every < 7 || every > 365) return fail("INVALID_INTERVAL");
        }
        const now = new Date(nowMs()).toISOString();
        const fields = { systolic_max: targets.systolic_max ?? null, diastolic_max: targets.diastolic_max ?? null,
          glucose_max: targets.glucose_max ?? null, review_every_days: every };
        state.access.unshift({ occurred_at: now, actor_name: "Aline Mbarga", action: `patient.chronic_${name.split("_")[0]}`,
          section: "chronic", fields: [] });
        if (name === "enrol_chronic") {
          if (list.some((e) => !e.ended_at && e.programme === body.p_programme && e.other_name === (body.p_other_name ?? null))) {
            return fail("ALREADY_FOLLOWED");
          }
          list.push({ id: `ce-${nowMs()}`, programme: String(body.p_programme), other_name: (body.p_other_name as string) ?? null,
            ...fields, enrolled_at: now, ended_at: null, end_reason: null, row_version: 1 });
        } else {
          const e = list.find((x) => x.id === body.p_enrolment_id)!;
          if (e.row_version !== body.p_row_version) return fail("CONFLICT");
          if (name === "update_chronic") Object.assign(e, fields);
          else {
            if (!String(body.p_reason ?? "").trim()) return fail("REASON_REQUIRED");
            Object.assign(e, { ended_at: now, end_reason: body.p_reason });
          }
          e.row_version += 1;
        }
        return json(route, clinicalJson(state, patientId));
      }
      if (name === "list_chronic_due") {
        const within = Number(body.p_within_days);
        const limit = localDate(new Date(nowMs() + within * 86_400_000).toISOString());
        const rows = state.patients.filter((p) => p.status === "active").flatMap((p) => (state.clinical[p.id]?.chronic ?? [])
          .filter((e) => !e.ended_at).map((e) => ({ ...chronicJson(state, p.id, e), patient_id: p.id, patient_number: p.patient_number,
            family_name: p.family_name, given_names: p.given_names, sex: p.sex, date_of_birth: p.date_of_birth,
            dob_is_estimated: p.dob_is_estimated, phone_primary: p.phone_primary })))
          .filter((r) => r.next_due_on! <= limit)
          .sort((a, b) => a.next_due_on!.localeCompare(b.next_due_on!));
        return json(route, rows);
      }
      if (name === "get_note_document") {
        const n = state.notes.find((x) => x.id === body.p_note_id && x.kind === "consultation" && x.current_version > 0);
        if (!n) return fail("NOT_FOUND");
        const v = n.versions[0]!;
        const c = v.content as Record<string, unknown> & { requests?: { category: string }[]; certificates?: unknown[] };
        const visit = state.visits.find((x) => x.id === n.visit_id)!;
        const p = state.patients.find((x) => x.id === visit.patient_id)!;
        const allergies = (state.clinical[p.id]?.items ?? []).filter((i) => i.kind === "allergy")
          .map((i) => ({ label: i.label, severity: i.severity, detail: i.detail ?? null }));
        const vitals = (state.clinical[p.id]?.vitals ?? []).filter((x) => x.visit_id === visit.id && !x.struck_at);
        const d = String(body.p_document);
        const exams = (cat: string) => (c.requests ?? []).filter((r) => r.category === cat);
        const bodies: Record<string, Record<string, unknown>> = {
          summary: { content: c, allergies, vitals },
          lab: { requests: exams("lab"), complaint: c.complaint, diagnoses: c.diagnoses, allergies },
          imaging: { requests: exams("imaging"), complaint: c.complaint, diagnoses: c.diagnoses, allergies },
          referral: { referral: c.referral, complaint: c.complaint, examination: c.examination, assessment: c.assessment,
            diagnoses: c.diagnoses, prescriptions: c.prescriptions, allergies, vitals },
          certificate: { certificate: (c.certificates ?? [])[Number(body.p_index ?? -1)] ?? null },
        };
        const b = bodies[d]!;
        if (((d === "lab" || d === "imaging") && (b.requests as unknown[]).length === 0) || (d === "referral" && !b.referral)
          || (d === "certificate" && !b.certificate)) return fail("NO_DOCUMENT");
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.document_print",
          section: "consultation", fields: [] });
        return json(route, { document: d, note_id: n.id, visit_id: n.visit_id, version: v.version, signed_at: v.signed_at,
          clinic: { name: state.org.name }, site: { name: state.facility.name, address: "Rue de la Joie, Akwa", phone: "+237 6 99 00 00 00",
            timezone: state.facility.timezone },
          doctor: { name: v.signed_by_name, job_title: "Médecin généraliste", reg_no: "ONMC-0042" },
          patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
            date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated },
          visit: { ticket_number: visit.ticket_number, visit_type: visit.visit_type, checked_in_at: visit.checked_in_at }, ...b });
      }
      if (name === "get_prescription") {
        const n = state.notes.find((x) => x.id === body.p_note_id && x.kind === "consultation" && x.current_version > 0);
        if (!n) return fail("NOT_FOUND");
        const v = n.versions[0]!;
        const rx = (v.content.prescriptions ?? []) as unknown[];
        if (rx.length === 0) return fail("NO_PRESCRIPTION");
        const visit = state.visits.find((x) => x.id === n.visit_id)!;
        const p = state.patients.find((x) => x.id === visit.patient_id)!;
        state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.prescription_print",
          section: "consultation", fields: [] });
        return json(route, { note_id: n.id, visit_id: n.visit_id, version: v.version, latest_version: n.current_version, signed_at: v.signed_at,
          clinic: { name: state.org.name }, site: { name: state.facility.name, address: "Rue de la Joie, Akwa", phone: "+237 6 99 00 00 00",
            timezone: state.facility.timezone },
          doctor: { name: v.signed_by_name, job_title: "Médecin généraliste", reg_no: "ONMC-0042" },
          patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
            date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated },
          prescriptions: rx, advice: v.content.advice ?? null, review_in_days: v.content.review_in_days ?? null });
      }
      if (["open_visit_notes", "start_note", "save_note_draft", "sign_note", "start_amendment", "cancel_amendment"].includes(name)) {
        const now = new Date(nowMs()).toISOString();
        const perms = state.permissions ?? [];
        const noteJson = (n: MockState["notes"][number]) => ({ ...n, is_mine: n.mine, draft: n.mine ? n.draft : null,
          amend_reason: n.mine ? n.amend_reason : null });
        const audit = (action: string, section: string) =>
          state.access.unshift({ occurred_at: now, actor_name: "Aline Mbarga", action, section, fields: [] });
        if (name === "open_visit_notes" || name === "start_note") {
          const v = state.visits.find((x) => x.id === body.p_visit_id);
          if (!v) return fail("NOT_FOUND");
          if (name === "open_visit_notes") {
            const p = state.patients.find((x) => x.id === v.patient_id)!;
            audit("patient.notes_open", "notes");
            return json(route, { visit: { ...visitJson(state, v), closed_at: v.closed_at ?? null, outcome: v.outcome ?? null,
              facility_name: state.facility.name, timezone: state.facility.timezone },
              patient: { id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
                date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated },
              notes: state.notes.filter((n) => n.visit_id === v.id && (n.mine || n.current_version > 0)).map(noteJson),
              unsigned_notes: state.notes.filter((n) => n.visit_id === v.id && !n.mine && n.kind === "consultation" && n.current_version === 0)
                .map((n) => ({ author_name: n.author_name, started_at: n.started_at })),
              can_write_consultation: perms.includes("visit.close_clinical") && perms.includes("clinical.sign"),
              can_write_nursing: perms.includes("triage.record") && perms.includes("clinical.sign"),
              can_prescribe: perms.includes("prescription.create"),
              allergies: (state.clinical[p.id]?.items ?? []).filter((i) => i.kind === "allergy")
                .map((i) => ({ label: i.label, severity: i.severity })),
              finish: { stage: mockStage(v), service: v.visit_type === "lab_only" ? "lab" : v.service ?? "consultation", service_label: mockLabel(v),
                lab_wait: mockLabWait(state, v), doctor_membership_id: v.with_membership_id ?? v.assigned_membership_id, currency: state.org.default_currency },
              last_visit: mockLastVisit(state, v) });
          }
          if (v.status === "cancelled") return fail("VISIT_CANCELLED");
          let n = state.notes.find((x) => x.visit_id === v.id && x.mine && x.kind === body.p_kind);
          if (!n) {
            n = { id: `note-${state.notes.length + 1}`, visit_id: v.id, kind: String(body.p_kind), author_name: "Aline Mbarga", mine: true,
              status: "draft", late_entry: v.status === "clinically_closed", started_at: now, current_version: 0, row_version: 1,
              draft: { complaint: null, history: null, examination: null, assessment: null, plan: null }, amend_reason: null, versions: [] };
            state.notes.push(n);
            audit("patient.note_start", String(body.p_kind));
          }
          return json(route, noteJson(n));
        }
        const n = state.notes.find((x) => x.id === body.p_note_id);
        if (!n) return fail("NOT_FOUND");
        if (!n.mine) return fail("PERMISSION_DENIED");
        if (n.row_version !== body.p_row_version) return fail("CONFLICT");
        const clean = (c: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(c).map(([k, x]) => [k, typeof x === "string" ? (x.trim() || null) : x]));
        if (name === "save_note_draft" || name === "sign_note") {
          if (n.status === "signed") return fail("INVALID_TRANSITION");
          const content = clean(body.p_content as Record<string, unknown>);
          if (((content.prescriptions ?? []) as unknown[]).length > 0 && !perms.includes("prescription.create")) return fail("PERMISSION_DENIED");
          if (((content.requests ?? []) as unknown[]).length > 0 && !perms.includes("lab.request")) return fail("PERMISSION_DENIED");
          if (content.referral && !perms.includes("referral.create")) return fail("PERMISSION_DENIED");
          if (((content.certificates ?? []) as unknown[]).length > 0 && !perms.includes("certificate.issue")) return fail("PERMISSION_DENIED");
          if (name === "save_note_draft") n.draft = content;
          else {
            if (!content.complaint) return fail("COMPLAINT_REQUIRED");
            if (n.kind === "consultation" && ((content.diagnoses ?? []) as unknown[]).length === 0) return fail("DIAGNOSIS_REQUIRED");
            if (n.status === "amending" && JSON.stringify(content) === JSON.stringify(n.versions[0]!.content)) return fail("NOTHING_TO_CHANGE");
            n.current_version += 1;
            n.versions.unshift({ version: n.current_version, content, signed_at: now, signed_by_name: "Aline Mbarga",
              amendment_reason: n.amend_reason });
            Object.assign(n, { status: "signed", draft: null, amend_reason: null });
            audit("patient.note_sign", n.kind);
            const lab = ((content.requests ?? []) as { test_id?: string; note?: string | null; urgent?: boolean }[]).filter((r) => r.test_id);
            if (n.kind === "consultation" && lab.length > 0 && !state.labOrders.some((o) => o.visit_id === n.visit_id)) {
              addLabOrder(n.visit_id, "consultation", lab.map((r) => ({ id: r.test_id!, note: r.note ?? null })),
                { urgent: lab.some((r) => r.urgent), clinical_info: null, prescriber: "Aline Mbarga" });
              audit("patient.lab_order", "lab");
            }
          }
        }
        if (name === "start_amendment") {
          if (n.status !== "signed") return fail("INVALID_TRANSITION");
          const reason = String(body.p_reason ?? "").trim();
          if (!reason) return fail("REASON_REQUIRED");
          Object.assign(n, { status: "amending", amend_reason: reason, draft: { ...n.versions[0]!.content } });
          audit("patient.note_amend", n.kind);
        }
        if (name === "cancel_amendment") Object.assign(n, { status: "signed", amend_reason: null, draft: null });
        n.row_version += 1;
        return json(route, noteJson(n));
      }
      if (name === "finish_consultation") {
        state.rpcCalls.push({ name, body });
        const v = state.visits.find((x) => x.id === body.p_visit_id);
        const note = body.p_note as { id: string; row_version: number; content: Record<string, unknown>; sign: boolean } | null;
        if (!v) return fail("NOT_FOUND");
        if (!(state.permissions ?? []).includes("visit.close_clinical")) return fail("PERMISSION_DENIED");
        if (v.row_version !== body.p_row_version) return fail("CONFLICT");
        if (mockStage(v) !== "with_doctor") return fail("INVALID_TRANSITION");
        const testsToday = body.p_next === "tests_today";
        const n = note ? state.notes.find((x) => x.id === note.id) : null;
        if (note) {
          if (!n?.mine) return fail("NOT_FOUND");
          if (n.row_version !== note.row_version) return fail("CONFLICT");
          if (note.sign && !testsToday) {
            if (!note.content.complaint) return fail("COMPLAINT_REQUIRED");
            if (!((note.content.diagnoses ?? []) as unknown[]).length) return fail("DIAGNOSIS_REQUIRED");
          }
          // Tests not sent yet go to the lab now, whether the note is signed or not.
          const sent = new Set(state.labOrders.filter((o) => o.visit_id === v.id).flatMap((o) => o.items.map((i) => i.test_id)));
          const lab = ((note.content.requests ?? []) as { test_id?: string; note?: string | null; urgent?: boolean }[])
            .filter((r) => r.test_id && !sent.has(r.test_id));
          if (lab.length && (testsToday || note.sign)) {
            addLabOrder(v.id, "consultation", lab.map((r) => ({ id: r.test_id!, note: r.note ?? null })),
              { urgent: lab.some((r) => r.urgent), clinical_info: null, prescriber: "Aline Mbarga" });
            state.access.unshift({ occurred_at: new Date(nowMs()).toISOString(), actor_name: "Aline Mbarga", action: "patient.lab_order",
              section: "lab", fields: [] });
          }
        }
        const waiting = state.labOrders.some((o) => o.visit_id === v.id && !["done", "cancelled", "give_result"].includes(mockLabBoardStage(o)));
        if (testsToday && !waiting) return fail("TESTS_REQUIRED");
        if (n && note) {
          n.row_version += 1;
          if (note.sign && !testsToday) {
            n.current_version += 1;
            n.versions.unshift({ version: n.current_version, content: note.content, signed_at: new Date(nowMs()).toISOString(),
              signed_by_name: "Aline Mbarga", amendment_reason: null } as MockState["notes"][number]["versions"][number]);
            Object.assign(n, { status: "signed", draft: null });
          } else n.draft = note.content as MockState["notes"][number]["draft"];
        }
        if (testsToday) {
          Object.assign(v, { status: "checked_in", waiting_for: "doctor", assigned_membership_id: v.with_membership_id ?? v.assigned_membership_id,
            with_membership_id: null, with_name: null, at_lab_since: new Date(nowMs()).toISOString(), row_version: v.row_version + 1 });
          return json(route, { ...visitJson(state, v), stage: "waiting", next: "tests_today", signed: false, follow_up: null });
        }
        return receptionRpc(route, state, name, body);
      }
      if (name === "close_visit") {
        const v = state.visits.find((x) => x.id === body.p_visit_id)!;
        if (body.p_row_version !== v.row_version) return fail("CONFLICT");
        if (body.p_outcome === "left_open") {
          if (localDate(v.checked_in_at) >= localDate(new Date(nowMs()).toISOString())) return fail("NOT_LEFT_OPEN");
        } else if (v.status !== "in_care") return fail("INVALID_TRANSITION");
        Object.assign(v, { status: "clinically_closed", with_name: null, outcome: body.p_outcome, closed_at: new Date(nowMs()).toISOString(),
          closed_by_me: true, row_version: v.row_version + 1,
          left_queue_at: body.p_outcome === "left_open" ? new Date(nowMs()).toISOString() : (v.left_queue_at ?? null) });
        let followUp = null;
        if (body.p_follow_up_on) {
          const f = { id: `fu-${state.followUps.length + 1}`, visit_id: v.id, patient_id: v.patient_id,
            membership_id: (body.p_follow_up_membership_id as string | null) ?? null, due_on: String(body.p_follow_up_on),
            note: (body.p_follow_up_note as string | null) ?? null, appointment_id: null, close_reason: null, row_version: 1 };
          state.followUps.push(f);
          followUp = followUpJson(state, f);
        }
        return json(route, { ...visitJson(state, v), outcome: v.outcome, follow_up: followUp });
      }
      if (name === "reopen_visit") {
        const v = state.visits.find((x) => x.id === body.p_visit_id)!;
        if (body.p_row_version !== v.row_version) return fail("CONFLICT");
        Object.assign(v, { status: "in_care", with_name: "Aline Mbarga", outcome: null, closed_at: null, closed_by_me: false,
          left_queue_at: null, row_version: v.row_version + 1 });
        for (const f of state.followUps) {
          if (f.visit_id === v.id && followUpStatus(state, f) === "to_book") Object.assign(f, { close_reason: "visit_reopened", row_version: f.row_version + 1 });
        }
        return json(route, visitJson(state, v));
      }
      if (name === "list_follow_ups") {
        return json(route, state.followUps.filter((f) => followUpStatus(state, f) === "to_book")
          .filter((f) => !!f.due_on).sort((a, b) => a.due_on!.localeCompare(b.due_on!))
          .map((f) => {
            const p = state.patients.find((x) => x.id === f.patient_id)!;
            const v = state.visits.find((x) => x.id === f.visit_id)!;
            return { ...followUpJson(state, f), patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names,
              phone: p.phone_primary, visit_date: localDate(v.checked_in_at), asked_by: "Dr Daniel" };
          }));
      }
      if (name === "book_follow_up" || name === "close_follow_up") {
        const f = state.followUps.find((x) => x.id === body.p_follow_up_id)!;
        if (f.row_version !== body.p_row_version) return fail("CONFLICT");
        if (followUpStatus(state, f) !== "to_book") return fail("FOLLOW_UP_CLOSED");
        if (name === "close_follow_up") {
          Object.assign(f, { close_reason: body.p_reason, row_version: f.row_version + 1 });
          return json(route, followUpJson(state, f));
        }
        const member = String(body.p_membership_id);
        const startsAt = new Date(String(body.p_starts_at)).toISOString();
        if (!freeSlots(state, member, localDate(startsAt)).includes(startsAt)) return fail("SLOT_TAKEN");
        const slot = state.schedules.find((x) => x.membership_id === member)!.slot_minutes;
        const a = { id: `a-${state.appointments.length + 1}`, patient_id: f.patient_id, membership_id: member, starts_at: startsAt,
          ends_at: new Date(new Date(startsAt).getTime() + slot * 60_000).toISOString(), appointment_type: "follow_up", note: f.note,
          status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 };
        state.appointments.push(a);
        Object.assign(f, { appointment_id: a.id, row_version: f.row_version + 1 });
        return json(route, { ...followUpJson(state, f), appointment: appointmentJson(state, a) });
      }
      if (name === "list_patient_visits") {
        return json(route, state.visits.filter((v) => v.patient_id === body.p_patient_id)
          .sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at))
          .map((v) => ({ ...visitJson(state, v), ticket_date: localDate(v.checked_in_at), outcome: v.outcome ?? null,
            closed_at: v.closed_at ?? null, facility_name: state.facility.name, timezone: state.facility.timezone, cancel_reason: null,
            assigned_name: state.clinicians.find((c) => c.membership_id === v.assigned_membership_id)?.full_name ?? null,
            closed_by_name: v.closed_by_me ? "Aline Mbarga" : null, from_appointment: state.appointments.some((a) => a.visit_id === v.id),
            can_reopen: !!v.closed_by_me && v.outcome !== "left_open" && v.status === "clinically_closed",
            follow_ups: state.followUps.filter((f) => f.visit_id === v.id).map((f) => followUpJson(state, f)) })));
      }
      if (name === "update_patient_settings") {
        Object.assign(state.org, { require_date_of_birth: body.p_require_date_of_birth, patient_identifier_types: body.p_identifier_types });
        state.org.row_version += 1;
        return json(route, { row_version: state.org.row_version });
      }
      if (name === "create_department" || name === "create_specialty") {
        const list = name === "create_department" ? state.departments : state.specialties;
        const clash = list.some((d) => !d.archived_at && d.name.toLowerCase() === String(body.p_name).trim().toLowerCase());
        if (clash) return json(route, { code: "P0001", message: "NAME_TAKEN", details: null, hint: null }, 400);
        const id = `${name === "create_department" ? "d" : "s"}-${list.length + 1}`;
        const row = { id, facility_id: String(body.p_facility_id ?? ""), name: String(body.p_name).trim(), archived_at: null, row_version: 1 };
        (list as typeof row[]).push(row);
        return json(route, { id, row_version: 1 });
      }
      if (name === "update_department" || name === "update_specialty") {
        const list: { id: string; name: string; archived_at: string | null; row_version: number }[] =
          name === "update_department" ? state.departments : state.specialties;
        const item = list.find((d) => d.id === (body.p_department_id ?? body.p_specialty_id))!;
        if (item.row_version !== body.p_row_version) return json(route, { code: "P0001", message: "CONFLICT", details: null, hint: null }, 400);
        item.name = String(body.p_name);
        item.archived_at = body.p_archived ? (item.archived_at ?? new Date(nowMs()).toISOString()) : null;
        item.row_version += 1;
        return json(route, { row_version: item.row_version });
      }
      if (name === "set_member_main_role") {
        (state.mainRoles ??= {})[String(body.p_membership_id)] = body.p_role_key as string | null;
        return json(route, { membership_id: body.p_membership_id, main_role: body.p_role_key });
      }
      if (name === "set_member_specialties") {
        state.memberSpecialties[String(body.p_membership_id)] = body.p_specialty_ids as string[];
        return json(route, { membership_id: body.p_membership_id });
      }
      if (name === "respond_to_invitation") {
        state.invitations = state.invitations.filter((i) => i.id !== body.p_membership_id);
        if (body.p_accept) state.hasClinic = true;
        return json(route, { membership_id: body.p_membership_id, status: body.p_accept ? "active" : "removed" });
      }
    }
    return json(route, { message: `Unexpected request in test: ${request.method()} ${path}` }, 500);
  });
}

type Followup = NonNullable<MockState["clinical"][string]["chronic"]>[number];

/** As private.chronic_json: last visit since enrolment, next due, overdue (dates in the site's time zone). */
function chronicJson(state: MockState, patientId: string, e: Followup) {
  const visits = state.visits.filter((v) => v.patient_id === patientId && v.status !== "cancelled" && v.checked_in_at >= e.enrolled_at)
    .map((v) => v.ticket_date ?? localDate(v.checked_in_at)).sort();
  const last = visits.at(-1) ?? null;
  const base = new Date(`${last ?? localDate(e.enrolled_at)}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + e.review_every_days);
  const due = base.toISOString().slice(0, 10);
  return { ...e, facility_name: state.facility.name, enrolled_by_name: "Dr Paul Essomba", last_visit_on: last,
    next_due_on: e.ended_at ? null : due, overdue: !e.ended_at && due < localDate(new Date(nowMs()).toISOString()) };
}

/** The clinical card as get_patient_clinical returns it, with chronic follow-ups and past diagnoses (05.15). */
function clinicalJson(state: MockState, patientId: string) {
  const c = state.clinical[patientId]!;
  const visitIds = new Set(state.visits.filter((v) => v.patient_id === patientId).map((v) => v.id));
  const diagnoses = state.notes.filter((n) => visitIds.has(n.visit_id) && n.kind === "consultation" && n.current_version > 0)
    .map((n) => ({ n, v: n.versions.find((x) => x.version === n.current_version)! }))
    .sort((a, b) => b.v.signed_at.localeCompare(a.v.signed_at))
    .flatMap(({ n, v }) => ((v.content.diagnoses ?? []) as Record<string, unknown>[]).map((d, i) => {
      const visit = state.visits.find((x) => x.id === n.visit_id)!;
      return { ...d, main: i === 0, signed_at: v.signed_at, visit_id: visit.id, ticket_date: visit.ticket_date ?? localDate(visit.checked_in_at) };
    }));
  return { patient_id: patientId, no_known_allergies: c.no_known_allergies, items: c.items, vitals: c.vitals,
    chronic: (c.chronic ?? []).map((e) => chronicJson(state, patientId, e)), diagnoses,
    ...(state.oldPharmacy ? {} : { visits: visitLines(state, visitIds) }) };
}
/** private.patient_visit_lines: signed notes and checked results only. */
function visitLines(state: MockState, visitIds: Set<string>) {
  return Object.fromEntries([...visitIds].flatMap((id) => {
    const note = state.notes.find((n) => n.visit_id === id && n.kind === "consultation" && n.current_version > 0);
    const content = note?.versions.find((x) => x.version === note.current_version)?.content as Record<string, unknown> | undefined;
    const medicines = note ? ((content?.prescription ?? []) as unknown[]).length : null;
    const rx = (state.pharmacyRx ?? []).find((x) => x.note_id === note?.id);
    const tests = state.labOrders.filter((o) => o.visit_id === id).flatMap((o) => o.items
      .filter((i) => (i.validated_version ?? 0) > 0 && i.status !== "cancelled")
      .map((i) => ({ order_id: o.id, name: i.test_name, flag: state.labResults[i.id]?.find((x) => x.version === i.validated_version)?.flag ?? null })));
    if (!note && tests.length === 0) return [];
    return [[id, { note_id: note?.id ?? null, complaint: (content?.complaint as string | undefined) ?? null,
      diagnoses: ((content?.diagnoses ?? []) as { label: string }[]).map((d) => d.label), medicines,
      given: ((rx?.lines ?? []) as { given: unknown[] }[]).some((l) => l.given.length > 0), tests }]];
  }));
}

export function freshState(): MockState {
  frozenNow = null;
  return {
    hasClinic: false,
    rpcCalls: [],
    searches: [],
    access: [],
    details: {},
    visits: [],
    clinical: {},
    notes: [],
    followUps: [],
    documents: [],
    dismissed: [],
    services: [],
    labTests: [],
    labOrders: [],
    labSpecimens: [],
    labResults: {},
    invoices: [],
    receipts: [],
    adjustments: [],
    schedules: [],
    appointments: [],
    clinicians: [{ membership_id: "m-nurse", full_name: "Nadia Nurse", roles: ["nurse"] },
                 { membership_id: "m-doctor", full_name: "Dr Daniel", roles: ["doctor"] }],
    functionCalls: [],
    uploads: [],
    departments: [],
    specialties: [],
    memberSpecialties: {},
    removed: [],
    org: { name: "Clinique Espoir", slug: "clinique-espoir", default_locale: "fr-CM", default_currency: "XAF", logo_path: null,
      require_date_of_birth: false, patient_identifier_types: ["national_id", "passport", "insurance_number", "other"],
      // Reception flow A: the clinic's appointment length. The browser tests were written with 20-minute slots.
      discount_threshold_percent: 10, discount_threshold_minor: null, appointment_slot_minutes: 20,
      row_version: 1 },
    patients: [],
    facility: { id: "f-1", name: "Clinique Espoir", code: "ESP", timezone: "Africa/Douala", address: null, phone: null, email: null, row_version: 1 },
    invitations: [],
    members: [
      { id: "m-owner", user_id: USER.id, status: "active", job_title: null, full_name: USER.fullName, roles: ["owner"] },
      { id: "m-grace", user_id: "33333333-3333-4333-8333-333333333333", status: "active", job_title: "Accueil", full_name: "Grâce Fotso", roles: ["receptionist"] },
    ],
  };
}

/** A patient record as open_patient_record returns it. */
function recordJson(state: MockState, p: MockState["patients"][number]) {
  const d = state.details[p.id] ?? {};
  return {
    ...p, phone_secondary: d.phone_secondary ?? null, address_text: "address_text" in d ? d.address_text ?? null : "Akwa, près de la pharmacie",
    city: d.city ?? "Douala", preferred_language: "fr", occupation: d.occupation ?? null, merged_into_number: p.merged_into_number ?? null,
    row_version: d.row_version ?? 1, updated_at: new Date(nowMs()).toISOString(),
    registered_site: { id: state.facility.id, name: state.facility.name, code: state.facility.code, timezone: state.facility.timezone },
    registered_by: "Aline Mbarga", updated_by: d.row_version ? "Aline Mbarga" : null,
    identifiers: p.ids.map((x, i) => ({ id: `d-${i}`, ...x })),
    emergency_contacts: d.emergency_contacts ?? [], insurance: d.insurance ?? [],
    messages: d.messages ?? { consent: null, channel: null, whatsapp_phone: null, language: null, recorded_at: null,
      recorded_by: null, text_version: null },
    news: d.news ?? { consent: null, recorded_at: null, recorded_by: null, source: null },
  };
}

/** Africa/Douala is UTC+1 all year. */
const localDate = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString().slice(0, 10);
const isoDay = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The free times of a person on a local date, as the server computes them. */
/** Appointments v2: every block inside the opening hours of its day (always true when they are not set). */
function withinOpening(blocks: { day: number; start: string; end: string }[], opening: { day: number; start: string; end: string }[] | null) {
  return !opening || blocks.every((b) => opening.some((o) => o.day === b.day && o.start <= b.start && b.end <= o.end));
}

function freeSlots(state: MockState, membershipId: string, date: string): string[] {
  const sc = state.schedules.find((x) => x.membership_id === membershipId);
  if (!sc || sc.time_off.some((o) => date >= o.starts_on && date <= o.ends_on)) return [];
  const out: string[] = [];
  for (const b of sc.blocks.filter((x) => x.day === isoDay(date)).sort((x, y) => x.start.localeCompare(y.start))) {
    for (let m = minutes(b.start); m + sc.slot_minutes <= minutes(b.end); m += sc.slot_minutes) {
      const start = new Date(new Date(`${date}T00:00:00+01:00`).getTime() + m * 60_000);
      const end = new Date(start.getTime() + sc.slot_minutes * 60_000);
      const taken = state.appointments.some((a) => a.membership_id === membershipId && ["booked", "checked_in"].includes(a.status)
        && new Date(a.starts_at) < end && new Date(a.ends_at) > start);
      if (start.getTime() >= nowMs() && !taken) out.push(start.toISOString());
    }
  }
  return out;
}

function appointmentJson(state: MockState, a: MockState["appointments"][number]) {
  return { ...a, facility_id: state.facility.id, fits: true, pay_choice: a.pay_choice ?? null, payer_kind: a.payer_kind ?? null,
    payer_name: a.payer_name ?? null, payer_due_on: a.payer_due_on ?? null, money: a.money ?? null,
    prepaid_minor: a.money === "held" ? a.paid_minor ?? 0 : 0, fee_minor: mockFee(state, a.appointment_type) ?? 0,
    confirmed_at: a.confirmed_starts_at === a.starts_at ? a.confirmed_at ?? null : null };
}

/** The patient's credit: money kept from cancelled (or missed) paid appointments, not used yet. */
const mockCredit = (state: MockState, patientId: string) => state.appointments
  .filter((a) => a.patient_id === patientId && (a.money === "credit" || (a.money === "held" && a.status === "no_show")))
  .reduce((m, a) => m + (a.paid_minor ?? 0), 0);

function visitJson(state: MockState, v: MockState["visits"][number]) {
  return { id: v.id, facility_id: state.facility.id, patient_id: v.patient_id, ticket_number: v.ticket_number, ticket_date: "2026-12-06",
    visit_type: v.visit_type, priority: v.priority, status: v.status, waiting_for: v.waiting_for, department_id: v.department_id,
    assigned_membership_id: v.assigned_membership_id, with_membership_id: v.with_name ? "m-me" : null,
    checked_in_at: v.checked_in_at, called_at: v.called_at, row_version: v.row_version };
}

function followUpStatus(state: MockState, f: MockState["followUps"][number]): string {
  if (f.close_reason) return "closed";
  if (f.arrived_visit_id) return "done";
  const a = state.appointments.find((x) => x.id === f.appointment_id);
  return a?.status === "booked" ? "booked" : a?.status === "checked_in" ? "done" : "to_book";
}

/** Set from the state at every request: the browser tests of a worker run one at a time. */
let oldToday = false;
/** private.visit_stage: payment is no step (ADR 0019); before it, Payment until the gate decides. */
function mockStage(v: MockState["visits"][number]): "payment" | "waiting" | "with_doctor" | "done" {
  if (v.status === "cancelled" || v.status === "clinically_closed" || v.left_queue_at) return "done";
  if (v.status === "in_care") return "with_doctor";
  if (oldToday && (v.service ?? "consultation") === "consultation" && v.visit_type !== "lab_only" && v.gate_outcome === null) return "payment";
  return "waiting";
}
/** private.visit_lab_wait: sent for tests and waiting; ready when every live test is confirmed. */
function mockLabWait(state: MockState, v: MockState["visits"][number]): "at_lab" | "results_ready" | null {
  if (!v.at_lab_since || mockStage(v) !== "waiting") return null;
  const live = state.labOrders.filter((o) => o.visit_id === v.id).map((o) => mockLabBoardStage(o)).filter((x) => x !== "cancelled");
  return live.every((x) => x === "give_result" || x === "done") ? "results_ready" : "at_lab";
}
/** private.last_visit_json: the last finished visit before this one, from signed notes only. */
function mockLastVisit(state: MockState, v: MockState["visits"][number]) {
  const last = state.visits.filter((x) => x.patient_id === v.patient_id && x.id !== v.id && x.status === "clinically_closed"
    && x.checked_in_at < v.checked_in_at).sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at))[0];
  if (!last) return null;
  const c = state.notes.find((n) => n.visit_id === last.id && n.kind === "consultation" && n.versions.length)?.versions[0]?.content as
    { complaint?: string | null; diagnoses?: { label: string }[]; prescriptions?: { medicine: string }[] } | undefined;
  return { visit_id: last.id, date: localDate(last.checked_in_at), visit_type: last.visit_type, complaint: c?.complaint ?? null,
    diagnoses: (c?.diagnoses ?? []).map((d) => d.label), medicines: c ? (c.prescriptions ?? []).map((m) => m.medicine) : null };
}
/** private.visit_board: consultation, follow_up, lab or service. */
function mockBoard(v: MockState["visits"][number]): string {
  if (v.visit_type === "lab_only" || v.service === "lab") return "lab";
  if (v.service && v.service !== "consultation") return "service";
  return v.visit_type === "follow_up" ? "follow_up" : "consultation";
}
/** private.gate_auto: nothing to pay → Already covered (never charged twice). */
function mockGateAuto(state: MockState, v: MockState["visits"][number]) {
  if (v.gate_outcome === null && v.waiver !== "pending" && visitPayment(state, v).due_minor === 0) {
    Object.assign(v, { gate_outcome: "covered", gate_at: new Date(nowMs()).toISOString() });
  }
}
/** A new lab request goes straight to To pay (private.lab_request_gate), or on when nothing is due or its visit is billed later. */
function mockLabRequested(state: MockState, o: MockState["labOrders"][number]) {
  const due = o.items.filter((i) => i.status !== "cancelled" && ["draft", "to_pay"].includes(i.billing));
  const v = state.visits.find((x) => x.id === o.visit_id);
  o.sent_to_payment_at = new Date(nowMs()).toISOString();
  if (due.length > 0 && !["invoiced", "pay_later"].includes(v?.gate_outcome ?? "")) return;
  for (const i of due) i.billing = "invoiced";
  o.gate_outcome = due.length > 0 ? v!.gate_outcome : "covered";
}
/** A doctor's own result, all confirmed: opening it takes it off Ready (private.lab_result_opened). */
function mockResultOpened(state: MockState, o: MockState["labOrders"][number]) {
  const v = state.visits.find((x) => x.id === o.visit_id);
  if (o.delivered_at || !o.requested_by_me || !(state.permissions ?? []).includes("lab.request")
    || v?.visit_type === "lab_only" || mockLabBoardStage(o) !== "give_result") return;
  const at = new Date(nowMs()).toISOString();
  o.delivered_at = at;
  (o.deliveries ??= []).push({ method: "opened", status: "done", delivered_at: at, delivered_by_name: "Aline Mbarga" });
}
/** What a bill is for (list_unpaid_invoices.bill_for): the kinds of its lines. */
function mockBillFor(state: MockState, i: MockState["invoices"][number]): string[] {
  const tests = new Set(state.labTests.map((x) => x.name));
  const kinds = new Set<string>(i.items.map((l) => (tests.has(l.description) ? "tests" : /consult/i.test(l.description) ? "consultation" : "other")));
  return ["consultation", "tests", "medicines", "other"].filter((k) => kinds.has(k));
}
/** ADR 0018: checked in. A request made without a gate, or past it, was checked in when the step was made. */
const mockCheckedIn = (o: MockState["labOrders"][number]) => !!o.checked_in_at || (o.checked_in_at === undefined && o.gate_outcome !== null);
/** The board stage of a lab request (lab_orders.board_stage); `old`: as a database older than ADR 0018 says it. */
function mockLabBoardStage(o: MockState["labOrders"][number], old = false): string {
  const live = o.items.filter((i) => i.status !== "cancelled").map((i) => i.status);
  if (live.length === 0 || o.cancelled_at) return "cancelled";
  if (o.delivered_at) return "done";
  if (live.includes("requested")) {
    if (old ? o.gate_outcome !== null : mockCheckedIn(o)) return "take_sample";
    // `before_adr_0012`: an even older one still keeps new requests at "requested".
    return old && !(o.before_adr_0012 && !o.sent_to_payment_at) ? "payment" : "requested";
  }
  if (live.includes("collected")) return "enter_result";
  if (live.includes("resulted")) return "check_result";
  return "give_result";
}

function followUpJson(state: MockState, f: MockState["followUps"][number]) {
  const a = state.appointments.find((x) => x.id === f.appointment_id);
  return { id: f.id, facility_id: state.facility.id, patient_id: f.patient_id, visit_id: f.visit_id, membership_id: f.membership_id,
    clinician_name: state.clinicians.find((c) => c.membership_id === f.membership_id)?.full_name ?? null, due_on: f.due_on, note: f.note,
    appointment_id: f.appointment_id, appointment_starts_at: a && ["booked", "checked_in"].includes(a.status) ? a.starts_at : null,
    status: followUpStatus(state, f), close_reason: f.close_reason, row_version: f.row_version,
    when: a && ["booked", "checked_in"].includes(a.status) ? "time" : f.due_on ? "day" : "to_schedule",
    arrived_visit_id: f.arrived_visit_id ?? null, lab_results_needed: !!f.lab_results_needed, lab_order_id: f.lab_order_id ?? null,
    lab_results: !f.lab_results_needed ? null : (() => {
      const o = state.labOrders.find((x) => x.id === f.lab_order_id);
      return o && ["give_result", "done"].includes(mockLabBoardStage(o)) ? "ready" : "not_ready";
    })() };
}

const billingInUse = (state: MockState) => state.services.some((x) => !x.archived);

function visitBillingState(state: MockState, visitId: string): string {
  const all = state.invoices.filter((i) => i.visit_id === visitId);
  const issued = all.filter((i) => i.status !== "draft");
  if (issued.length === 0) return all.length ? "draft" : "not_billed";
  const due = issued.reduce((sum, i) => sum + i.total_minor - i.paid_minor, 0);
  if (due === 0) return "paid";
  return issued.some((i) => i.paid_minor > 0) ? "partly_paid" : "to_pay";
}

/** Queue flow: the payment tag (private.visit_payment). */
function visitPayment(state: MockState, v: MockState["visits"][number]) {
  const bills = state.invoices.filter((i) => i.visit_id === v.id && i.status !== "void");
  const dueOf = (i: MockState["invoices"][number]) => i.status === "draft" ? i.total_minor
    : ["issued", "partially_paid"].includes(i.status) ? i.total_minor - i.paid_minor : 0;
  const due = bills.filter((i) => !i.billed_later_at).reduce((a, i) => a + dueOf(i), 0);
  const later = bills.filter((i) => i.billed_later_at && dueOf(i) > 0);
  const invoiced = later.reduce((a, i) => a + dueOf(i), 0);
  const tag = due > 0 ? "to_pay" : invoiced > 0 ? "invoiced"
    : bills.some((i) => i.status === "paid" && i.total_minor > 0) || v.prepaid ? "paid" : null;
  return { pay_tag: tag, due_minor: due, invoiced_minor: invoiced, payer_kind: later[0]?.payer_kind ?? null,
    currency: state.org.default_currency,
    fee_missing: v.visit_type !== "lab_only" && v.status !== "cancelled" && billingInUse(state) && !bills.some((i) => i.items.length > 0) && !v.prepaid };
}

/** Queue v2 + queue flow: the one visit status (private.visit_flow), what waits after the doctor, the tag and the gate. */
function visitFlow(state: MockState, v: MockState["visits"][number]) {
  const lab = state.labOrders.find((o) => o.visit_id === v.id && !o.cancelled_at
    && o.items.some((i) => ["requested", "collected", "resulted"].includes(i.status)))?.id ?? null;
  const rx = v.rx_note_id ?? null;
  const pay = visitPayment(state, v);
  const open = v.status === "checked_in" || v.status === "in_care";
  const sameDay = (v.ticket_date ?? localDate(v.checked_in_at)) >= localDate(new Date(nowMs()).toISOString());
  const journey = v.status === "cancelled" ? "cancelled"
    : v.waiting_for === "lab" && open ? "after_doctor"
    : v.status === "checked_in" ? (v.waiting_for === "doctor" ? "waiting_doctor" : "waiting_nurse")
    : v.status === "in_care" ? "being_seen"
    : !v.left_queue_at && (sameDay || lab || rx || pay.due_minor > 0) ? "after_doctor" : "done";
  const taken = Object.values(state.clinical).flatMap((c) => c.vitals).filter((x) => x.visit_id === v.id && !x.struck_at)
    .map((x) => x.recorded_at).sort();
  const asked = state.labOrders.some((o) => o.visit_id === v.id && !o.cancelled_at);
  return { journey, lab_order_id: lab, rx_note_id: rx, to_pay: pay.due_minor > 0, ...pay, has_vitals: taken.length > 0,
    vitals_at: taken.at(-1) ?? null, payment_required: paymentRequired(state, v),
    doctor_membership_id: v.doctor_membership_id ?? v.assigned_membership_id ?? null,
    after_lab_label: v.after_lab_label ?? null, after_pharmacy_label: v.after_pharmacy_label ?? null,
    lab_done: v.lab_finished === true || (asked && !lab), meds_done: !!rx && v.rx_given === true };
}

function paymentRequired(state: MockState, v: MockState["visits"][number]): boolean {
  return oldToday && v.priority !== "urgent" && billingInUse(state)
    && visitPayment(state, v).pay_tag === "to_pay";
}

/** Queue flow: take payment and bill to invoice (docs/feature-specs/queue-flow.md). */
function queueFlowRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json({ code: "P0001", message: code, details: null, hint: null }, 400);
  const v = state.visits.find((x) => x.id === body.p_visit_id);
  if (!v) return fail("NOT_FOUND");
  const settled = settleVisit(state, v, name, body);
  return "error" in settled ? fail(settled.error) : json(settled.data);
}

/** Take payment / bill to invoice: every bill of the visit that is still payable now. */
function settleVisit(state: MockState, v: MockState["visits"][number], name: string, body: Record<string, unknown>):
  { error: string } | { data: unknown } {
  const perms = state.permissions;
  const may = (...keys: string[]) => !perms || keys.some((k) => perms.includes(k));
  const flow = () => visitFlow(state, v);
  const payable = state.invoices.filter((i) => i.visit_id === v.id && !i.billed_later_at
    && (i.status === "draft" ? i.total_minor > 0 : ["issued", "partially_paid"].includes(i.status)));
  if (payable.length === 0) return { error: "NOTHING_TO_PAY" };
  const issue = (i: MockState["invoices"][number]) => {
    if (i.status !== "draft") return;
    i.invoice_number = `${state.facility.code}-INV-2026-${String(state.invoices.filter((x) => x.invoice_number).length + 1).padStart(6, "0")}`;
    i.issued_at = new Date(nowMs()).toISOString();
    i.status = "issued";
  };
  if (name === "take_visit_payment") {
    if (!may("payment.record")) return { error: "PERMISSION_DENIED" };
    if (body.p_method === "mobile_money" && !body.p_reference) return { error: "REFERENCE_REQUIRED" };
    const receipts = payable.map((i) => {
      issue(i);
      const amount = i.total_minor - i.paid_minor;
      Object.assign(i, { paid_minor: i.total_minor, status: "paid", row_version: i.row_version + 1 });
      const receipt = { id: `r-${state.receipts.length + 1}`,
        receipt_number: `${state.facility.code}-REC-2026-${String(state.receipts.length + 1).padStart(6, "0")}`,
        invoice_id: i.id, total_minor: amount, received_at: new Date(nowMs()).toISOString(),
        parts: [{ method: String(body.p_method), provider: (body.p_provider as string | null) ?? null,
          reference: (body.p_reference as string | null) ?? null, amount_minor: amount }], invoice_after: invoiceJson(state, i) };
      state.receipts.push(receipt);
      return { receipt_id: receipt.id, receipt_number: receipt.receipt_number };
    });
    if (v.gate_outcome === null && visitPayment(state, v).due_minor === 0) Object.assign(v, { gate_outcome: "paid", gate_at: new Date(nowMs()).toISOString() });
    return { data: { receipts, flow: flow() } };
  }
  if (!may("invoice.bill_later")) return { error: "PERMISSION_DENIED" };
  if (!["patient", "insurer", "employer", "family"].includes(String(body.p_payer_kind))) return { error: "INVALID_PAYER" };
  if (body.p_payer_kind !== "patient" && String(body.p_payer_name ?? "").trim().length < 2) return { error: "PAYER_NAME_REQUIRED" };
  for (const i of payable) {
    issue(i);
    Object.assign(i, { billed_later_at: new Date(nowMs()).toISOString(), payer_kind: body.p_payer_kind, payer_name: body.p_payer_name ?? null,
      due_on: body.p_due_on ?? null, row_version: i.row_version + 1 });
  }
  if (v.gate_outcome === null && visitPayment(state, v).due_minor === 0) Object.assign(v, { gate_outcome: "invoiced", gate_at: new Date(nowMs()).toISOString() });
  return { data: { bills: payable.length, flow: flow() } };
}

/** private.visit_bill_ids: the visit's own bills, not its tests or medicines, which have their own pages. */
function mockVisitBills(state: MockState, v: MockState["visits"][number]) {
  const apart = (id: string | null) => ["laboratory", "medication"].includes(state.services.find((x) => x.id === id)?.category ?? "");
  return state.invoices.filter((i) => i.visit_id === v.id && i.status !== "void" && i.items.some((x) => !apart(x.service_id)));
}
/** private.visit_unpaid. */
const mockVisitUnpaid = (state: MockState, v: MockState["visits"][number]) =>
  mockVisitBills(state, v).reduce((sum, i) => sum + i.total_minor - i.paid_minor, 0);

/** Opens a visit with its bill (check_in_patient and arrive_visit share it). */
function mockOpenVisit(state: MockState, patientId: string, visitType: string, priority: string, waitingFor: string,
  departmentId: string | null, assigned: string | null) {
  let n = state.visits.length + 1;
  while (state.visits.some((x) => x.id === `v-${n}`)) n += 1;
  const v: MockState["visits"][number] = { id: `v-${n}`, patient_id: patientId, ticket_number: state.visits.length + 1,
    visit_type: visitType, priority, status: "checked_in", waiting_for: waitingFor,
    checked_in_at: new Date(nowMs()).toISOString(), called_at: null, row_version: 1, with_name: null,
    department_id: departmentId, assigned_membership_id: assigned, gate_outcome: null, gate_at: null };
  state.visits.push(v);
  // Backlog task 8: the visit's draft bill opens with the service chosen for its type, when it has a price.
  const billed = state.services.find((x) => x.id === state.checkInServices?.[v.visit_type] && !x.archived && x.prices[0]);
  if (billed) {
    const price = billed.prices[0]!.amount_minor;
    state.invoices.push({ id: `inv-${state.invoices.length + 1}`, visit_id: v.id, invoice_number: null, status: "draft",
      total_minor: price, paid_minor: 0, created_at: new Date(nowMs()).toISOString(), issued_at: null, row_version: 1,
      items: [{ id: `it-ci-${v.id}`, service_id: billed.id, description: billed.name, unit_price_minor: price, quantity: 1,
        line_total_minor: price }] });
  } else if (billingInUse(state) && v.visit_type !== "lab_only") {
    // Queue flow: the bill always opens at arrival; without a fee it is empty ("Set consultation fee").
    state.invoices.push({ id: `inv-${state.invoices.length + 1}`, visit_id: v.id, invoice_number: null, status: "draft",
      total_minor: 0, paid_minor: 0, created_at: new Date(nowMs()).toISOString(), issued_at: null, row_version: 1, items: [] });
  }
  return v;
}

/** The fee of a visit type (private.visit_type_fee), 0 when none. */
function mockFee(state: MockState, type: string): number {
  const service = state.services.find((x) => x.id === state.checkInServices?.[type] && !x.archived && x.prices[0]);
  return type === "lab_only" || !service ? 0 : service.prices[0]!.amount_minor;
}
const mockPayFirst = (_state: MockState, fee: number) => fee > 0;
const mockIncomplete = (state: MockState, id: string) => { const d = state.details[id]; return !!d && "address_text" in d && !d.address_text?.trim(); };

/** private.visit_settled: no waiver waiting and nothing due now (an invoice billed for later counts as settled). */
function mockSettled(state: MockState, v: MockState["visits"][number]): boolean {
  return v.waiver !== "pending" && visitPayment(state, v).due_minor === 0;
}
/** The Pay tag of a card (private.visit_bill_tag, 03.08b-queue-moves.md). */
function mockBillTag(state: MockState, v: MockState["visits"][number]): string {
  const bills = state.invoices.filter((i) => i.visit_id === v.id && i.status !== "void");
  const pay = visitPayment(state, v);
  const paid = bills.reduce((a, i) => a + (i.status === "draft" ? 0 : i.paid_minor), 0);
  if (v.waiver === "pending") return "waiver_pending";
  if (v.waiver === "approved" && pay.due_minor === 0) return "waived";
  if (pay.due_minor > 0) return paid > 0 || v.prepaid ? "partly_paid" : "unpaid";
  if (pay.invoiced_minor > 0) return "invoiced";
  return bills.some((i) => i.items.length > 0) || v.prepaid ? "paid" : "none";
}
/** Every visit has a service ticket (03.08b-queue-moves.md): older mock visits get C-### from their number. */
const mockLabel = (v: MockState["visits"][number]) => v.service_label ?? `C-${String(v.ticket_number).padStart(3, "0")}`;
/** A visit's moves (the visits_board_moves trigger). */
function mockMoved(state: MockState, v: MockState["visits"][number], from: string, via: string) {
  const to = mockColumn(v);
  if (from === to) return;
  (state.visitMoves ??= []).push({ visit_id: v.id, at: new Date(nowMs()).toISOString(), from, to, via, by: USER.fullName });
}
/** The board column (private.board_visit_json). */
function mockColumn(v: MockState["visits"][number]): string {
  if (v.left_queue_at || v.status === "cancelled") return "done";
  if (v.waiting_for === "triage" && v.status === "checked_in") return "checked_in";
  if (v.waiting_for === "doctor" && v.status === "checked_in") return "waiting";
  if (["triage", "doctor"].includes(v.waiting_for) && v.status === "in_care") return "with_doctor";
  return "after";
}
/**
 * Auto Done (private.auto_finish_visit, 03.08c-queue-simplify.md): an After consultation card leaves the board once its
 * lab and pharmacy work is done and the bill is settled (not Imaging, not a visit left open).
 */
function mockAutoFinish(state: MockState) {
  for (const v of state.visits) {
    if (mockColumn(v) !== "after" || mockNextStop(v) === "imaging") continue;
    const labWalkIn = v.status === "checked_in" && v.service === "lab" && v.waiting_for === "lab"
      && state.labOrders.some((o) => o.visit_id === v.id && !o.cancelled_at);
    if (!(v.status === "clinically_closed" && v.outcome !== "left_open") && !labWalkIn) continue;
    const f = visitFlow(state, v);
    if (f.lab_order_id || (v.rx_note_id && !v.rx_given) || !mockSettled(state, v)) continue;
    Object.assign(v, { status: "clinically_closed", outcome: v.outcome ?? "home", closed_at: v.closed_at ?? new Date(nowMs()).toISOString(),
      after_lab: false, after_pharmacy: false, left_queue_at: new Date(nowMs()).toISOString(), left_reason: "finished", row_version: v.row_version + 1 });
    (state.visitMoves ??= []).push({ visit_id: v.id, at: new Date(nowMs()).toISOString(), from: "after", to: "done", via: "system", by: null });
  }
}
/** Where the patient goes next, After consultation (private.board_visit_json). */
function mockNextStop(v: MockState["visits"][number]): string | null {
  if (["checked_in", "in_care"].includes(v.status) && ["lab", "pharmacy", "imaging"].includes(v.waiting_for)) return v.waiting_for;
  if (v.next_stop) return v.next_stop;
  if (v.after_lab) return "lab";
  if (v.after_pharmacy) return "pharmacy";
  return v.status === "clinically_closed" ? "cashier" : null;
}
/** A member's name: a clinician of the site, or the signed-in person (m-owner). */
function memberName(state: MockState, m: string | null): string | null {
  if (!m) return null;
  return state.clinicians.find((c) => c.membership_id === m)?.full_name ?? (m === "m-owner" ? USER.fullName : null);
}
/** The clinic bills here and the visit type has no price: check-in is refused unless urgent (NO_SERVICE_PRICE). */
const mockPriceMissing = (state: MockState, type: string) => billingInUse(state) && type !== "lab_only"
  && !state.services.some((x) => x.id === state.checkInServices?.[type] && !x.archived && x.prices[0]);

/** Reception queue (docs/feature-specs/reception-queue.md): the board, arrival, Start, End visit, after-visit tags. */
function receptionRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json({ code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions;
  const may = (...keys: string[]) => !perms || keys.some((k) => perms.includes(k));
  const today = localDate(new Date(nowMs()).toISOString());
  const person = (id: string) => {
    const p = state.patients.find((x) => x.id === id)!;
    return { patient_id: p.id, patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
      date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated };
  };
  const doctorName = (m: string | null) => state.clinicians.find((c) => c.membership_id === m)?.full_name ?? null;
  const isOpen = (patientId: string) => state.visits.some((v) => v.patient_id === patientId && ["checked_in", "in_care"].includes(v.status));
  const isToday = (v: MockState["visits"][number]) => (v.ticket_date ?? localDate(v.checked_in_at)) === today;
  const stillOpen = (v: MockState["visits"][number]) => ["checked_in", "in_care"].includes(v.status)
    || (v.status === "clinically_closed" && !v.left_queue_at && v.outcome !== "left_open");
  if (name === "reception_board") {
    mockAutoFinish(state);
    const fee = mockFee(state, "consultation");
    // One card per patient: someone already on today's board is not also Expected.
    const onBoard = (patientId: string) => state.visits.some((v) => v.patient_id === patientId && isToday(v) && stillOpen(v));
    const booked = state.appointments.filter((a) => a.status === "booked" && localDate(a.starts_at) === today && !onBoard(a.patient_id))
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((a) => {
        const f = mockFee(state, a.appointment_type);
        return { appointment_id: a.id, row_version: a.row_version, starts_at: a.starts_at, appointment_type: a.appointment_type,
          membership_id: a.membership_id, doctor_name: doctorName(a.membership_id), ...person(a.patient_id),
          incomplete: mockIncomplete(state, a.patient_id), fee_minor: f, pay_first: mockPayFirst(state, f), walk_in_id: null,
          price_missing: mockPriceMissing(state, a.appointment_type),
          pay_choice: a.pay_choice ?? null, payer_kind: a.payer_kind ?? null, payer_name: a.payer_name ?? null,
          payer_due_on: a.payer_due_on ?? null, prepaid_minor: a.money === "held" ? a.paid_minor ?? 0 : 0,
          credit_minor: mockCredit(state, a.patient_id),
          follow_up_id: state.followUps.find((f) => f.appointment_id === a.id)?.id ?? null,
          lab_results: (() => { const f = state.followUps.find((x) => x.appointment_id === a.id); return f ? followUpJson(state, f).lab_results : null; })() };
      });
    for (const c of (state.walkIns ?? []).filter((x) => !x.visit_id && !x.removed && !onBoard(x.patient_id))) {
      const f = c.follow_up_id ? state.followUps.find((x) => x.id === c.follow_up_id) : undefined;
      const type = f ? "follow_up" : "consultation";
      const cardFee = mockFee(state, type);
      booked.push({ appointment_id: null as unknown as string, walk_in_id: c.id as unknown as null, row_version: 1, starts_at: c.created_at,
        appointment_type: type, membership_id: (f?.membership_id ?? null) as unknown as string,
        doctor_name: doctorName(f?.membership_id ?? null), ...person(c.patient_id),
        incomplete: mockIncomplete(state, c.patient_id), fee_minor: cardFee, pay_first: mockPayFirst(state, cardFee), pay_choice: null,
        price_missing: mockPriceMissing(state, type),
        payer_kind: null, payer_name: null, payer_due_on: null, prepaid_minor: 0, credit_minor: mockCredit(state, c.patient_id),
        follow_up_id: f?.id ?? null, lab_results: f ? followUpJson(state, f).lab_results : null });
    }
    const order = (v: MockState["visits"][number]) => (v.priority === "urgent" ? 0 : 1);
    const card = (v: MockState["visits"][number]) => {
      const dept = state.departments.find((d) => d.id === v.department_id);
      const appt = state.appointments.find((a) => a.visit_id === v.id);
      const { journey: _journey, to_pay: _toPay, ...flow } = visitFlow(state, v);
      void _journey; void _toPay;
      return { ...flow, visit_id: v.id, row_version: v.row_version, ticket_number: v.ticket_number, visit_type: v.visit_type,
        line_number: v.line_number ?? null, pay_choice: v.pay_choice ?? null, appointment_id: appt?.id ?? null,
        priority: v.priority, status: v.status, waiting_for: v.waiting_for, checked_in_at: v.checked_in_at, called_at: v.called_at,
        closed_at: v.closed_at ?? null, left_queue_at: v.left_queue_at ?? null, left_reason: v.left_reason ?? null,
        column: mockColumn(v), next_stop: mockNextStop(v), settled: mockSettled(state, v), waiver: v.waiver ?? null,
        after_lab: v.after_lab ?? false, after_pharmacy: v.after_pharmacy ?? false, ...person(v.patient_id),
        assigned_membership_id: v.assigned_membership_id, assigned_name: doctorName(v.assigned_membership_id),
        with_membership_id: v.with_membership_id ?? null, with_name: v.with_name ?? memberName(state, v.with_membership_id ?? null),
        department_id: dept?.id ?? null, department_name: dept?.name ?? null, appointment_at: appt?.starts_at ?? null,
        service: v.service ?? "consultation", service_label: mockLabel(v), bill_tag: mockBillTag(state, v),
        stale: !!v.stale, to_close: !!v.to_close, ticket_date: v.ticket_date ?? localDate(v.checked_in_at),
        // 03.08d: the board, the stage, the gate and the lab stage of the visit's request.
        board: mockBoard(v), stage: mockStage(v), gate_outcome: v.gate_outcome === undefined ? "before_gate" : v.gate_outcome, gate_prepaid: !!v.prepaid,
        ...(oldToday ? {} : { unpaid_minor: mockVisitUnpaid(state, v) }), gate_at: v.gate_at ?? null, at_lab_since: v.at_lab_since ?? null, lab_wait: mockLabWait(state, v),
        lab_stage: (() => { const o = state.labOrders.find((x) => x.visit_id === v.id && !x.cancelled_at); return o ? mockLabBoardStage(o) : null; })(),
        follow_up_id: state.followUps.find((f) => f.arrived_visit_id === v.id)?.id ?? null,
        lab_results: (() => { const f = state.followUps.find((x) => x.arrived_visit_id === v.id); return f ? followUpJson(state, f).lab_results : null; })() };
    };
    const visits = state.visits.filter((v) => isToday(v) && stillOpen(v))
      .sort((a, b) => order(a) - order(b) || a.checked_in_at.localeCompare(b.checked_in_at) || a.ticket_number - b.ticket_number)
      .map(card);
    const done = state.visits.filter((v) => isToday(v) && ((v.status === "clinically_closed" && !!v.left_queue_at)
        || (v.status === "cancelled" && !!v.left_reason)))
      .sort((a, b) => String(b.left_queue_at ?? "").localeCompare(String(a.left_queue_at ?? "")))
      .map(card);
    const inRoom = state.visits.filter((v) => v.status === "in_care" && v.waiting_for === "doctor" && v.with_membership_id)
      .map((v) => ({ membership_id: v.with_membership_id, name: memberName(state, v.with_membership_id!),
        ticket: mockLabel(v), visit_id: v.id,
        patient: (() => { const p = state.patients.find((x) => x.id === v.patient_id); return p ? `${p.family_name} ${p.given_names}` : null; })() }));
    return json({ today, ...(oldToday ? {} : { check_in: true }), timezone: state.facility.timezone, currency: state.org.default_currency, closes_at: null, stale_hours: state.org.queue_stale_hours ?? 2,
      lab_open: state.labOrders.filter((o) => !o.delivered_at && !["done", "cancelled"].includes(mockLabBoardStage(o))).length,
      walk_in_pay_first: mockPayFirst(state, fee), billing_in_use: billingInUse(state), in_room: inRoom, booked, visits, done,
      earlier: state.visits.filter((v) => !isToday(v) && stillOpen(v)).map((v) => ({ visit_id: v.id, row_version: v.row_version,
        ticket_date: v.ticket_date ?? localDate(v.checked_in_at), service_label: mockLabel(v), column: mockColumn(v),
        family_name: person(v.patient_id).family_name, given_names: person(v.patient_id).given_names,
        // UAT-18: the caller's own consultation still with them.
        mine: mockColumn(v) === "with_doctor" && (v.with_membership_id ?? null) === MY_MEMBERSHIP,
        with_name: v.with_name ?? memberName(state, v.with_membership_id ?? null) })),
      ...(state.org.queue_services ? { services: state.org.queue_services.filter((s) => s.enabled) } : {}) });
  }
  if (name === "arrival_quote") {
    if (!may("visit.checkin", "payment.record", "invoice.bill_later")) return fail("PERMISSION_DENIED");
    const a = body.p_appointment_id ? state.appointments.find((x) => x.id === body.p_appointment_id) : null;
    const patientId = a?.patient_id ?? String(body.p_patient_id);
    const f = mockFee(state, a?.appointment_type ?? "consultation");
    return json({ fee_minor: f, currency: state.org.default_currency, pay_first: mockPayFirst(state, f),
      incomplete: mockIncomplete(state, patientId), already_in: isOpen(patientId) });
  }
  const desk = may("visit.checkin", "payment.record", "invoice.bill_later");
  const approvers = state.waiverApprovers ?? [{ user_id: "44444444-4444-4444-8444-444444444444", name: "Marie Ndongo" }];
  if (name === "list_waiver_approvers") {
    if (!desk) return fail("PERMISSION_DENIED");
    return json(approvers.filter((a) => a.user_id !== USER.id));
  }
  state.rpcCalls.push({ name, body });
  const walkIns = (state.walkIns ??= []);
  /** private.request_waiver: checks, then the waiver waits for the approver (the bill stays as it is). */
  const askWaiver = (v: MockState["visits"][number], reason: unknown, approver: unknown): string | null => {
    const why = String(reason ?? "").trim();
    if (why.length < 3 || why.length > 300) return "WAIVER_REASON_REQUIRED";
    if (!approver) return "WAIVER_APPROVER_REQUIRED";
    if (approver === USER.id) return "SELF_APPROVAL";
    if (!approvers.some((a) => a.user_id === approver)) return "NOT_AN_APPROVER";
    if (v.status === "cancelled") return "INVALID_TRANSITION";
    if (v.waiver === "pending") return "WAIVER_PENDING";
    if (visitPayment(state, v).due_minor === 0) return "NOTHING_TO_WAIVE";
    if (state.invoices.some((i) => i.visit_id === v.id && i.status === "partially_paid")) return "NOT_WAIVABLE";
    Object.assign(v, { waiver: "pending", waiver_reason: why, waiver_approver: String(approver), pay_choice: "waived",
      row_version: v.row_version + 1 });
    return null;
  };
  if (name === "add_walk_in_card") {
    if (!desk) return fail("PERMISSION_DENIED");
    const patientId = String(body.p_patient_id);
    if (isOpen(patientId)) return fail("ALREADY_CHECKED_IN");
    const open = walkIns.find((c) => c.patient_id === patientId && !c.visit_id && !c.removed);
    const card = open ?? { id: `wi-${walkIns.length + 1}`, patient_id: patientId, created_at: new Date(nowMs()).toISOString(), visit_id: null,
      removed: false };
    if (!open) walkIns.push(card);
    return json({ walk_in_id: card.id, row_version: 1 });
  }
  if (name === "remove_walk_in_card") {
    if (!desk) return fail("PERMISSION_DENIED");
    const card = walkIns.find((c) => c.id === body.p_walk_in_id);
    if (!card) return fail("NOT_FOUND");
    if (card.visit_id || card.removed) return fail("INVALID_TRANSITION");
    card.removed = true;
    return json({ walk_in_id: card.id, removed: true });
  }
  /** private.arrive: `patient` when it comes from the patient's own page. */
  const arrive = (body: Record<string, unknown>, patient: Record<string, unknown> | null = null):
    { error: string } | { data: Record<string, unknown>; visit: MockState["visits"][number] } => {
    const settle = String(body.p_settle);
    if (!["pay", "bill", "waive", "emergency", "none"].includes(settle)) return { error: "INVALID_REQUEST" };
    if (settle === "emergency" && (String(body.p_waive_reason ?? "").trim().length < 3)) return { error: "REASON_REQUIRED" };
    if (settle === "pay" && !may("payment.record")) return { error: "PERMISSION_DENIED" };
    if (settle === "bill" && !may("invoice.bill_later")) return { error: "PERMISSION_DENIED" };
    if (!desk) return { error: "PERMISSION_DENIED" };
    const a = body.p_appointment_id ? state.appointments.find((x) => x.id === body.p_appointment_id) : null;
    const card = body.p_walk_in_id ? walkIns.find((c) => c.id === body.p_walk_in_id) : null;
    if (!a && !card && !patient) return { error: "INVALID_REQUEST" };
    if (a && a.row_version !== body.p_appointment_row_version) return { error: "CONFLICT" };
    if (a && a.status !== "booked") return { error: "APPOINTMENT_CLOSED" };
    if (card && (card.visit_id || card.removed)) return { error: "INVALID_TRANSITION" };
    const patientId = a?.patient_id ?? card?.patient_id ?? String(patient!.patient_id);
    const type = patient ? String(patient.visit_type) : a?.appointment_type ?? (card?.follow_up_id ? "follow_up" : "consultation");
    if (isOpen(patientId)) return { error: "ALREADY_CHECKED_IN" };
    const urgent = body.p_urgent === true || settle === "emergency";
    if (!patient && !urgent && !(a?.money === "held" && (a.paid_minor ?? 0) > 0) && mockPriceMissing(state, type)) return { error: "NO_SERVICE_PRICE" };
    if (settle === "pay" && body.p_method === "mobile_money" && !body.p_reference) return { error: "REFERENCE_REQUIRED" };
    if (settle === "bill" && body.p_payer_kind !== "patient" && String(body.p_payer_name ?? "").trim().length < 2) return { error: "PAYER_NAME_REQUIRED" };
    // Checked in first; an urgent patient goes straight to the doctor's line (03.08c-queue-simplify.md).
    const v = mockOpenVisit(state, patientId, type, urgent ? "urgent" : "normal", patient ? String(patient.waiting_for) : urgent || type === "lab_only" ? "doctor" : "triage",
      (patient?.department_id as string | null) ?? null, (patient?.assigned_membership_id as string | null) ?? a?.membership_id ?? null);
    v.line_number = state.visits.filter((x) => x.id !== v.id && x.assigned_membership_id === v.assigned_membership_id
      && (x.ticket_date ?? localDate(x.checked_in_at)) === today).reduce((m, x) => Math.max(m, x.line_number ?? 0), 0) + 1;
    v.pay_choice = { pay: "paid", bill: "invoiced", waive: "waived", emergency: "invoiced", none: "unpaid" }[settle as "pay"];
    const followUp = state.followUps.find((f) => (a && f.appointment_id === a.id) || (card?.follow_up_id && f.id === card.follow_up_id));
    if (followUp) followUp.arrived_visit_id = v.id;
    const prefix = state.org.queue_services?.find((x) => x.service === "consultation")?.prefix ?? "C";
    v.service_label = `${prefix}-${String(state.visits.filter((x) => x !== v && x.service_label?.startsWith(`${prefix}-`)
      && (x.ticket_date ?? localDate(x.checked_in_at)) === today).length + 1).padStart(3, "0")}`;
    if (a) Object.assign(a, { status: "checked_in", visit_id: v.id, row_version: a.row_version + 1 });
    if (card) card.visit_id = v.id;
    // Appointment-prepay: money paid in advance (or the patient's credit) pays the fee line first.
    const draft = state.invoices.find((i) => i.visit_id === v.id && i.status === "draft");
    const fee = draft?.items[0]?.line_total_minor ?? 0;
    const source = fee > 0 ? [a, ...state.appointments.filter((x) => x.patient_id === patientId && x !== a
      && (x.money === "credit" || (x.money === "held" && x.status === "no_show")))]
      .find((x) => x && (x === a ? x.money === "held" : true) && (x.paid_minor ?? 0) >= fee) : undefined;
    if (draft && source) {
      draft.items = draft.items.slice(1);
      draft.total_minor -= fee;
      source.money = "used";
      v.prepaid = true;
    }
    if (a?.money === "held") a.money = "credit";
    const due = visitPayment(state, v).due_minor;
    if ((settle === "pay" || settle === "bill") && due > 0) {
      settleVisit(state, v, settle === "pay" ? "take_visit_payment" : "bill_visit_later", body);
      Object.assign(v, { gate_outcome: settle === "pay" ? "paid" : "invoiced", gate_at: new Date(nowMs()).toISOString() });
    } else if (settle === "emergency") {
      // Emergency, pay later: the bill waits under the patient's name; the patient goes straight to the doctor.
      if (due > 0) mockPayLater(state, v);
      Object.assign(v, { gate_outcome: due > 0 || !v.prepaid ? "pay_later" : "covered", gate_at: new Date(nowMs()).toISOString(),
        gate_reason: String(body.p_waive_reason).trim() });
    } else if (settle === "waive") {
      const refused = askWaiver(v, body.p_waive_reason, body.p_waive_approver);
      if (refused) {
        // The server rolls the whole check-in back.
        state.visits.splice(state.visits.indexOf(v), 1);
        state.invoices = state.invoices.filter((i) => i.visit_id !== v.id);
        if (a) Object.assign(a, { status: "booked", visit_id: null, row_version: a.row_version - 1 });
        if (card) card.visit_id = null;
        return { error: refused };
      }
    } else if (settle === "none") mockIssue(state, v);
    if (v.prepaid && visitPayment(state, v).due_minor === 0 && (settle === "pay" || settle === "none")) v.pay_choice = "paid";
    mockGateAuto(state, v);
    return { visit: v, data: { ...visitJson(state, v), flow: visitFlow(state, v), appointment_id: a?.id ?? null, line_number: v.line_number,
      pay_choice: v.pay_choice, service_label: v.service_label, stage: mockStage(v) } };
  };
  if (name === "arrive_visit") {
    const r = arrive(body);
    return "error" in r ? fail(r.error) : json(r.data);
  }
  if (["check_in_visit", "pay_visit", "undo_visit_check_in"].includes(name)) {
    // ADR 0019: payment is checked at check-in, all or nothing.
    const key = `${name}:${String(body.p_idempotency_key)}`;
    const again = state.visitAnswers?.[key];
    if (again) return json(again);
    const answer = (r: unknown) => { (state.visitAnswers ??= {})[key] = structuredClone(r); return json(r); };
    const log = (state.visitCheckIns ??= []);
    if (name === "undo_visit_check_in") {
      const v = state.visits.find((x) => x.id === body.p_visit_id);
      if (!v) return fail("NOT_FOUND");
      if (v.row_version !== body.p_row_version) return fail("CONFLICT");
      if (mockStage(v) !== "waiting") return fail("INVALID_TRANSITION");
      Object.assign(v, { status: "cancelled", row_version: v.row_version + 1 });
      for (const i of state.invoices.filter((x) => x.visit_id === v.id)) i.status = "void" as typeof i.status;
      for (const x of state.appointments.filter((x) => x.visit_id === v.id)) Object.assign(x, { status: "booked", visit_id: null, row_version: x.row_version + 1 });
      for (const x of walkIns.filter((x) => x.visit_id === v.id)) x.visit_id = null;
      for (const x of state.followUps.filter((x) => x.arrived_visit_id === v.id)) x.arrived_visit_id = null;
      log.push({ visit_id: v.id, action: "undo_check_in" });
      return answer({ visit_id: v.id });
    }
    if (name === "pay_visit") {
      if (!may("payment.record")) return fail("PERMISSION_DENIED");
      const v = state.visits.find((x) => x.id === body.p_visit_id);
      const p = body.p_payment as { amount_minor: number; method: string; provider: string | null; reference: string | null };
      if (!v) return fail("NOT_FOUND");
      if (v.waiver === "pending") return fail("WAIVER_PENDING");
      const owed = mockVisitUnpaid(state, v);
      if (owed === 0) return fail("NOTHING_TO_PAY");
      if (p.amount_minor !== owed) return fail("AMOUNT_CHANGED");
      for (const i of mockVisitBills(state, v)) i.billed_later_at = null;
      const paid = settleVisit(state, v, "take_visit_payment", { p_method: p.method, p_provider: p.provider, p_reference: p.reference });
      if ("error" in paid) return fail(paid.error);
      return answer({ ...visitJson(state, v), unpaid_minor: 0 });
    }
    const target = body.p_target as Record<string, unknown>;
    const settle = body.p_settle as Record<string, unknown> | null;
    const urgent = body.p_urgent === true || settle?.reason_code === "urgent";
    const saved = structuredClone({ visits: state.visits, invoices: state.invoices, appointments: state.appointments, walkIns, followUps: state.followUps, receipts: state.receipts });
    const back = () => { Object.assign(state, saved); };
    let walkIn = (target.walk_in_id as string | undefined) ?? null;
    if (target.follow_up_id) {
      const f = state.followUps.find((x) => x.id === target.follow_up_id);
      if (!f) return fail("NOT_FOUND");
      if (f.row_version !== target.row_version) return fail("CONFLICT");
      walkIn = `wi-${walkIns.length + 1}`;
      walkIns.push({ id: walkIn, patient_id: f.patient_id, created_at: new Date(nowMs()).toISOString(), visit_id: null, removed: false, follow_up_id: f.id });
    }
    const how = settle?.how as "paid" | "unpaid" | "free" | "invoiced" | undefined;
    if (how === "unpaid" && settle!.reason_code === "other" && String(settle!.note ?? "").trim().length < 3) return fail("REASON_REQUIRED");
    const noPrice = !target.patient_id && mockPriceMissing(state, "consultation");
    const direct = how === "free" && may("discount.approve");
    const r = arrive({ p_facility_id: body.p_facility_id, p_appointment_id: target.appointment_id ?? null, p_appointment_row_version: target.row_version ?? null,
      p_walk_in_id: walkIn, p_urgent: urgent, p_method: settle?.method, p_provider: settle?.provider, p_reference: settle?.reference,
      p_settle: direct ? "none" : how ? { paid: "pay", unpaid: "emergency", free: "waive", invoiced: "bill" }[how] : urgent && noPrice ? "emergency" : "none",
      p_payer_kind: settle?.payer_kind, p_payer_name: settle?.payer_name, p_due_on: settle?.due_on, p_waive_approver: settle?.approver_id,
      p_waive_reason: how === "unpaid" ? settle!.note ?? "Pay later" : how === "free" ? settle!.note : "Urgent" }, target.patient_id ? target : null);
    if ("error" in r) { back(); return fail(r.error); }
    const v = r.visit;
    v.priority = urgent ? "urgent" : "normal";
    if (direct) { mockWaive(state, v); Object.assign(v, { waiver: "approved", pay_choice: "waived", gate_outcome: "free", gate_reason: settle!.note }); }
    const unpaid = mockVisitUnpaid(state, v);
    if (!how && unpaid > 0) {
      back();
      return json({ code: "P0001", message: "PAYMENT_NOT_RECEIVED", details: JSON.stringify({ due_minor: unpaid, currency: state.org.default_currency }), hint: null }, 400);
    }
    const receipts = state.receipts.filter((x) => mockVisitBills(state, v).some((i) => i.id === x.invoice_id));
    if (how === "paid" && receipts.reduce((sum, x) => sum + x.total_minor, 0) !== settle!.amount_minor) { back(); return fail("AMOUNT_CHANGED"); }
    const reason = how === "unpaid" ? String(settle!.reason_code) : urgent && noPrice ? "urgent" : null;
    for (const i of mockVisitBills(state, v)) if (unpaid > 0) Object.assign(i, { unpaid_reason: reason, unpaid_note: settle?.note ?? null, approved_by: USER.fullName });
    log.push({ visit_id: v.id, action: "check_in", how: how ?? "settled", unpaid_minor: unpaid, reason_code: reason, note: (settle?.note as string | null) ?? null });
    return answer({ ...r.data, ...visitJson(state, v), stage: mockStage(v), gate_outcome: v.gate_outcome, unpaid_minor: unpaid, receipt_ids: receipts.map((x) => x.id),
      can_undo: !target.patient_id && !v.prepaid && ["pay_later", "covered"].includes(v.gate_outcome ?? "") });
  }
  // ── 03.08d: the payment gate, steps back, Close consultation, follow-ups and the backlogs (mirrors the server).
  const now = () => new Date(nowMs()).toISOString();
  const lab = (state.permissions ?? []);
  const labUnpaid = (o: MockState["labOrders"][number]) => o.items.filter((i) => i.status !== "cancelled" && ["draft", "to_pay"].includes(i.billing));
  if (name === "send_lab_to_payment") {
    const o = state.labOrders.find((x) => x.id === body.p_lab_order_id);
    if (!o) return fail("NOT_FOUND");
    if (!may("lab.specimen.manage", "lab.walk_in", "lab.payment.record") || (perms && !lab.includes("lab.worklist.read"))) return fail("PERMISSION_DENIED");
    if (o.row_version !== body.p_row_version) return fail("CONFLICT");
    if (mockLabBoardStage(o) !== "requested") return fail("INVALID_TRANSITION");
    Object.assign(o, { sent_to_payment_at: now(), row_version: o.row_version + 1 });
    const lv = state.visits.find((x) => x.id === o.visit_id)!;
    // Nothing to pay, or the consultation was billed or deferred to a payer: passes as covered.
    if (labUnpaid(o).length === 0 || (["invoiced", "pay_later"].includes(lv.gate_outcome ?? ""))) {
      for (const i of labUnpaid(o)) i.billing = "invoiced";
      o.gate_outcome = "covered";
    }
    return json({ lab_order_id: o.id, row_version: o.row_version, board_stage: mockLabBoardStage(o, state.oldLabCheckIn), gate_outcome: o.gate_outcome ?? null });
  }
  if (name === "record_payment_decision") {
    const o = body.p_lab_order_id ? state.labOrders.find((x) => x.id === body.p_lab_order_id) : null;
    const gv = o ? state.visits.find((x) => x.id === o.visit_id) : state.visits.find((x) => x.id === body.p_visit_id);
    if (!gv || (body.p_lab_order_id && !o)) return fail("NOT_FOUND");
    const outcome = String(body.p_outcome);
    const isLab = !!o;
    if (!["paid", "free", "invoiced", "pay_later"].includes(outcome)) return fail("INVALID_REQUEST");
    if (outcome === "paid" && !(may("payment.record") || (isLab && may("lab.payment.record")))) return fail("PERMISSION_DENIED");
    if (outcome === "invoiced" && !may("invoice.bill_later")) return fail("PERMISSION_DENIED");
    if (outcome === "pay_later" && !(desk || may("triage.record", "visit.close_clinical")
      || (isLab && may("lab.specimen.manage", "lab.walk_in", "lab.payment.record")))) return fail("PERMISSION_DENIED");
    const direct = may("discount.approve");
    if (outcome === "free" && !(direct || desk || (isLab && may("lab.specimen.manage", "lab.walk_in")))) return fail("PERMISSION_DENIED");
    if (isLab ? o!.gate_outcome !== null && o!.gate_outcome !== undefined : gv.gate_outcome !== null) return fail("ALREADY_DECIDED");
    if (!isLab && !["payment", "waiting"].includes(mockStage(gv))) return fail("INVALID_TRANSITION");
    if (isLab && !["requested", "payment"].includes(mockLabBoardStage(o!))) return fail("INVALID_TRANSITION");
    const reason = String(body.p_reason ?? "").trim();
    if (outcome === "pay_later" && (reason.length < 3 || reason.length > 300)) return fail("REASON_REQUIRED");
    if (outcome === "free" && (reason.length < 3 || reason.length > 300)) return fail("WAIVER_REASON_REQUIRED");
    if ((isLab ? o!.waiver : gv.waiver) === "pending") return fail("WAIVER_PENDING");
    if (isLab && !o!.sent_to_payment_at) o!.sent_to_payment_at = now();
    const due = isLab ? labUnpaid(o!).reduce((a, i) => a + (i.price_minor ?? 0), 0) : visitPayment(state, gv).due_minor;
    if (body.p_amount_minor !== null && body.p_amount_minor !== undefined && Number(body.p_amount_minor) !== due) return fail("AMOUNT_CHANGED");
    let result = outcome;
    const receiptIds: string[] = [];
    if (due === 0) result = outcome === "pay_later" && !gv.prepaid ? "pay_later" : "covered";
    else if (outcome === "paid") {
      if (body.p_method === "mobile_money" && !body.p_reference) return fail("REFERENCE_REQUIRED");
      if (isLab) {
        for (const i of labUnpaid(o!)) i.billing = "paid";
        const r = { id: `r-${state.receipts.length + 1}`, receipt_number: `${state.facility.code}-REC-2026-${String(state.receipts.length + 1).padStart(6, "0")}`,
          invoice_id: `inv-lab-${o!.id}`, total_minor: due, received_at: now(),
          parts: [{ method: String(body.p_method), provider: (body.p_provider as string | null) ?? null, reference: (body.p_reference as string | null) ?? null, amount_minor: due }],
          invoice_after: null as unknown as ReturnType<typeof invoiceJson> };
        state.receipts.push(r as (typeof state.receipts)[number]);
        receiptIds.push(r.id);
      } else {
        const done = settleVisit(state, gv, "take_visit_payment", body);
        if ("error" in done) return fail(done.error);
        for (const x of (done.data as { receipts: { receipt_id: string }[] }).receipts) receiptIds.push(x.receipt_id);
        gv.pay_choice = "paid";
      }
    } else if (outcome === "invoiced" || outcome === "pay_later") {
      const args = outcome === "pay_later" ? { ...body, p_payer_kind: "patient", p_payer_name: null, p_due_on: null } : body;
      if (!["patient", "insurer", "employer", "family"].includes(String(args.p_payer_kind))) return fail("INVALID_PAYER");
      if (args.p_payer_kind !== "patient" && String(args.p_payer_name ?? "").trim().length < 2) return fail("PAYER_NAME_REQUIRED");
      if (isLab) for (const i of labUnpaid(o!)) i.billing = "invoiced";
      else if (outcome === "pay_later") { mockPayLater(state, gv); gv.pay_choice = "invoiced"; }
      else {
        const done = settleVisit(state, gv, "bill_visit_later", args);
        if ("error" in done) return fail(done.error);
        gv.pay_choice = "invoiced";
      }
    } else if (direct) {
      if (isLab) { for (const i of labUnpaid(o!)) i.billing = "waived"; o!.waiver = "approved"; }
      else { mockWaive(state, gv); gv.waiver = "approved"; gv.pay_choice = "waived"; }
    } else {
      if (!body.p_approver) return fail("WAIVER_APPROVER_REQUIRED");
      if (body.p_approver === USER.id) return fail("SELF_APPROVAL");
      if (!approvers.some((x) => x.user_id === body.p_approver)) return fail("NOT_AN_APPROVER");
      if (isLab) { o!.waiver = "pending"; o!.row_version += 1; }
      else Object.assign(gv, { waiver: "pending", waiver_reason: reason, waiver_approver: String(body.p_approver), pay_choice: "waived",
        row_version: gv.row_version + 1 });
      return json({ outcome: null, requested: "free", waiver_id: `w-${gv.id}`, status: "pending", amount_minor: due,
        visit_id: gv.id, row_version: gv.row_version, stage: mockStage(gv), lab_order_id: o?.id ?? null,
        lab_row_version: o?.row_version ?? null, board_stage: o ? mockLabBoardStage(o) : null });
    }
    if (isLab) Object.assign(o!, { gate_outcome: result, row_version: o!.row_version + 1 });
    else Object.assign(gv, { gate_outcome: result, gate_at: now(), gate_reason: reason || null, row_version: gv.row_version + 1 });
    return json({ outcome: result, amount_minor: due, currency: state.org.default_currency, receipt_ids: receiptIds,
      visit_id: gv.id, row_version: gv.row_version, stage: mockStage(gv), pay_choice: gv.pay_choice ?? null,
      lab_order_id: o?.id ?? null, lab_row_version: o?.row_version ?? null, board_stage: o ? mockLabBoardStage(o) : null });
  }
  if (name === "step_back") {
    const reason = String(body.p_reason ?? "").trim();
    if (reason.length < 3 || reason.length > 300) return fail("REASON_REQUIRED");
    if (body.p_lab_order_id) {
      const o = state.labOrders.find((x) => x.id === body.p_lab_order_id);
      if (!o) return fail("NOT_FOUND");
      if (!may("lab.specimen.manage", "lab.result.enter")) return fail("PERMISSION_DENIED");
      if (o.row_version !== body.p_row_version) return fail("CONFLICT");
      const st = mockLabBoardStage(o);
      if (st !== "enter_result") return fail("INVALID_TRANSITION");
      for (const i of o.items.filter((x) => x.status === "collected")) Object.assign(i, { status: "requested", specimen_id: null, specimen_number: null });
      o.row_version += 1;
      return json({ lab_order_id: o.id, row_version: o.row_version, board_stage: mockLabBoardStage(o) });
    }
    const sv = state.visits.find((x) => x.id === body.p_visit_id);
    if (!sv) return fail("NOT_FOUND");
    if (!may("queue.manage", "visit.close_clinical")) return fail("PERMISSION_DENIED");
    if (sv.row_version !== body.p_row_version) return fail("CONFLICT");
    const from = mockStage(sv);
    if (from === "with_doctor") {
      Object.assign(sv, { status: "checked_in", waiting_for: "doctor", with_membership_id: null, with_name: null });
    } else if (from === "done" && sv.status === "clinically_closed" && isToday(sv)) {
      Object.assign(sv, { status: "in_care", waiting_for: "doctor", left_queue_at: null, left_reason: null, closed_at: null, outcome: null,
        with_membership_id: sv.closed_by_membership ?? "m-owner", with_name: memberName(state, sv.closed_by_membership ?? "m-owner") });
    } else return fail("INVALID_TRANSITION");
    sv.row_version += 1;
    (state.visitMoves ??= []).push({ visit_id: sv.id, at: now(), from, to: mockStage(sv), via: "menu", by: USER.fullName });
    return json({ ...visitJson(state, sv), stage: mockStage(sv) });
  }
  if (name === "close_consultation" || name === "finish_consultation") {
    const cv = state.visits.find((x) => x.id === body.p_visit_id);
    if (!cv) return fail("NOT_FOUND");
    if (!may("visit.close_clinical")) return fail("PERMISSION_DENIED");
    if (cv.row_version !== body.p_row_version) return fail("CONFLICT");
    if (mockStage(cv) !== "with_doctor") return fail("INVALID_TRANSITION");
    const askLab = body.p_lab as { test_ids?: string[]; urgent?: boolean; clinical_info?: string | null } | null;
    const fu = body.p_follow_up as { on?: string | null; at?: string | null; membership_id?: string | null; note?: string | null;
      lab_results_needed?: boolean } | null;
    if (askLab && !(askLab.test_ids ?? []).length) return fail("INVALID_TESTS");
    const asked = state.labOrders.filter((o) => o.visit_id === cv.id && mockLabBoardStage(o) !== "cancelled").at(-1);
    if (fu?.lab_results_needed && !askLab && !asked) return fail("LAB_ORDER_REQUIRED");
    if (fu?.on && fu.on < today) return fail("INVALID_FOLLOW_UP_DATE");
    const t = now();
    Object.assign(cv, { status: "clinically_closed", outcome: String(body.p_outcome ?? "home"), closed_at: t, closed_by_me: true,
      closed_by_membership: cv.with_membership_id ?? "m-owner", with_membership_id: null, with_name: null, left_queue_at: t,
      left_reason: "finished", row_version: cv.row_version + 1 });
    let order: MockState["labOrders"][number] | null = null;
    if (askLab) {
      const n = state.labOrders.length + 1;
      order = { id: `lo-${n}`, order_number: `KIN-LAB-2026-${String(n).padStart(6, "0")}`, visit_id: cv.id, source: "consultation",
        urgent: !!askLab.urgent, clinical_info: askLab.clinical_info ?? null, prescriber: null, requested_by_me: true, created_at: t,
        row_version: 1, gate_outcome: null, sent_to_payment_at: null,
        items: (askLab.test_ids ?? []).map((id, i) => {
          const lt = state.labTests.find((x) => x.id === id)!;
          const price = state.services.find((x) => x.id === lt.service_id)?.prices[0]?.amount_minor ?? null;
          return { id: `li-${n}-${i + 1}`, test_id: lt.id, test_name: lt.name, note: null, status: "requested", price_minor: price,
            billing: price === null ? "no_price" : "draft", cancel_reason: null, row_version: 1, specimen_id: null, specimen_number: null,
            result_flag: null, result_version: 0, validated_version: 0 };
        }) };
      state.labOrders.push(order);
      mockLabRequested(state, order);
    }
    let followUp = null;
    if (fu) {
      const member = fu.membership_id ?? cv.closed_by_membership ?? null;
      const f: MockState["followUps"][number] = { id: `fu-${state.followUps.length + 1}`, visit_id: cv.id, patient_id: cv.patient_id,
        membership_id: member, due_on: fu.at ? localDate(fu.at) : fu.on ?? null, note: fu.note ?? null, appointment_id: null,
        close_reason: null, row_version: 1, lab_results_needed: !!fu.lab_results_needed, lab_order_id: fu.lab_results_needed ? (order ?? asked)!.id : null };
      if (fu.at) {
        const ap = { id: `a-fu-${state.appointments.length + 1}`, patient_id: cv.patient_id, membership_id: member!, starts_at: fu.at,
          ends_at: new Date(new Date(fu.at).getTime() + 20 * 60_000).toISOString(), appointment_type: "follow_up", note: f.note,
          status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 };
        state.appointments.push(ap as (typeof state.appointments)[number]);
        f.appointment_id = ap.id;
      }
      state.followUps.push(f);
      followUp = followUpJson(state, f);
    }
    return json({ ...visitJson(state, cv), stage: "done", lab_order_id: order?.id ?? null, follow_up: followUp });
  }
  if (name === "schedule_follow_up" || name === "add_follow_up_card") {
    const f = state.followUps.find((x) => x.id === body.p_follow_up_id);
    if (!f) return fail("NOT_FOUND");
    if (f.row_version !== body.p_row_version) return fail("CONFLICT");
    if (f.close_reason || f.arrived_visit_id) return fail("FOLLOW_UP_CLOSED");
    if (name === "add_follow_up_card") {
      if (!desk) return fail("PERMISSION_DENIED");
      if (f.due_on !== today || f.appointment_id) return fail("NOT_TODAY");
      if (isOpen(f.patient_id) || walkIns.some((c) => c.follow_up_id === f.id && !c.removed && !c.visit_id)) return fail("ALREADY_ON_BOARD");
      const c = { id: `wi-${walkIns.length + 1}`, patient_id: f.patient_id, created_at: now(), visit_id: null, removed: false,
        follow_up_id: f.id, membership_id: f.membership_id };
      walkIns.push(c);
      return json({ walk_in_id: c.id, row_version: 1 });
    }
    if (!may("appointment.manage", "visit.close_clinical")) return fail("PERMISSION_DENIED");
    const on = (body.p_on as string | null) ?? null;
    const at = (body.p_at as string | null) ?? null;
    if (!on && !at) return fail("INVALID_REQUEST");
    if ((on ?? localDate(at!)) < today) return fail("INVALID_FOLLOW_UP_DATE");
    f.due_on = at ? localDate(at) : on;
    if (body.p_membership_id) f.membership_id = String(body.p_membership_id);
    if (at) {
      const ap = { id: `a-fu-${state.appointments.length + 1}`, patient_id: f.patient_id, membership_id: f.membership_id!, starts_at: at,
        ends_at: new Date(new Date(at).getTime() + 20 * 60_000).toISOString(), appointment_type: "follow_up", note: f.note,
        status: "booked", cancel_reason: null, visit_id: null, reschedule_count: 0, row_version: 1 };
      state.appointments.push(ap as (typeof state.appointments)[number]);
      f.appointment_id = ap.id;
    }
    f.row_version += 1;
    return json(followUpJson(state, f));
  }
  if (name === "list_backlog") {
    const board = String(body.p_board);
    if (!["consultation", "follow_up", "lab"].includes(board)) return fail("INVALID_REQUEST");
    const items: Record<string, unknown>[] = [];
    const dueToday: Record<string, unknown>[] = [];
    if (board === "lab") {
      if (perms && !perms.includes("lab.worklist.read")) return fail("PERMISSION_DENIED");
      for (const o of state.labOrders.filter((x) => mockLabBoardStage(x) === "requested")) {
        const day = localDate(o.created_at);
        if (day === today) continue;
        items.push({ kind: "lab_order", id: o.id, row_version: o.row_version, day, overdue: day < today, order_number: o.order_number, service_label: mockLabel(state.visits.find((x) => x.id === o.visit_id)!),
          urgent: o.urgent, created_at: o.created_at, items: o.items, ...person(state.visits.find((x) => x.id === o.visit_id)!.patient_id) });
      }
    } else {
      if (!may("appointment.read", "appointment.manage", "visit.checkin", "visit.close_clinical")) return fail("PERMISSION_DENIED");
      for (const a of state.appointments.filter((x) => x.status === "booked" && localDate(x.starts_at) > today
        && (board === "follow_up") === (x.appointment_type === "follow_up"))) {
        const f = state.followUps.find((x) => x.appointment_id === a.id);
        if (f) continue;
        items.push({ kind: "appointment", id: a.id, row_version: a.row_version, day: localDate(a.starts_at), overdue: false,
          starts_at: a.starts_at, doctor_name: doctorName(a.membership_id), ...person(a.patient_id) });
      }
      if (board === "follow_up") {
        for (const f of state.followUps.filter((x) => !x.close_reason && !x.arrived_visit_id)) {
          const a = state.appointments.find((x) => x.id === f.appointment_id);
          if (a && a.status !== "booked") continue;
          const day = a ? localDate(a.starts_at) : f.due_on;
          const row = { kind: "follow_up", ...followUpJson(state, f), day, overdue: !!day && day < today, ...person(f.patient_id) };
          if (day === today && !a) dueToday.push(row);
          else if (day !== today) items.push(row);
        }
      }
    }
    items.sort((x, y) => String(x.day ?? "").localeCompare(String(y.day ?? "")));
    return json({ board, today, items, due_today: dueToday });
  }
  const v = state.visits.find((x) => x.id === body.p_visit_id);
  if (!v) return fail("NOT_FOUND");
  if (name === "settle_visit") {
    if (!desk) return fail("PERMISSION_DENIED");
    if (body.p_settle === "bill") {
      const done = settleVisit(state, v, "bill_visit_later", body);
      if ("error" in done) return fail(done.error);
      v.pay_choice = "invoiced";
    } else return fail("INVALID_REQUEST");
    v.row_version += 1;
    return json({ ...visitJson(state, v), flow: visitFlow(state, v), pay_choice: v.pay_choice });
  }
  if (name === "request_visit_waiver") {
    if (!desk) return fail("PERMISSION_DENIED");
    const refused = askWaiver(v, body.p_reason, body.p_approver);
    if (refused) return fail(refused);
    return json({ waiver_id: `w-${v.id}`, status: "pending", pay_choice: "waived" });
  }
  // Queue moves (03.08b-queue-moves.md): Move back / Move to… / a drop; the history of moves.
  if (name === "list_visit_moves") {
    if (!v) return fail("NOT_FOUND");
    return json((state.visitMoves ?? []).filter((m) => m.visit_id === v.id).map(({ visit_id: _id, ...m }) => (void _id, m)));
  }
  if (name === "close_earlier_visit") {
    if (!may("queue.manage", "visit.assign")) return fail("PERMISSION_DENIED");
    if (body.p_row_version !== v.row_version) return fail("CONFLICT");
    if (!stillOpen(v)) return fail("VISIT_DONE");
    if (isToday(v)) return fail("NOT_EARLIER");
    const before = ["checked_in", "waiting"].includes(mockColumn(v));
    if (!before) mockIssue(state, v);
    Object.assign(v, before ? { status: "cancelled", left_reason: "left_before_seen" }
      : { status: "clinically_closed", outcome: v.outcome ?? "left_open", left_reason: "finished", with_membership_id: null },
      { left_queue_at: new Date(nowMs()).toISOString(), row_version: v.row_version + 1 });
    return json({ ...visitJson(state, v), column: "done" });
  }
  if (name === "move_visit_to") {
    if (!v) return fail("NOT_FOUND");
    if (body.p_row_version !== v.row_version) return fail("CONFLICT");
    const from = mockColumn(v);
    const to = String(body.p_to);
    if (from === "done") return fail("VISIT_DONE");
    if (mockStage(v) === "payment") return fail("PAYMENT_REQUIRED");
    if (to === "booked") return fail("ALREADY_CHECKED_IN_VISIT");
    if (!["checked_in", "waiting", "with_doctor"].includes(to)) return fail("INVALID_TRANSITION");
    if ((v.service ?? "consultation") !== "consultation") return fail("NOT_A_CONSULTATION");
    let target: string | null = null;
    if (to === "with_doctor") {
      target = (body.p_doctor_membership_id as string | null) ?? v.closed_by_membership ?? v.doctor_membership_id
        ?? (may("visit.close_clinical") ? "m-owner" : v.assigned_membership_id);
      if (!target) return fail("DOCTOR_REQUIRED");
      const busy = state.visits.find((x) => x.id !== v.id && x.status === "in_care" && x.waiting_for === "doctor" && x.with_membership_id === target);
      if (busy) {
        const p = state.patients.find((x) => x.id === busy.patient_id);
        return json({ code: "P0001", message: "DOCTOR_BUSY", hint: null,
          details: JSON.stringify({ doctor: memberName(state, target), ticket: mockLabel(busy), patient: p ? `${p.family_name} ${p.given_names}` : null }) }, 400);
      }
    }
    Object.assign(v, { status: to === "with_doctor" ? "in_care" : "checked_in", waiting_for: to === "checked_in" ? "triage" : "doctor",
      with_membership_id: target, with_name: target ? memberName(state, target) : null,
      assigned_membership_id: v.assigned_membership_id ?? v.with_membership_id ?? null,
      called_at: to === "with_doctor" ? new Date(nowMs()).toISOString() : v.called_at, closed_at: null, outcome: null,
      next_stop: from === "after" ? null : v.next_stop, row_version: v.row_version + 1 });
    mockMoved(state, v, from, String(body.p_via));
    return json({ ...visitJson(state, v), column: to, flow: visitFlow(state, v) });
  }
  if (name === "start_visit") {
    // Queue board buttons: the desk, the nurse or the doctor sends the patient to the doctor.
    if (!(may("visit.close_clinical") || may("triage.record") || may("visit.checkin") || may("payment.record")
      || may("invoice.bill_later"))) return fail("PERMISSION_DENIED");
    state.rpcCalls.push({ name, body: { ...body, has_vitals: visitFlow(state, v).has_vitals } });
    if (body.p_row_version !== v.row_version) return fail("CONFLICT");
    if (v.status !== "checked_in" || !["triage", "doctor"].includes(v.waiting_for)) return fail("INVALID_TRANSITION");
    if (mockStage(v) === "payment") return fail("PAYMENT_REQUIRED");
    // The doctor named, else the caller when a doctor, else the visit's doctor; none → DOCTOR_REQUIRED.
    const target = (body.p_doctor_membership_id as string | null) ?? (may("visit.close_clinical") ? "m-owner" : v.assigned_membership_id);
    if (!target) return fail("DOCTOR_REQUIRED");
    if (state.visits.some((x) => x.id !== v.id && x.status === "in_care" && x.waiting_for === "doctor" && x.with_membership_id === target)) {
      return fail("DOCTOR_BUSY");
    }
    const fromColumn = mockColumn(v);
    Object.assign(v, { status: "in_care", waiting_for: "doctor", called_at: new Date(nowMs()).toISOString(), with_membership_id: target,
      with_name: memberName(state, target), row_version: v.row_version + 1 });
    mockMoved(state, v, fromColumn, "button");
    return json({ ...visitJson(state, v), flow: visitFlow(state, v) });
  }
  if (name === "patient_left") {
    if (!(desk || may("queue.manage", "visit.assign"))) return fail("PERMISSION_DENIED");
    const reason = String(body.p_reason ?? "");
    if (!["left_before_seen", "finished", "referred"].includes(reason)) return fail("INVALID_REQUEST");
    if (body.p_row_version !== v.row_version) return fail("CONFLICT");
    const now = new Date(nowMs()).toISOString();
    if (reason === "left_before_seen") {
      if (v.status !== "checked_in") return fail("INVALID_TRANSITION");
      // A cancelled visit keeps no left_queue_at (the Done column reads left_reason).
      Object.assign(v, { status: "cancelled", left_reason: reason, next_stop: null, row_version: v.row_version + 1 });
    } else {
      if (v.status !== "clinically_closed" || v.left_queue_at) return fail("INVALID_TRANSITION");
      mockIssue(state, v);
      Object.assign(v, { left_reason: reason, left_queue_at: now, next_stop: null, after_lab: false, after_pharmacy: false,
        row_version: v.row_version + 1 });
    }
    return json({ ...visitJson(state, v), left_reason: v.left_reason, left_queue_at: v.left_queue_at ?? null });
  }
  return fail("NOT_FOUND");
}

/** Free: the visit's fee is waived (a draft discounted to 0 and issued paid; an issued bill with nothing paid voided). */
function mockWaive(state: MockState, v: MockState["visits"][number]): number {
  const open = state.invoices.filter((i) => i.visit_id === v.id && ["draft", "issued", "partially_paid"].includes(i.status)
    && i.total_minor > i.paid_minor);
  for (const i of open) {
    if (i.status === "draft") Object.assign(i, { discount_minor: i.total_minor, discount_reason: "Free visit", total_minor: 0, status: "paid",
      issued_at: new Date(nowMs()).toISOString() });
    else Object.assign(i, { status: "void", voided_at: new Date(nowMs()).toISOString(), void_reason: "Free visit" });
    i.row_version += 1;
  }
  return open.length;
}

/** Emergency, pay later (03.08d): the open bills are issued and wait under the patient's name; no permission to invoice needed. */
function mockPayLater(state: MockState, v: MockState["visits"][number]) {
  mockIssue(state, v);
  for (const i of state.invoices.filter((x) => x.visit_id === v.id && ["issued", "partially_paid"].includes(x.status) && !x.billed_later_at)) {
    Object.assign(i, { billed_later_at: new Date(nowMs()).toISOString(), payer_kind: "patient", payer_name: null, due_on: null,
      row_version: i.row_version + 1 });
  }
}

/** Unpaid: the visit's drafts are issued, a debt in Finance → Unpaid. */
function mockIssue(state: MockState, v: MockState["visits"][number]) {
  for (const i of state.invoices.filter((x) => x.visit_id === v.id && x.status === "draft" && x.total_minor > 0)) {
    i.invoice_number = `${state.facility.code}-INV-2026-${String(state.invoices.filter((x) => x.invoice_number).length + 1).padStart(6, "0")}`;
    Object.assign(i, { status: "issued", issued_at: new Date(nowMs()).toISOString(), row_version: i.row_version + 1 });
  }
}

function invoiceJson(state: MockState, i: MockState["invoices"][number]) {
  return { ...i, items: [...i.items], currency: state.org.default_currency,
    due_minor: i.status === "draft" || i.status === "void" ? 0 : i.total_minor - i.paid_minor,
    subtotal_minor: i.total_minor + (i.discount_minor ?? 0) + (i.credited_minor ?? 0), discount_minor: i.discount_minor ?? 0, discount_reason: i.discount_reason ?? null,
    credited_minor: i.credited_minor ?? 0,
    credits: (i.credits ?? []).map((c) => {
      const asks = state.adjustments.filter((a) => a.credit_id === c.id);
      return { ...c, state: c.refund_due_minor === 0 ? "credited" : asks.some((a) => a.status === "approved") ? "refunded"
        : asks.some((a) => a.status === "pending") ? "refund_asked" : "refund_due" };
    }),
    refunded_minor: i.refunded_minor ?? 0, voided_at: i.voided_at ?? null, void_reason: i.void_reason ?? null,
    adjustments: state.adjustments.filter((a) => a.invoice_id === i.id).map((a) => adjustmentJson(state, a)),
    issued_by: i.issued_at ? "Aline Mbarga" : null };
}

function adjustmentJson(state: MockState, a: MockState["adjustments"][number]) {
  return { ...a, receipt_number: state.receipts.find((r) => r.id === a.receipt_id)?.receipt_number ?? null };
}

/** 07.05-07.08: cash registers. */
function cashSessionRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const sessions = (state.cashSessions ??= []);
  const perms = state.permissions ?? [];
  const oversee = perms.includes("cash_session.reconcile") || perms.includes("finance.reports.read");
  const json = (r: Route, data: unknown, status = 200) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
  const view = (s: MockCashSession, full: boolean) => {
    const closed = s.status !== "open";
    const expected = closed || full ? (closed ? s.opening_float_minor + s.cash_in_minor - s.cash_out_minor : s.live_expected_minor) : null;
    return { ...s, facility_id: state.facility.id, site_name: state.facility.name, timezone: state.facility.timezone,
      currency: state.org.default_currency, open_note: s.open_note ?? null, closed_at: s.closed_at ?? null,
      counted_minor: s.counted_minor ?? null, close_note: s.close_note ?? null, reconciled_at: s.reconciled_at ?? null,
      reconciled_by_name: s.reconciled_by_name ?? null, reconcile_note: s.reconcile_note ?? null,
      cash_in_minor: closed || full ? s.cash_in_minor : null, cash_out_minor: closed || full ? s.cash_out_minor : null,
      expected_minor: expected, difference_minor: closed ? (s.counted_minor ?? 0) - expected! : null,
      other_methods: closed || full ? (s.other_methods ?? {}) : null };
  };
  const detail = (s: MockCashSession) => {
    const full = oversee || s.status !== "open";
    return { ...view(s, full), can_reconcile: s.status === "closed" && !s.mine && perms.includes("cash_session.reconcile"),
      receipt_list: full ? (s.receipt_list ?? []) : null, refund_list: full ? [] : null };
  };
  const find = () => sessions.find((x) => x.id === body.p_session_id);
  if (name === "open_cash_session") {
    if (sessions.some((x) => x.mine && x.status === "open")) return fail("SESSION_ALREADY_OPEN");
    const s: MockCashSession = { id: `cs-${sessions.length + 1}`, cashier_name: "Aline Mbarga", mine: true, status: "open",
      opening_float_minor: Number(body.p_opening_float_minor), opened_at: new Date(nowMs()).toISOString(), open_note: (body.p_note as string) ?? null,
      row_version: 1, receipts: 0, cash_in_minor: 0, cash_out_minor: 0, live_expected_minor: Number(body.p_opening_float_minor) };
    sessions.unshift(s);
    return json(route, view(s, false));
  }
  if (name === "get_my_cash_session") {
    const open = sessions.find((x) => x.mine && x.status === "open");
    const last = sessions.filter((x) => x.mine && x.status !== "open").sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)))[0];
    return json(route, { open: open ? view(open, false) : null, last: last ? view(last, true) : null });
  }
  if (name === "close_cash_session") {
    const s = find();
    if (!s || !s.mine) return fail("NOT_FOUND");
    if (s.status !== "open") return fail("INVALID_TRANSITION");
    const counted = Number(body.p_counted_minor);
    const note = typeof body.p_note === "string" ? body.p_note.trim() : "";
    if (counted !== s.live_expected_minor && note.length < 3) return fail("REASON_REQUIRED");
    s.cash_out_minor = s.opening_float_minor + s.cash_in_minor - s.live_expected_minor;
    Object.assign(s, { status: "closed", closed_at: new Date(nowMs()).toISOString(), counted_minor: counted, close_note: note || null,
      row_version: s.row_version + 1 });
    return json(route, view(s, true));
  }
  if (name === "list_cash_sessions") {
    return json(route, { currency: state.org.default_currency, sessions: sessions.filter((x) => oversee || x.mine).map((x) => view(x, oversee)) });
  }
  if (name === "get_cash_session") {
    const s = find();
    if (!s || (!oversee && !s.mine)) return fail("NOT_FOUND");
    return json(route, detail(s));
  }
  if (name === "reconcile_cash_session") {
    const s = find();
    if (!s) return fail("NOT_FOUND");
    if (s.mine) return fail("SELF_APPROVAL");
    if (s.status !== "closed") return fail("INVALID_TRANSITION");
    const note = typeof body.p_note === "string" ? body.p_note.trim() : "";
    if (view(s, true).difference_minor !== 0 && note.length < 3) return fail("REASON_REQUIRED");
    Object.assign(s, { status: "reconciled", reconciled_at: new Date(nowMs()).toISOString(), reconciled_by_name: "Aline Mbarga",
      reconcile_note: note || null, row_version: s.row_version + 1 });
    return json(route, detail(s));
  }
  // cash_discrepancies
  if (!oversee) return fail("PERMISSION_DENIED");
  const closed = sessions.filter((x) => x.status !== "open").map((x) => view(x, true));
  const names = [...new Set(closed.map((x) => x.cashier_name))].sort();
  return json(route, { currency: state.org.default_currency,
    cashiers: names.map((n) => {
      const mine = closed.filter((x) => x.cashier_name === n);
      return { cashier_name: n, sessions: mine.length, with_difference: mine.filter((x) => x.difference_minor !== 0).length,
        short_minor: mine.reduce((a, x) => a + Math.max(0, -(x.difference_minor ?? 0)), 0),
        over_minor: mine.reduce((a, x) => a + Math.max(0, x.difference_minor ?? 0), 0),
        to_check: mine.filter((x) => x.status === "closed").length };
    }),
    differences: closed.filter((x) => x.difference_minor !== 0),
    left_open: sessions.filter((x) => x.status === "open" && nowMs() - Date.parse(x.opened_at) > 24 * 3600_000).map((x) => view(x, true)),
    outside: state.cashOutside ?? [] });
}

/** 07.01-07.04: expense categories, expenses, the transaction register. */
function expenseRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (r: Route, data: unknown, status = 200) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions ?? [];
  const cats = (state.expenseCategories ??= []);
  const list = (state.expenses ??= []);
  const view = (e: Record<string, unknown>) => ({ ...e,
    can_decide: e.status === "pending" && !e.mine && perms.includes("expense.approve"),
    can_pay: e.status === "approved" && perms.includes("expense.create"),
    can_cancel: e.status === "pending" && e.mine });
  const find = () => list.find((e) => e.id === body.p_expense_id);
  const now = new Date(nowMs()).toISOString();
  if (name === "list_expense_categories") return json(route, cats);
  if (name === "save_expense_category") {
    const n = String(body.p_name).trim();
    if (cats.some((c) => c.name.toLowerCase() === n.toLowerCase() && c.id !== body.p_category_id)) return fail("CATEGORY_TAKEN");
    let c = cats.find((x) => x.id === body.p_category_id);
    if (c) Object.assign(c, { name: n, archived: Boolean(body.p_archived), row_version: c.row_version + 1 });
    else cats.push(c = { id: `cat-${cats.length + 1}`, name: n, archived: false, row_version: 1 });
    return json(route, c);
  }
  if (name === "add_expense_receipt") {
    const e = find();
    if (!e) return fail("NOT_FOUND");
    e.has_receipt = true;
    return json(route, view(e));
  }
  if (name === "open_expense_receipt") return json(route, { storage_path: `org/org-1/expenses/${String(body.p_expense_id)}/r-1.jpg` });
  if (name === "record_expense" && state.oldHome) {
    return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
  }
  if (name === "create_expense" || name === "record_expense") {
    const e = { id: `ex-${list.length + 1}`, expense_number: `ESP-EXP-2026-${String(list.length + 1).padStart(6, "0")}`,
      facility_id: state.facility.id, site_name: state.facility.name, timezone: state.facility.timezone, category_id: body.p_category_id,
      category_name: cats.find((c) => c.id === body.p_category_id)?.name, description: body.p_description, amount_minor: body.p_amount_minor,
      currency: state.org.default_currency, spent_on: body.p_spent_on ?? now.slice(0, 10), payee: body.p_payee ?? null, status: "pending", mine: true,
      ...(state.oldHome ? {} : { paid_from: body.p_paid_from ?? null, has_receipt: false }),
      requested_by_name: "Aline Mbarga", requested_at: now, decided_by_name: null, decided_at: null, decision_note: null,
      paid_by_name: null, paid_at: null, method: null, provider: null, reference: null, in_register: false, row_version: 1 };
    list.unshift(e);
    return json(route, view(e));
  }
  if (name === "decide_expense") {
    const e = find();
    if (!e) return fail("NOT_FOUND");
    if (e.mine) return fail("SELF_APPROVAL");
    if (!body.p_approve && String(body.p_note ?? "").trim().length < 3) return fail("REASON_REQUIRED");
    Object.assign(e, { status: body.p_approve ? "approved" : "rejected", decided_by_name: "Aline Mbarga", decided_at: now,
      decision_note: body.p_note ?? null, row_version: Number(e.row_version) + 1 });
    return json(route, view(e));
  }
  if (name === "cancel_expense") {
    const e = find();
    if (!e) return fail("NOT_FOUND");
    Object.assign(e, { status: "cancelled", row_version: Number(e.row_version) + 1 });
    return json(route, view(e));
  }
  if (name === "pay_expense") {
    const e = find();
    if (!e) return fail("NOT_FOUND");
    if (body.p_method === "mobile_money" && !body.p_reference) return fail("REFERENCE_REQUIRED");
    Object.assign(e, { status: "paid", paid_by_name: "Aline Mbarga", paid_at: now, method: body.p_method, provider: body.p_provider,
      reference: body.p_reference, in_register: body.p_method === "cash", row_version: Number(e.row_version) + 1 });
    return json(route, view(e));
  }
  if (name === "list_expenses") return json(route, { currency: state.org.default_currency, expenses: list.map(view) });
  if (!perms.includes("finance.reports.read")) return fail("PERMISSION_DENIED");
  return json(route, state.register ?? { currency: state.org.default_currency, count: 0, entries: [], totals: {} });
}

function payablesRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (r: Route, data: unknown, status = 200) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions ?? [];
  const suppliers = (state.suppliers ??= []);
  const bills = (state.supplierBills ??= []);
  const view = (b: Record<string, unknown>) => ({ ...b, due_minor: Number(b.amount_minor) - Number(b.paid_minor),
    can_decide: b.status === "pending" && !b.mine && perms.includes("expense.approve"),
    can_pay: (b.status === "approved" || b.status === "partially_paid") && perms.includes("expense.create"),
    can_cancel: b.status === "pending" && b.mine });
  const find = () => bills.find((b) => b.id === body.p_bill_id);
  const now = new Date(nowMs()).toISOString();
  if (name === "list_suppliers") return json(route, suppliers);
  if (name === "save_supplier") {
    const n = String(body.p_name).trim();
    if (suppliers.some((x) => x.name.toLowerCase() === n.toLowerCase() && x.id !== body.p_supplier_id)) return fail("SUPPLIER_TAKEN");
    let x = suppliers.find((y) => y.id === body.p_supplier_id);
    if (x) Object.assign(x, { name: n, archived: Boolean(body.p_archived), row_version: x.row_version + 1 });
    else suppliers.push(x = { id: `sup-${suppliers.length + 1}`, name: n, phone: (body.p_phone as string | null) ?? null, note: null,
      archived: false, row_version: 1 });
    return json(route, x);
  }
  if (name === "create_supplier_bill") {
    const b = { id: `bil-${bills.length + 1}`, bill_number: `ESP-BIL-2026-${String(bills.length + 1).padStart(6, "0")}`,
      facility_id: state.facility.id, site_name: state.facility.name, timezone: state.facility.timezone, supplier_id: body.p_supplier_id,
      supplier_name: suppliers.find((x) => x.id === body.p_supplier_id)?.name, supplier_reference: body.p_supplier_reference,
      category_id: body.p_category_id, category_name: state.expenseCategories?.find((c) => c.id === body.p_category_id)?.name,
      description: body.p_description, amount_minor: body.p_amount_minor, paid_minor: 0, currency: state.org.default_currency,
      bill_date: body.p_bill_date, due_date: body.p_due_date, status: "pending", mine: true, requested_by_name: "Aline Mbarga",
      requested_at: now, decided_by_name: null, decided_at: null, decision_note: null, row_version: 1, payments: [] };
    bills.unshift(b);
    return json(route, view(b));
  }
  if (name === "decide_supplier_bill") {
    const b = find();
    if (!b) return fail("NOT_FOUND");
    if (b.mine) return fail("SELF_APPROVAL");
    if (!body.p_approve && String(body.p_note ?? "").trim().length < 3) return fail("REASON_REQUIRED");
    Object.assign(b, { status: body.p_approve ? "approved" : "rejected", decided_by_name: "Aline Mbarga", decided_at: now,
      decision_note: body.p_note ?? null, row_version: Number(b.row_version) + 1 });
    return json(route, view(b));
  }
  if (name === "cancel_supplier_bill") {
    const b = find();
    if (!b) return fail("NOT_FOUND");
    Object.assign(b, { status: "cancelled", row_version: Number(b.row_version) + 1 });
    return json(route, view(b));
  }
  if (name === "pay_supplier_bill") {
    const b = find();
    if (!b) return fail("NOT_FOUND");
    const paid = Number(b.paid_minor) + Number(body.p_amount_minor);
    if (paid > Number(b.amount_minor)) return fail("AMOUNT_TOO_HIGH");
    if (body.p_method === "mobile_money" && !body.p_reference) return fail("REFERENCE_REQUIRED");
    Object.assign(b, { paid_minor: paid, status: paid === Number(b.amount_minor) ? "paid" : "partially_paid",
      row_version: Number(b.row_version) + 1,
      payments: [...(b.payments as unknown[]), { id: `pay-${paid}`, amount_minor: body.p_amount_minor, method: body.p_method,
        reference: body.p_reference, paid_at: now, in_register: body.p_method === "cash", paid_by_name: "Aline Mbarga" }] });
    return json(route, view(b));
  }
  if (name === "list_supplier_bills") return json(route, { currency: state.org.default_currency, bills: bills.map(view) });
  if (name === "export_finance") {
    if (!perms.includes("data.export")) return fail("PERMISSION_DENIED");
    return json(route, { kind: body.p_kind, currency: state.org.default_currency, ...(state.exportResult ?? { columns: [], rows: [] }) });
  }
  if (!perms.includes("finance.reports.read")) return fail("PERMISSION_DENIED");
  const empty: Record<string, unknown> = {
    accounts_receivable: { currency: "XAF", total_minor: 0, count: 0, buckets: {}, invoices: [] },
    cash_flow: { currency: "XAF", grain: "day", rows: [] },
    accounts_payable: { currency: "XAF", total_minor: 0, count: 0, buckets: {}, suppliers: [], bills: [] },
    finance_statement: { currency: "XAF", received_minor: 0, reversed_minor: 0, refunded_minor: 0, net_revenue_minor: 0,
      expenses: [], expenses_minor: 0, result_minor: 0, billed: [], discounts_minor: 0 },
  };
  const raw = state.reports?.[name] ?? empty[name];
  const answer = typeof raw === "function" ? (raw as (b: Record<string, unknown>) => unknown)(body) : raw;
  return answer ? json(route, answer) : fail("NOT_FOUND");
}

/** 11.01: dispensing against a prescription, returns, batch recall and prices, over the mock's stock. */
function pharmacyRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (r: Route, data: unknown, status = 200) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions ?? [];
  const setup = (state.stockSetup ??= { categories: [], items: [], locations: [], departments: [], suppliers: [] });
  const lots = (state.stockLots ??= []);
  const all = (state.pharmacyRx ??= []);
  const given = (state.dispensations ??= []);
  const today = new Date(nowMs()).toISOString().slice(0, 10);
  type Line = { index: number; medicine: string; state: string; given: Record<string, unknown>[] };
  const rxState = (rx: Record<string, unknown>) => {
    const lines = rx.lines as Line[];
    rx.state = lines.every((l) => l.state === "done" || l.state === "closed") ? "done"
      : lines.some((l) => l.state !== "open") ? "partial" : "open";
    return rx;
  };
  // Backlog tasks 11-12: a medicine with its price (and first delivery); a medicine's price.
  if (name === "add_medicine" || name === "set_medicine_price") {
    if (!perms.includes("medicine.price.manage")) return fail("PERMISSION_DENIED");
    if (!(Number(body.p_price_minor) > 0)) return fail("INVALID_AMOUNT");
    let it = setup.items.find((i) => i.id === body.p_item_id) as Record<string, unknown> | undefined;
    if (name === "add_medicine") {
      const cat = (setup.categories as { id: string; name: string; kind?: string }[]).find((c) => (c.kind ?? "medicine") === "medicine");
      if (!cat) return fail("NO_MEDICINE_CATEGORY");
      if (setup.items.some((i) => String(i.name).toLowerCase() === String(body.p_name).toLowerCase())) return fail("ITEM_TAKEN");
      it = { id: `item-${setup.items.length + 1}`, name: body.p_name, code: body.p_code ?? null, unit: body.p_unit, category_id: cat.id,
        category_name: cat.name, category_kind: "medicine", tracks_batches: true, min_level: body.p_min_level, archived: false,
        row_version: 1, service_id: null, service_name: null };
      setup.items.push(it as (typeof setup.items)[number]);
      if (body.p_quantity) {
        lots.push({ lot_id: `lot-${lots.length + 1}`, location_id: String(body.p_location_id), item_id: String(it.id),
          batch_number: String(body.p_batch_number), expiry_date: String(body.p_expiry_date), quantity: Number(body.p_quantity) });
      }
    }
    if (!it) return fail("NOT_FOUND");
    Object.assign(it, { service_id: it.service_id ?? `svc-${String(it.id)}`, service_name: it.name, price_minor: Number(body.p_price_minor),
      currency: state.org.default_currency });
    return json(route, it);
  }
  // TD-194: mark a medicine prescription only.
  if (name === "set_prescription_only") {
    if (!perms.includes("medicine.price.manage")) return fail("PERMISSION_DENIED");
    const it = setup.items.find((i) => i.id === body.p_item_id) as Record<string, unknown> | undefined;
    if (!it) return fail("NOT_FOUND");
    if (it.row_version !== body.p_row_version) return fail("CONFLICT");
    Object.assign(it, { prescription_only: !!body.p_prescription_only, row_version: Number(it.row_version) + 1 });
    return json(route, it);
  }
  if (name === "link_item_service") {
    if (!perms.includes("procurement.manage") && !perms.includes("clinic.settings.manage")) return fail("PERMISSION_DENIED");
    const it = setup.items.find((i) => i.id === body.p_item_id)!;
    const svc = state.services.find((x) => x.id === body.p_service_id);
    Object.assign(it, { service_id: svc?.id ?? null, service_name: svc?.name ?? null, price_minor: svc?.prices[0]?.amount_minor ?? null,
      currency: svc ? state.org.default_currency : null });
    return json(route, it);
  }
  if (name === "list_batch_recipients") {
    if (!perms.includes("pharmacy.dispense") && !perms.includes("clinic.settings.manage")) return fail("PERMISSION_DENIED");
    return json(route, { lot_id: body.p_lot_id, recipients: state.batchRecipients ?? [] });
  }
  if (!perms.includes("pharmacy.dispense")) return fail("PERMISSION_DENIED");
  if (name === "list_pharmacy_board") {
    if (state.oldPharmacy) return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
    type Bill = { index: number; settled: boolean };
    const day = (iso: string) => iso.slice(0, 10);
    const rxTickets = all.map(rxState).map((x) => {
      const lines = x.lines as Line[];
      const open = lines.filter((l) => l.state === "open" || l.state === "partial");
      const bill = (i: number) => ((x.bills ?? []) as Bill[]).find((b) => b.index === i);
      const unpaid = open.some((l) => bill(l.index)?.settled === false);
      const stage = open.length === 0 ? "done" : !x.pay_first ? "give" : unpaid ? "pay"
        : open.some((l) => l.state === "partial" || bill(l.index)?.settled) ? "give" : "pay";
      const last = lines.flatMap((l) => l.given.map((g) => String(g.dispensed_at))).sort().at(-1);
      const patient = x.patient as { family_name: string; given_names: string; phone_primary?: string };
      const at = stage === "done" ? last ?? String(x.signed_at) : String(x.signed_at);
      return { kind: "rx", id: x.note_id, visit_id: x.visit_id, invoice_id: null, code: x.service_label ?? null, ticket_number: x.ticket_number,
        family_name: patient.family_name, given_names: patient.given_names, buyer_name: null, stage, prepared: stage !== "pay" || unpaid,
        urgent: x.urgent ?? false, medicines: lines.length, at, paid: ((x.bills ?? []) as Bill[]).some((b) => b.settled) && !unpaid,
        today: day(String(x.signed_at)) === today || (!!last && day(last) === today), phone: patient.phone_primary ?? "" };
    });
    const saleTickets = (state.counterSales ?? []).flatMap((x) => {
      const inv = state.invoices.find((i) => i.id === x.invoice_id)!;
      if (inv.status === "void") return [];
      const at = x.handed_over_at ?? x.created_at;
      return [{ kind: "sale", id: x.sale_id, visit_id: null, invoice_id: inv.id, code: inv.invoice_number, ticket_number: null, family_name: null,
        given_names: null, buyer_name: inv.buyer_name ?? null, stage: x.handed_over_at ? "done" : inv.status === "paid" ? "give" : "pay",
        prepared: true, urgent: false, medicines: x.lines.length, at, paid: inv.status === "paid", today: day(at) === today, phone: "" }];
    });
    const tickets = [...rxTickets, ...saleTickets];
    const waiting = tickets.filter((x) => !x.today && x.stage !== "done");
    const q = String(body.p_query ?? "").toLowerCase();
    const shown = q ? tickets.filter((x) => (q.startsWith("+") ? x.phone === q
      : `${x.code ?? ""} ${x.family_name ?? ""} ${x.given_names ?? ""} ${x.buyer_name ?? ""}`.toLowerCase().includes(q)))
      : body.p_earlier ? waiting : tickets.filter((x) => x.today);
    // The number a search used is never sent back.
    return json(route, { timezone: state.facility.timezone, today, earlier: waiting.length,
      tickets: shown.map((x) => ({ ...x, phone: undefined })) });
  }
  if (name === "bill_prescription") {
    const order = all.find((x) => x.note_id === body.p_note_id);
    if (!order) return fail("NOT_FOUND");
    const wanted = body.p_lines as { index: number; item_id: string; quantity: number }[];
    order.bills = [...((order.bills ?? []) as { index: number }[]).filter((b) => !wanted.some((w) => w.index === b.index)),
      ...wanted.map((w) => ({ ...w, settled: false, currency: state.org.default_currency,
        unit_price_minor: Number((setup.items.find((i) => i.id === w.item_id) as Record<string, unknown>).price_minor) }))];
    return json(route, rxState(order));
  }
  if (name === "list_pharmacy_queue") return json(route, all.map(rxState).filter((r) => r.state !== "done"));
  if (name === "list_dispensations") return json(route, given);
  const rx = all.find((r) => r.note_id === body.p_note_id);
  if (name === "get_prescription_dispensing") return rx ? json(route, rxState(rx)) : fail("NOT_FOUND");
  if (name === "dispense_prescription") {
    if (!rx) return fail("NOT_FOUND");
    const lines = rx.lines as Line[];
    const decisions = body.p_lines as { index: number; outcome: string; item_id?: string; quantity?: number; lot_id?: string }[];
    const record: Record<string, unknown>[] = [];
    for (const d of decisions) {
      const line = lines[d.index]!;
      if (line.state === "done" || line.state === "closed") return fail("ALREADY_DISPENSED");
      const entry: Record<string, unknown> = { line_id: `dl-${given.length + 1}-${d.index}`, outcome: d.outcome, item_id: null, item_name: null,
        unit: null, quantity: null, returned: 0, unit_price_minor: null, currency: null, invoice_status: null,
        dispensed_at: new Date(nowMs()).toISOString(), dispensed_by_name: "Aline Mbarga", batches: [] };
      if (d.outcome === "full" || d.outcome === "partial") {
        const it = setup.items.find((i) => i.id === d.item_id) as Record<string, unknown>;
        const price = it.price_minor as number | null | undefined;
        if (price != null && !Number.isInteger(d.quantity)) return fail("WHOLE_UNITS");
        const usable = lots.filter((l) => l.location_id === body.p_location_id && l.item_id === d.item_id && l.quantity > 0
          && !(l.expiry_date && l.expiry_date < today) && (!d.lot_id || l.lot_id === d.lot_id))
          .sort((a, b) => (a.expiry_date ?? "9999").localeCompare(b.expiry_date ?? "9999"));
        let left = Number(d.quantity);
        if (usable.reduce((a, l) => a + l.quantity, 0) < left) return fail("INSUFFICIENT_STOCK");
        const batches: Record<string, unknown>[] = [];
        for (const l of usable) {
          const take = Math.min(left, l.quantity);
          l.quantity -= take;
          left -= take;
          batches.push({ lot_id: l.lot_id, batch_number: l.batch_number, expiry_date: l.expiry_date, quantity: take });
          if (left === 0) break;
        }
        Object.assign(entry, { item_id: d.item_id, item_name: it.name, unit: it.unit, quantity: d.quantity, batches,
          unit_price_minor: price ?? null, currency: price != null ? state.org.default_currency : null,
          invoice_status: price != null ? "draft" : null });
      }
      line.given.push(entry);
      line.state = d.outcome === "full" ? "done" : d.outcome === "partial" ? "partial" : "closed";
      record.push({ ...entry, index: d.index, medicine: line.medicine });
    }
    given.unshift({ dispensation_id: `disp-${given.length + 1}`, note_id: rx.note_id, dispensed_at: new Date(nowMs()).toISOString(),
      timezone: state.facility.timezone, dispensed_by_name: "Aline Mbarga", location_name: "Pharmacie", patient: rx.patient, note: null,
      lines: record });
    return json(route, rxState(rx));
  }
  if (name === "return_dispensed") {
    const owner = all.find((r) => (r.lines as Line[]).some((l) => l.given.some((g) => g.line_id === body.p_line_id)));
    if (!owner) return fail("NOT_FOUND");
    const g = (owner.lines as Line[]).flatMap((l) => l.given).find((x) => x.line_id === body.p_line_id)!;
    const q = Number(body.p_quantity);
    if (q > Number(g.quantity) - Number(g.returned)) return fail("RETURN_TOO_MUCH");
    g.returned = Number(g.returned) + q;
    if (body.p_restock) {
      const b = (g.batches as { lot_id: string }[])[0];
      const lot = lots.find((l) => l.lot_id === b?.lot_id);
      if (lot) lot.quantity += q;
    }
    const amount = g.unit_price_minor == null ? 0 : Number(g.unit_price_minor) * q;
    return json(route, { ...rxState(owner), credited_minor: g.invoice_status === "draft" ? amount : 0,
      refund_due_minor: g.invoice_status !== "draft" ? amount : 0 });
  }
  return fail("NOT_FOUND");
}

function stockRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (r: Route, data: unknown, status = 200) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions ?? [];
  const setup = (state.stockSetup ??= { categories: [], items: [], locations: [], departments: [], suppliers: [] });
  const lots = (state.stockLots ??= []);
  const moves = (state.stockMovements ??= []);
  const today = new Date(nowMs()).toISOString().slice(0, 10);
  const item = (id: unknown) => setup.items.find((i) => i.id === id)!;
  const location = (id: unknown) => setup.locations.find((l) => l.id === id)!;
  const lotView = (l: (typeof lots)[number]) => ({ lot_id: l.lot_id, batch_number: l.batch_number, expiry_date: l.expiry_date,
    expired: !!l.expiry_date && l.expiry_date < today, quantity: l.quantity });
  const here = (loc: unknown, it: unknown) => lots.filter((l) => l.location_id === loc && l.item_id === it && l.quantity > 0)
    .sort((a, b) => (a.expiry_date ?? "9999").localeCompare(b.expiry_date ?? "9999"));
  const response = (group: string, moved: Record<string, unknown>[]) => ({ group_id: group, item: item(body.p_item_id),
    location: location(body.p_location_id), moved, lots: here(body.p_location_id, body.p_item_id).map(lotView),
    on_hand: here(body.p_location_id, body.p_item_id).reduce((a, l) => a + l.quantity, 0) });
  const record = (kind: string, quantity: number, lot: (typeof lots)[number], extra: Record<string, unknown>) => moves.unshift({
    id: `mv-${moves.length + 1}`, group_id: "g", occurred_at: new Date(nowMs()).toISOString(), timezone: state.facility.timezone,
    site_name: state.facility.name, kind, quantity, item_id: lot.item_id, item_name: item(lot.item_id).name, unit: item(lot.item_id).unit,
    location_name: location(lot.location_id).name, batch_number: lot.batch_number, expiry_date: lot.expiry_date, department_name: null,
    supplier_name: null, unit_cost_minor: null, currency: null, reference: null, note: null, by_name: "Aline Mbarga", ...extra });
  const upsert = (list: Record<string, unknown>[], idKey: string, prefix: string, fields: Record<string, unknown>) => {
    const found = list.find((x) => x.id === body[idKey]);
    if (found) { Object.assign(found, fields, { row_version: Number(found.row_version) + 1 }); return found; }
    const x = { id: `${prefix}-${list.length + 1}`, archived: false, row_version: 1, ...fields };
    list.push(x);
    return x;
  };
  const taken = (list: Record<string, unknown>[], idKey: string) => list.some((x) =>
    String(x.name).toLowerCase() === String(body.p_name).trim().toLowerCase() && x.id !== body[idKey]);

  if (name === "list_stock_setup") {
    // Backlog task 13: the pharmacist sees medicines, the lab technician lab items and consumables; the rest see all.
    const all = ["medicine", "consumable", "lab", "equipment", "other"];
    const keyKinds = [...(perms.includes("stock.items.medicine") ? ["medicine"] : []),
      ...(perms.includes("stock.items.lab") ? ["lab", "consumable"] : [])];
    const canManage = perms.includes("procurement.manage") || perms.includes("clinic.settings.manage");
    const kinds = perms.includes("stock.read") || canManage ? all : keyKinds;
    return json(route, { ...setup, can_manage: canManage, can_move: perms.includes("stock.movement.post"),
      kinds, add_kinds: canManage ? all : keyKinds, receive_kinds: perms.includes("procurement.manage") ? all : keyKinds,
      categories: setup.categories.filter((c) => kinds.includes(String(c.kind ?? "other"))),
      items: setup.items.filter((i) => kinds.includes(String(i.category_kind ?? "other"))) });
  }
  if (name === "save_stock_category") {
    if (taken(setup.categories, "p_category_id")) return fail("CATEGORY_TAKEN");
    return json(route, upsert(setup.categories, "p_category_id", "scat", { name: String(body.p_name).trim(), archived: !!body.p_archived }));
  }
  if (name === "save_inventory_item") {
    if (taken(setup.items, "p_item_id")) return fail("ITEM_TAKEN");
    return json(route, upsert(setup.items, "p_item_id", "item", { name: String(body.p_name).trim(), code: body.p_code, unit: body.p_unit,
      category_id: body.p_category_id, category_name: setup.categories.find((c) => c.id === body.p_category_id)?.name,
      tracks_batches: body.p_tracks_batches, min_level: body.p_min_level, archived: !!body.p_archived }));
  }
  if (name === "save_stock_location") {
    if (taken(setup.locations, "p_location_id")) return fail("LOCATION_TAKEN");
    return json(route, upsert(setup.locations, "p_location_id", "loc", { name: String(body.p_name).trim(), kind: body.p_kind,
      facility_id: body.p_facility_id, site_name: state.facility.name, department_id: body.p_department_id,
      department_name: setup.departments.find((d) => d.id === body.p_department_id)?.name ?? null, archived: !!body.p_archived }));
  }
  if (name === "receive_stock") {
    if (!perms.includes("stock.movement.post")) return fail("PERMISSION_DENIED");
    const it = item(body.p_item_id);
    if (it.tracks_batches && (!body.p_batch_number || !body.p_expiry_date)) return fail("BATCH_REQUIRED");
    const batch = it.tracks_batches ? String(body.p_batch_number).trim().toUpperCase() : null;
    const expiry = it.tracks_batches ? String(body.p_expiry_date) : null;
    let lot = lots.find((l) => l.location_id === body.p_location_id && l.item_id === body.p_item_id && l.batch_number === batch
      && l.expiry_date === expiry);
    if (!lot) lots.push(lot = { lot_id: `lot-${lots.length + 1}`, location_id: String(body.p_location_id), item_id: String(body.p_item_id),
      batch_number: batch, expiry_date: expiry, quantity: 0 });
    lot.quantity += Number(body.p_quantity);
    record("in", Number(body.p_quantity), lot, { reason: "receipt", reference: body.p_reference,
      supplier_name: setup.suppliers.find((x) => x.id === body.p_supplier_id)?.name ?? null, unit_cost_minor: body.p_unit_cost_minor,
      currency: body.p_unit_cost_minor === null ? null : state.org.default_currency });
    return json(route, response("g-in", [{ lot_id: lot.lot_id, batch_number: batch, expiry_date: expiry, quantity: body.p_quantity }]));
  }
  if (name === "issue_stock") {
    if (!perms.includes("stock.movement.post")) return fail("PERMISSION_DENIED");
    const usable = here(body.p_location_id, body.p_item_id).filter((l) => !(l.expiry_date && l.expiry_date < today)
      && (!body.p_lot_id || l.lot_id === body.p_lot_id));
    let left = Number(body.p_quantity);
    if (usable.reduce((a, l) => a + l.quantity, 0) < left) return fail("INSUFFICIENT_STOCK");
    const moved: Record<string, unknown>[] = [];
    for (const l of usable) {
      const take = Math.min(left, l.quantity);
      l.quantity -= take;
      left -= take;
      moved.push({ lot_id: l.lot_id, batch_number: l.batch_number, expiry_date: l.expiry_date, quantity: -take });
      record("out", -take, l, { reason: body.p_reason, note: body.p_note,
        department_name: setup.departments.find((d) => d.id === body.p_department_id)?.name ?? null });
      if (left === 0) break;
    }
    return json(route, response("g-out", moved));
  }
  if (name === "stock_on_hand") {
    const items = setup.items.filter((i) => !i.archived).map((i) => {
      const mine = lots.filter((l) => l.item_id === i.id && l.quantity > 0 && (!body.p_location_id || l.location_id === body.p_location_id));
      return { item: i, quantity: mine.reduce((a, l) => a + l.quantity, 0), lots: mine.map((l) => ({ ...lotView(l),
        location_id: l.location_id, location_name: location(l.location_id).name, site_name: state.facility.name })) };
    });
    return json(route, { items });
  }
  if (name === "transfer_stock") {
    if (!perms.includes("stock.movement.post")) return fail("PERMISSION_DENIED");
    const from = location(body.p_from_location_id);
    const to = setup.locations.find((l) => l.id === body.p_to_location_id);
    if (!to || to.id === from.id || to.facility_id !== from.facility_id) return fail("INVALID_REQUEST");
    const usable = here(body.p_from_location_id, body.p_item_id).filter((l) => !(l.expiry_date && l.expiry_date < today)
      && (!body.p_lot_id || l.lot_id === body.p_lot_id));
    let left = Number(body.p_quantity);
    if (usable.reduce((a, l) => a + l.quantity, 0) < left) return fail("INSUFFICIENT_STOCK");
    const moved: Record<string, unknown>[] = [];
    for (const l of usable) {
      const take = Math.min(left, l.quantity);
      l.quantity -= take;
      left -= take;
      let there = lots.find((x) => x.location_id === to.id && x.item_id === l.item_id && x.batch_number === l.batch_number
        && x.expiry_date === l.expiry_date);
      if (!there) lots.push(there = { ...l, lot_id: `lot-${lots.length + 1}`, location_id: String(to.id), quantity: 0 });
      there.quantity += take;
      moved.push({ lot_id: l.lot_id, batch_number: l.batch_number, expiry_date: l.expiry_date, quantity: -take });
      record("transfer", -take, l, { reason: "transfer", note: body.p_note });
      record("transfer", take, there, { reason: "transfer", note: body.p_note });
      if (left === 0) break;
    }
    const atSource = here(from.id, body.p_item_id);
    return json(route, { group_id: "g-tr", item: item(body.p_item_id), location: from, moved, lots: atSource.map(lotView),
      on_hand: atSource.reduce((a, l) => a + l.quantity, 0), to_location: to,
      to_on_hand: here(to.id, body.p_item_id).reduce((a, l) => a + l.quantity, 0) });
  }
  if (name === "list_lab_test_reagents") {
    const reagents = (state.labReagents ??= {});
    return json(route, { can_edit: perms.includes("lab.catalog.manage") || perms.includes("procurement.manage"),
      tests: state.labTests.filter((x) => !x.archived).map((x) => ({ test_id: x.id, test_name: x.name, code: x.code,
        reagents: reagents[x.id] ?? [] })), shortfalls: state.stockShortfalls ?? [] });
  }
  if (name === "set_lab_test_reagents") {
    if (!perms.includes("lab.catalog.manage") && !perms.includes("procurement.manage")) return fail("PERMISSION_DENIED");
    const list = (body.p_reagents as { item_id: string; quantity: number }[]).map((r) => ({ item_id: r.item_id,
      item_name: String(item(r.item_id).name), unit: String(item(r.item_id).unit), quantity: Number(r.quantity) }));
    (state.labReagents ??= {})[String(body.p_test_id)] = list;
    return json(route, list);
  }
  const adjustments = (state.stockAdjustments ??= []);
  const lotHeld = (loc: unknown, lot: unknown) => lots.find((l) => l.location_id === loc && l.lot_id === lot)?.quantity ?? 0;
  const adjustmentView = (a: Record<string, unknown>) => ({ ...a, held: lotHeld(a.location_id, a.lot_id),
    can_decide: a.status === "pending" && !a.mine && perms.includes("stock.adjust.approve"),
    can_cancel: a.status === "pending" && !!a.mine });
  const decided = (x: Record<string, unknown>, status: string) => Object.assign(x, { status, decided_by_name: "Aline Mbarga",
    decided_at: new Date(nowMs()).toISOString(), decision_note: body.p_note ?? null, row_version: Number(x.row_version) + 1 });
  if (name === "list_stock_adjustments") return json(route, { adjustments: adjustments.map(adjustmentView) });
  if (name === "request_stock_adjustment") {
    if (!perms.includes("stock.adjust.request")) return fail("PERMISSION_DENIED");
    const lot = lots.find((l) => l.lot_id === body.p_lot_id)!;
    if (Number(body.p_quantity) < 0 && lot.quantity < -Number(body.p_quantity)) return fail("INSUFFICIENT_STOCK");
    const a = { id: `adj-${adjustments.length + 1}`, facility_id: state.facility.id, site_name: state.facility.name,
      timezone: state.facility.timezone, location_id: lot.location_id, location_name: location(lot.location_id).name, lot_id: lot.lot_id,
      batch_number: lot.batch_number, expiry_date: lot.expiry_date, item_id: lot.item_id, item_name: item(lot.item_id).name,
      unit: item(lot.item_id).unit, quantity: Number(body.p_quantity), reason: body.p_reason, note: body.p_note, status: "pending",
      mine: true, requested_by_name: "Aline Mbarga", requested_at: new Date(nowMs()).toISOString(), decided_by_name: null, decided_at: null,
      decision_note: null, row_version: 1 };
    adjustments.unshift(a);
    return json(route, adjustmentView(a));
  }
  if (name === "decide_stock_adjustment" || name === "cancel_stock_adjustment") {
    const a = adjustments.find((x) => x.id === body.p_adjustment_id)!;
    if (name === "cancel_stock_adjustment") return json(route, adjustmentView(decided(a, "cancelled")));
    if (a.mine) return fail("SELF_APPROVAL");
    if (!body.p_approve) return json(route, adjustmentView(decided(a, "rejected")));
    const lot = lots.find((l) => l.lot_id === a.lot_id)!;
    if (lot.quantity + Number(a.quantity) < 0) return fail("INSUFFICIENT_STOCK");
    lot.quantity += Number(a.quantity);
    record("adjustment", Number(a.quantity), lot, { reason: a.reason, note: a.note });
    return json(route, adjustmentView(decided(a, "approved")));
  }
  const counts = (state.stockCounts ??= []);
  const countView = (c: Record<string, unknown>) => ({ ...c,
    lines: (c.lines as Record<string, unknown>[]).map((l) => ({ ...l,
      difference: l.counted === null || l.expected === null ? null : Number(l.counted) - Number(l.expected) })),
    can_enter: c.status === "open" && perms.includes("stock.adjust.request"),
    can_decide: c.status === "submitted" && !c.mine && perms.includes("stock.adjust.approve"),
    can_cancel: c.status === "open" && !!c.mine });
  if (name === "list_stock_counts") return json(route, { counts: counts.map(countView) });
  if (name === "start_stock_count") {
    if (!perms.includes("stock.adjust.request")) return fail("PERMISSION_DENIED");
    if (counts.some((c) => c.location_id === body.p_location_id && ["open", "submitted"].includes(String(c.status)))) {
      return fail("COUNT_IN_PROGRESS");
    }
    const c = { id: `count-${counts.length + 1}`, facility_id: state.facility.id, site_name: state.facility.name,
      timezone: state.facility.timezone, location_id: body.p_location_id, location_name: location(body.p_location_id).name,
      status: "open", note: null, mine: true, started_by_name: "Aline Mbarga", started_at: new Date(nowMs()).toISOString(),
      submitted_by_name: null, submitted_at: null, decided_by_name: null, decided_at: null, decision_note: null, row_version: 1,
      lines: lots.filter((l) => l.location_id === body.p_location_id && l.quantity !== 0).map((l, i) => ({ id: `line-${i + 1}`,
        lot_id: l.lot_id, item_id: l.item_id, item_name: item(l.item_id).name, unit: item(l.item_id).unit,
        batch_number: l.batch_number, expiry_date: l.expiry_date, expected: l.quantity, counted: null })) };
    counts.unshift(c);
    return json(route, countView(c));
  }
  if (["save_stock_count", "decide_stock_count", "cancel_stock_count"].includes(name)) {
    const c = counts.find((x) => x.id === body.p_count_id)!;
    const lines = c.lines as Record<string, unknown>[];
    if (name === "cancel_stock_count") return json(route, countView(decided(c, "cancelled")));
    if (name === "save_stock_count") {
      for (const l of body.p_lines as { line_id: string; counted: number | null }[]) {
        lines.find((x) => x.id === l.line_id)!.counted = l.counted;
      }
      if (body.p_submit && lines.some((l) => l.counted === null)) return fail("COUNT_INCOMPLETE");
      Object.assign(c, { row_version: Number(c.row_version) + 1 }, body.p_submit
        ? { status: "submitted", submitted_by_name: "Aline Mbarga", submitted_at: new Date(nowMs()).toISOString() } : {});
      return json(route, countView(c));
    }
    if (c.mine) return fail("SELF_APPROVAL");
    if (!body.p_approve) return json(route, countView(decided(c, "rejected")));
    for (const l of lines) {
      const diff = Number(l.counted) - Number(l.expected);
      const lot = lots.find((x) => x.lot_id === l.lot_id)!;
      if (diff !== 0) { lot.quantity += diff; record("count", diff, lot, { reason: "count" }); }
    }
    return json(route, countView(decided(c, "approved")));
  }
  if (name === "stock_consumption") {
    const out = moves.filter((m) => m.kind === "out" || (m.kind === "adjustment" && ["expired", "damaged", "lost"].includes(String(m.reason))));
    const byItem = new Map<string, Record<string, number>>();
    for (const m of out) {
      const r = byItem.get(String(m.item_id)) ?? {};
      r[String(m.reason)] = (r[String(m.reason)] ?? 0) - Number(m.quantity);
      byItem.set(String(m.item_id), r);
    }
    const sum = (r: Record<string, number>, keys: string[]) => keys.reduce((a, k) => a + (r[k] ?? 0), 0);
    return json(route, {
      items: [...byItem].map(([id, r]) => ({ item_id: id, item_name: item(id).name, unit: item(id).unit,
        category_name: item(id).category_name, reasons: r, used: sum(r, ["department", "care", "lab_test"]),
        written_off: sum(r, ["expired", "damaged", "lost"]) })),
      departments: out.filter((m) => m.department_name).map((m) => ({ department_name: m.department_name, item_name: m.item_name,
        unit: m.unit, quantity: -Number(m.quantity) })) });
  }
  if (name === "stock_alerts") return json(route, state.stockAlerts ?? { low: [], expiring: [] });
  if (name === "stock_valuation") return json(route, state.stockValuation ?? { currency: "XAF", total_minor: 0, expired_minor: 0,
    uncosted_items: 0, items: [], categories: [] });
  const orders = (state.purchaseOrders ??= []);
  const manage = perms.includes("procurement.manage");
  const orderView = (o: Record<string, unknown>) => ({ ...o,
    can_edit: manage && o.status === "draft", can_receive: manage && ["ordered", "partially_received"].includes(String(o.status)),
    can_cancel: manage && ["draft", "ordered"].includes(String(o.status)), can_close: manage && o.status === "partially_received" });
  const orderLines = (o: Record<string, unknown>) => o.lines as Record<string, unknown>[];
  const findOrder = () => orders.find((x) => x.id === body.p_order_id)!;
  const bump = (o: Record<string, unknown>, fields: Record<string, unknown>) => Object.assign(o, fields, { row_version: Number(o.row_version) + 1 });
  if (name === "list_purchase_orders") return json(route, { can_manage: manage, orders: orders.map(orderView) });
  if (name === "save_purchase_order") {
    if (!manage) return fail("PERMISSION_DENIED");
    const lines = (body.p_lines as { item_id: string; quantity: number; unit_cost_minor: number }[]).map((l, i) => ({ id: `pol-${i + 1}`,
      item_id: l.item_id, item_name: item(l.item_id).name, unit: item(l.item_id).unit, tracks_batches: item(l.item_id).tracks_batches,
      quantity: l.quantity, unit_cost_minor: l.unit_cost_minor, line_total_minor: Math.round(l.quantity * l.unit_cost_minor),
      received_quantity: 0 }));
    if (lines.length === 0) return fail("ORDER_EMPTY");
    const fields = { supplier_id: body.p_supplier_id, supplier_name: state.suppliers?.find((x) => x.id === body.p_supplier_id)?.name,
      expected_date: body.p_expected_date, note: body.p_note, lines,
      total_minor: lines.reduce((a, l) => a + l.line_total_minor, 0) };
    if (body.p_order_id) return json(route, orderView(bump(findOrder(), fields)));
    const o = { id: `po-${orders.length + 1}`, order_number: `ESP-PO-2026-${String(orders.length + 1).padStart(6, "0")}`,
      facility_id: state.facility.id, site_name: state.facility.name, timezone: state.facility.timezone, status: "draft",
      currency: state.org.default_currency, created_by_name: "Aline Mbarga", created_at: new Date(nowMs()).toISOString(),
      ordered_by_name: null, ordered_at: null, ended_by_name: null, ended_at: null, end_note: null, row_version: 1, receipts: [],
      ...fields };
    orders.unshift(o);
    return json(route, orderView(o));
  }
  if (name === "place_purchase_order") {
    return json(route, orderView(bump(findOrder(), { status: "ordered", ordered_by_name: "Aline Mbarga",
      ordered_at: new Date(nowMs()).toISOString() })));
  }
  if (name === "end_purchase_order") {
    const o = findOrder();
    if (o.status !== "draft" && String(body.p_note ?? "").trim().length < 3) return fail("REASON_REQUIRED");
    return json(route, orderView(bump(o, { status: o.status === "partially_received" ? "closed" : "cancelled", end_note: body.p_note,
      ended_by_name: "Aline Mbarga", ended_at: new Date(nowMs()).toISOString() })));
  }
  if (name === "receive_purchase_order") {
    const o = findOrder();
    const receipts = o.receipts as Record<string, unknown>[];
    let value = 0;
    for (const r of body.p_lines as { line_id: string; quantity: number; batch_number: string | null; expiry_date: string | null;
      unit_cost_minor: number }[]) {
      const l = orderLines(o).find((x) => x.id === r.line_id)!;
      if (Number(l.received_quantity) + r.quantity > Number(l.quantity)) return fail("RECEIPT_EXCEEDS_ORDER");
      l.received_quantity = Number(l.received_quantity) + r.quantity;
      value += Math.round(r.quantity * r.unit_cost_minor);
      const batch = r.batch_number ? r.batch_number.toUpperCase() : null;
      let lot = lots.find((x) => x.location_id === body.p_location_id && x.item_id === l.item_id && x.batch_number === batch);
      if (!lot) lots.push(lot = { lot_id: `lot-${lots.length + 1}`, location_id: String(body.p_location_id), item_id: String(l.item_id),
        batch_number: batch, expiry_date: r.expiry_date, quantity: 0 });
      lot.quantity += r.quantity;
      record("in", r.quantity, lot, { reason: "receipt", supplier_name: o.supplier_name, unit_cost_minor: r.unit_cost_minor,
        currency: o.currency, reference: `ESP-GRN-2026-00000${receipts.length + 1}` });
    }
    receipts.push({ id: `grn-${receipts.length + 1}`, receipt_number: `ESP-GRN-2026-00000${receipts.length + 1}`,
      location_name: location(body.p_location_id).name, reference: body.p_reference, note: null, value_minor: value,
      received_by_name: "Aline Mbarga", received_at: new Date(nowMs()).toISOString() });
    const done = orderLines(o).every((l) => Number(l.received_quantity) >= Number(l.quantity));
    return json(route, orderView(bump(o, { status: done ? "received" : "partially_received" })));
  }
  return json(route, { movements: moves.filter((m) => !body.p_item_id || m.item_id === body.p_item_id) });
}

/** The mock trends: the same figures the server gives for these permissions, zeros unless the test sets them. */
function todayTrends(state: MockState) {
  const perms = state.permissions ?? ["staff.manage", "audit.read", "clinic.settings.manage"];
  const has = (...keys: string[]) => keys.some((k) => perms.includes(k));
  const tr = state.trends ?? {};
  const pair = (k: string) => tr[k] ?? { today: 0, yesterday: 0 };
  const out: Record<string, unknown> = {};
  const manager = has("reports.operational.read") && has("clinic.settings.manage");
  if (has("visit.checkin", "queue.manage", "appointment.manage") || manager) {
    for (const k of ["visits", "new_patients", "appointments", "no_shows"]) out[k] = pair(k);
  }
  if (has("triage.record")) out.vitals = pair("vitals");
  if (has("lab.worklist.read") || manager) for (const k of ["lab_tests", "lab_validated"]) out[k] = pair(k);
  if (has("finance.reports.read", "payment.record")) {
    Object.assign(out, { money_scope: has("finance.reports.read") ? "site" : "mine", currency: "XAF",
      received: pair("received"), payments: pair("payments") });
  }
  return out;
}

/**
 * Today v2: today_board from the mock's visits, appointments, invoices, receipts and lab orders of today, with the
 * same permission gates as the server (docs/feature-specs/today-v2.md).
 */
function todayBoard(state: MockState) {
  const perms = state.permissions ?? ["staff.manage", "audit.read", "clinic.settings.manage"];
  const has = (...keys: string[]) => keys.some((k) => perms.includes(k));
  const extra = state.board ?? {};
  const zone = state.facility.timezone;
  const dayOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(iso));
  const boardNow = nowMs();
  const today = dayOf(new Date(boardNow).toISOString());
  const person = (id: string) => state.patients.find((x) => x.id === id);
  const names = (id: string) => ({ family_name: person(id)?.family_name ?? "", given_names: person(id)?.given_names ?? "" });
  const visits = state.visits.filter((v) => (v.ticket_date ?? dayOf(v.checked_in_at)) === today && v.status !== "cancelled");
  const front = has("visit.checkin", "queue.manage", "appointment.manage", "visit.assign");
  const clinician = has("clinical.write");
  const out: Record<string, unknown> = { site: { id: state.facility.id, name: state.facility.name, timezone: zone }, today,
    now: new Date(boardNow).toISOString() };
  const appts = state.appointments.filter((a) => dayOf(a.starts_at) === today);
  if (front || clinician) {
    // UAT-23: Waiting now is the board's Checked in column.
    const waiting = visits.filter((v) => ["checked_in", "waiting"].includes(mockColumn(v)));
    out.patients = { seen: visits.filter((v) => v.status !== "checked_in").length, booked: appts.filter((a) => a.status !== "cancelled").length };
    out.waiting = { count: waiting.length, longest_minutes: waiting.length
      ? Math.floor((boardNow - Math.min(...waiting.map((v) => Date.parse(v.checked_in_at)))) / 60000) : 0 };
    out.list = [
      ...visits.map((v) => ({ kind: "visit", id: v.id, visit_id: v.id, patient_id: v.patient_id, ...names(v.patient_id),
        ticket: v.ticket_number, appointment_at: state.appointments.find((a) => a.visit_id === v.id)?.starts_at ?? null,
        checked_in_at: v.checked_in_at, called_at: v.called_at, closed_at: v.closed_at ?? null, status: v.status,
        waiting_for: v.waiting_for, urgent: v.priority === "urgent", visit_type: v.visit_type, mine: false,
        row_version: v.row_version, priority: v.priority, closed_by: v.closed_by_me ? USER.id : null, ...visitFlow(state, v) })),
      ...appts.filter((a) => a.status === "booked").map((a) => ({ kind: "appointment", id: a.id, visit_id: null, patient_id: a.patient_id,
        ...names(a.patient_id), ticket: null, appointment_at: a.starts_at, checked_in_at: null, called_at: null, closed_at: null,
        status: "expected", waiting_for: null, urgent: false, visit_type: a.appointment_type, mine: false, lab_order_id: null, to_pay: false,
        journey: "expected", rx_note_id: null, pay_tag: null })),
    ];
  }
  if (has("visit.close_clinical")) {
    out.my_to_close = state.visits.filter((v) => (v.ticket_date ?? dayOf(v.checked_in_at)) < today && mockColumn(v) === "with_doctor"
      && v.with_membership_id === MY_MEMBERSHIP).length;
  }
  if (has("invoice.read")) {
    // UAT-14: every bill still owed at the site, split into today and older days.
    const owed = mockOwedBills(state).map((i) => {
      const v = state.visits.find((x) => x.id === i.visit_id);
      const day = v?.ticket_date ?? dayOf(i.issued_at ?? i.created_at);
      return { due: i.status === "draft" ? i.total_minor : i.total_minor - i.paid_minor, today: day >= today };
    });
    const part = (f: (x: { today: boolean }) => boolean) => owed.filter(f);
    const sum = (xs: { due: number }[]) => xs.reduce((a, x) => a + x.due, 0);
    out.to_pay = { count: owed.length, due_minor: sum(owed), today_count: part((x) => x.today).length,
      today_minor: sum(part((x) => x.today)), older_count: part((x) => !x.today).length, older_minor: sum(part((x) => !x.today)),
      currency: state.org.default_currency };
  }
  const receipts = state.receipts.filter((r) => dayOf(r.received_at) === today && !r.reversed_at);
  if (has("finance.reports.read")) {
    const parts = receipts.flatMap((r) => r.parts);
    const sum = (f: (m: string) => boolean) => parts.filter((x) => f(x.method)).reduce((a, x) => a + x.amount_minor, 0);
    out.revenue = { total_minor: sum(() => true), cash_minor: sum((m) => m === "cash"), mobile_minor: sum((m) => m === "mobile_money"),
      other_minor: sum((m) => m !== "cash" && m !== "mobile_money"), currency: state.org.default_currency };
  }
  if (has("lab.worklist.read", "clinic.settings.manage")) {
    out.lab_pending = state.labOrders.flatMap((o) => o.items).filter((i) => ["requested", "collected", "resulted"].includes(i.status)).length;
  }
  if (has("pharmacy.dispense")) out.pharmacy = { has_pharmacy: false, to_dispense: 0 };
  if (has("stock.read", "stock.movement.post")) out.stock_low = Number(state.dashboard?.management?.stock
    ? (state.dashboard.management.stock as { low?: number }).low ?? 0 : 0);
  const events: Record<string, unknown>[] = [];
  if (front || clinician) {
    for (const v of visits) {
      events.push({ at: v.checked_in_at, kind: "checked_in", ...names(v.patient_id), ticket: v.ticket_number });
      if (v.called_at) events.push({ at: v.called_at, kind: "called", ...names(v.patient_id), ticket: v.ticket_number });
      if (v.closed_at) events.push({ at: v.closed_at, kind: "closed", ...names(v.patient_id), ticket: v.ticket_number });
    }
  }
  if (has("invoice.read")) {
    for (const r of receipts) {
      const inv = state.invoices.find((i) => i.id === r.invoice_id);
      const v = state.visits.find((x) => x.id === inv?.visit_id);
      const pid = v?.patient_id ?? inv?.patient_id ?? "";
      events.push({ at: r.received_at, kind: "paid", ...names(pid), number: r.receipt_number });
    }
  }
  out.activity = events.filter((e) => dayOf(String(e.at)) === today).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 30);
  return { ...out, ...extra };
}

/** The mock dashboard: the same sections the server gives for these permissions, zeros unless the test sets figures. */
function dashboardSummary(state: MockState) {
  const perms = state.permissions ?? ["staff.manage", "audit.read", "clinic.settings.manage"];
  const has = (...keys: string[]) => keys.some((k) => perms.includes(k));
  const d = state.dashboard ?? {};
  const out: Record<string, unknown> = { sites: 1 };
  if (has("visit.checkin", "queue.manage", "appointment.manage")) {
    out.reception = { waiting_triage: 0, waiting_doctor: 0, in_care: 0, done: 0, cancelled: 0, urgent_waiting: 0, new_patients: 0,
      appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 }, ...d.reception };
  }
  if (has("clinical.write")) {
    out.clinical = { my_in_care: 0, waiting_doctor: 0, my_unsigned_notes: 0, my_lab_open: 0, my_lab_ready: 0, ...d.clinical };
  }
  if (has("lab.worklist.read")) {
    out.lab = { waiting_sample: 0, waiting_result: 0, waiting_validation: 0, urgent_open: 0, validated_today: 0,
      turnaround_minutes: null, ...d.lab };
  }
  if (has("reports.operational.read") && has("clinic.settings.manage")) {
    out.management = { visits_today: 0, visits_month: 0, patients_today: 0, patients_month: 0, lab_tests_today: 0,
      lab_tests_month: 0, no_shows_month: 0, appointments_month: 0, stock: has("stock.read") ? { low: 0, expiring: 0 } : null,
      ...d.management };
  }
  const approvals: Record<string, unknown> = {};
  const rule: [string, string[]][] = [["billing", ["discount.approve", "invoice.void", "refund.issue"]],
    ["expenses", ["expense.approve"]], ["supplier_bills", ["expense.approve"]], ["stock_adjustments", ["stock.adjust.approve"]],
    ["stock_counts", ["stock.adjust.approve"]], ["cash_sessions", ["cash_session.reconcile"]]];
  for (const [k, keys] of rule) if (has(...keys)) approvals[k] = d.approvals?.[k] ?? 0;
  out.approvals = approvals;
  return out;
}

/** 11.01 part 2: counter sales. The pharmacy sells (pharmacy.dispense); the cashier takes the money as for any bill. */
function counterRpc(route: Route, state: MockState, name: string, body: Record<string, unknown>) {
  const json = (r: Route, data: unknown, status = 200) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions ?? [];
  const setup = (state.stockSetup ??= { categories: [], items: [], locations: [], departments: [], suppliers: [] });
  const lots = (state.stockLots ??= []);
  const sales = (state.counterSales ??= []);
  const today = new Date(nowMs()).toISOString().slice(0, 10);
  const stateOf = (sale: (typeof sales)[number]) => {
    const inv = state.invoices.find((i) => i.id === sale.invoice_id)!;
    return inv.status === "void" ? "cancelled" : sale.handed_over_at ? "handed_over" : inv.status === "paid" ? "paid" : "to_pay";
  };
  const saleJson = (sale: (typeof sales)[number]) => {
    const inv = state.invoices.find((i) => i.id === sale.invoice_id)!;
    return { sale_id: sale.sale_id, invoice_id: inv.id, invoice_number: inv.invoice_number, invoice_status: inv.status, state: stateOf(sale),
      currency: state.org.default_currency, total_minor: inv.total_minor, paid_minor: inv.paid_minor, refunded_minor: 0,
      void_reason: inv.void_reason ?? null, buyer_name: inv.buyer_name ?? null, buyer_phone: null, location_name: "Pharmacie",
      timezone: state.facility.timezone, created_at: sale.created_at, created_by_name: "Aline Mbarga", handed_over_at: sale.handed_over_at,
      handed_over_by_name: sale.handed_over_at ? "Aline Mbarga" : null,
      lines: sale.lines.map((l) => ({ ...l, line_total_minor: l.unit_price_minor * l.quantity, refund_due_minor: 0 })) };
  };
  if (name === "list_counter_bills" || name === "get_counter_bill") {
    if (!perms.includes("invoice.read")) return fail("PERMISSION_DENIED");
    if (name === "get_counter_bill") {
      const inv = state.invoices.find((i) => i.id === body.p_invoice_id && i.kind === "counter");
      const sale = sales.find((x) => x.invoice_id === inv?.id);
      if (!inv || !sale) return fail("NOT_FOUND");
      return json(route, { invoice: invoiceJson(state, inv), state: stateOf(sale), facility_name: state.facility.name,
        timezone: state.facility.timezone, receipts: state.receipts.filter((r) => r.invoice_id === inv.id)
          .map((r) => ({ id: r.id, receipt_number: r.receipt_number, total_minor: r.total_minor, received_at: r.received_at, reversed: false })) });
    }
    return json(route, sales.map((sale) => {
      const inv = state.invoices.find((i) => i.id === sale.invoice_id)!;
      return { invoice_id: inv.id, invoice_number: inv.invoice_number, status: inv.status, state: stateOf(sale), issued_at: inv.issued_at,
        timezone: state.facility.timezone, buyer_name: inv.buyer_name ?? null, currency: state.org.default_currency,
        total_minor: inv.total_minor, paid_minor: inv.paid_minor, due_minor: inv.status === "void" ? 0 : inv.total_minor - inv.paid_minor,
        items: sale.lines.length };
    }));
  }
  if (!perms.includes("pharmacy.dispense")) return fail("PERMISSION_DENIED");
  if (name === "list_counter_sales") return json(route, [...sales].reverse().map(saleJson));
  if (name === "create_counter_sale") {
    const wanted = body.p_lines as { item_id: string; quantity: number; prescriber?: string; prescription_from?: string }[];
    const lines: (typeof sales)[number]["lines"] = [];
    for (const [index, w] of wanted.entries()) {
      const it = setup.items.find((i) => i.id === w.item_id) as Record<string, unknown> | undefined;
      if (!it) return fail("ITEM_UNAVAILABLE");
      if (it.price_minor == null) return fail("NO_PRICE");
      if (!Number.isInteger(w.quantity)) return fail("WHOLE_UNITS");
      const usable = lots.filter((l) => l.location_id === body.p_location_id && l.item_id === w.item_id && l.quantity > 0
        && !(l.expiry_date && l.expiry_date < today)).reduce((a, l) => a + l.quantity, 0);
      if (usable < w.quantity) return fail("INSUFFICIENT_STOCK");
      const rx = !!it.prescription_only;
      if (rx && ((w.prescriber ?? "").trim().length < 2 || (w.prescription_from ?? "").trim().length < 2)) return fail("PRESCRIPTION_REQUIRED");
      lines.push({ line_id: `csl-${sales.length + 1}-${index}`, index, item_id: w.item_id, item_name: String(it.name), unit: String(it.unit),
        quantity: w.quantity, unit_price_minor: Number(it.price_minor), returned: 0, batches: [], prescription_only: rx,
        prescriber: rx ? w.prescriber! : null, prescription_from: rx ? w.prescription_from! : null });
    }
    const total = lines.reduce((a, l) => a + l.unit_price_minor * l.quantity, 0);
    const inv = { id: `inv-${state.invoices.length + 1}`, visit_id: null, kind: "counter" as const, buyer_name: (body.p_buyer_name as string | null) ?? null,
      invoice_number: `${state.facility.code}-INV-2026-${String(state.invoices.filter((i) => i.invoice_number).length + 1).padStart(6, "0")}`,
      status: "issued", total_minor: total, paid_minor: 0, created_at: new Date(nowMs()).toISOString(), issued_at: new Date(nowMs()).toISOString(),
      row_version: 1, items: lines.map((l) => ({ id: `it-${l.line_id}`, service_id: `svc-${l.item_id}`, description: l.item_name,
        unit_price_minor: l.unit_price_minor, quantity: l.quantity, line_total_minor: l.unit_price_minor * l.quantity })) };
    state.invoices.push(inv);
    const sale = { sale_id: `sale-${sales.length + 1}`, invoice_id: inv.id, location_id: String(body.p_location_id),
      created_at: new Date(nowMs()).toISOString(), handed_over_at: null, lines };
    sales.push(sale);
    return json(route, saleJson(sale));
  }
  if (name === "get_counter_sale" && state.oldPharmacy) {
    return json(route, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
  }
  const sale = sales.find((x) => x.sale_id === body.p_sale_id);
  if (!sale) return fail("NOT_FOUND");
  if (name === "get_counter_sale") return json(route, saleJson(sale));
  if (name === "hand_over_counter_sale") {
    const st = stateOf(sale);
    if (st === "handed_over") return fail("ALREADY_HANDED_OVER");
    if (st !== "paid") return fail("NOT_PAID");
    for (const l of sale.lines) {
      let left = l.quantity;
      for (const lot of lots.filter((x) => x.location_id === sale.location_id && x.item_id === l.item_id && x.quantity > 0)
        .sort((a, b) => (a.expiry_date ?? "9999").localeCompare(b.expiry_date ?? "9999"))) {
        const take = Math.min(left, lot.quantity);
        lot.quantity -= take;
        left -= take;
        l.batches.push({ lot_id: lot.lot_id, batch_number: lot.batch_number, expiry_date: lot.expiry_date, quantity: take });
        if (left === 0) break;
      }
    }
    sale.handed_over_at = new Date(nowMs()).toISOString();
    return json(route, saleJson(sale));
  }
  // cancel_counter_sale
  const inv = state.invoices.find((i) => i.id === sale.invoice_id)!;
  if (inv.status !== "issued" || inv.paid_minor > 0) return fail("NOT_CANCELLABLE");
  Object.assign(inv, { status: "void", voided_at: new Date(nowMs()).toISOString(), void_reason: String(body.p_reason) });
  return json(route, saleJson(sale));
}

/** 02.12: the register number as the database compares it (patients.legacy_register_key). */
function registerKey(v: string): string {
  return v.replace(/[\s./-]/g, "").toUpperCase();
}

/** private.owed_bills: issued or partly paid bills, and open (draft) visit bills above zero of a visit not cancelled. */
function mockOwedBills(state: MockState) {
  return state.invoices.filter((i) => ["issued", "partially_paid"].includes(i.status)
    || (i.status === "draft" && i.visit_id !== null && i.total_minor > 0
        && state.visits.find((v) => v.id === i.visit_id)?.status !== "cancelled"));
}
