import { getSupabase } from "@/lib/supabase";
import type { ReportLine } from "./dhis2";

// 11.12: the government reporting commands (supabase/migrations/20270302000001_health_reports.sql). snake_case, as sent.

export const COUNTERS = ["visits", "new_patients", "diagnoses", "lab_tests", "referrals"] as const;
export type Counter = (typeof COUNTERS)[number];
export const RULE_VISIT_TYPES = ["consultation", "follow_up", "emergency", "procedure", "imaging_only", "lab_only", "pharmacy_only"] as const;

export interface Rule {
  counter: Counter;
  sex?: "female" | "male";
  age_min_months?: number;
  age_max_months?: number;
  visit_types?: string[];
  icd10?: string[];
  certainty?: "confirmed";
  test_ids?: string[];
  result?: "any" | "positive";
  outcomes?: ("referred" | "transferred")[];
}

export interface FormLine {
  id?: string; position?: number; name: string; data_element_uid: string | null; category_option_combo_uid: string | null;
  rule: Rule | null;
}
export interface Form { id: string; name: string; data_set_uid: string | null; is_example: boolean; archived: boolean;
  row_version: number; updated_at: string; lines: FormLine[] }
export interface FormSummary { id: string; name: string; data_set_uid: string | null; is_example: boolean; archived: boolean;
  row_version: number; lines: number; covered: number }
export interface Site { id: string; name: string; code: string; timezone: string; dhis2_org_unit: string | null; row_version: number }
export interface Reporting { forms: FormSummary[]; sites: Site[]; can_approve: boolean }

export type VersionLine = ReportLine & { position: number; rule: Rule | null; reason: string | null; corrected_by: string | null;
  corrected_at: string | null };
export interface HealthReport {
  id: string; period: string; current_version: number; row_version: number;
  site: { id: string; name: string; code: string; timezone: string; dhis2_org_unit: string | null };
  form: { id: string; name: string; data_set_uid: string | null; is_example: boolean };
  versions: { version: number; status: "draft" | "approved"; prepared_at: string; prepared_by: string | null;
    approved_at: string | null; approved_by: string | null; reason: string | null }[];
  version: { version: number; status: "draft" | "approved"; lines: VersionLine[]; warnings: { uncoded_diagnoses?: number; no_birth_date?: number;
    imported_patients?: number };
    counted_at: string; approved_at: string | null; approved_by: string | null; reason: string | null };
}
export interface ReportSummary { id: string; period: string; current_version: number; status: "draft" | "approved"; approved_at: string | null;
  site_id: string; site_name: string; form_id: string; form_name: string; updated_at: string }

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}
const org = (organizationId: string) => ({ p_organization_id: organizationId });

export const getReporting = (o: string) => rpc<Reporting>("get_health_reporting", org(o));
export const getForm = (o: string, formId: string) => rpc<Form>("get_health_report_form", { ...org(o), p_form_id: formId });
export const saveForm = (o: string, formId: string | null, rowVersion: number | null,
  definition: { name: string; data_set_uid: string | null; lines: FormLine[] }, key: string) =>
  rpc<Form>("save_health_report_form", { ...org(o), p_form_id: formId, p_row_version: rowVersion, p_definition: definition, p_idempotency_key: key });
export const createExampleForm = (o: string, key: string) =>
  rpc<Form>("create_example_health_report_form", { ...org(o), p_idempotency_key: key });
export const archiveForm = (o: string, formId: string, rowVersion: number, archived: boolean, key: string) =>
  rpc<Form>("archive_health_report_form", { ...org(o), p_form_id: formId, p_row_version: rowVersion, p_archived: archived, p_idempotency_key: key });
export const setOrgUnit = (o: string, facilityId: string, unit: string | null, key: string) =>
  rpc<{ id: string; dhis2_org_unit: string | null }>("set_facility_org_unit",
    { ...org(o), p_facility_id: facilityId, p_org_unit: unit, p_idempotency_key: key });

export const listReports = (o: string) => rpc<ReportSummary[]>("list_health_reports", { ...org(o), p_facility_id: null });
export const getReport = (o: string, reportId: string, version: number | null = null) =>
  rpc<HealthReport>("get_health_report", { ...org(o), p_report_id: reportId, p_version: version });
export const prepareReport = (o: string, facilityId: string, formId: string, period: string, key: string) =>
  rpc<HealthReport>("prepare_health_report", { ...org(o), p_facility_id: facilityId, p_form_id: formId, p_period: period, p_idempotency_key: key });
export const recountReport = (o: string, r: HealthReport, key: string) =>
  rpc<HealthReport>("recount_health_report", { ...org(o), p_report_id: r.id, p_row_version: r.row_version, p_idempotency_key: key });
export const correctValue = (o: string, r: HealthReport, lineId: string, value: number | null, reason: string | null, key: string) =>
  rpc<HealthReport>("correct_health_report_value", { ...org(o), p_report_id: r.id, p_row_version: r.row_version, p_line_id: lineId,
    p_value: value, p_reason: reason, p_idempotency_key: key });
export const approveReport = (o: string, r: HealthReport, key: string) =>
  rpc<HealthReport>("approve_health_report", { ...org(o), p_report_id: r.id, p_row_version: r.row_version, p_idempotency_key: key });
export const reviseReport = (o: string, r: HealthReport, reason: string, key: string) =>
  rpc<HealthReport>("revise_health_report", { ...org(o), p_report_id: r.id, p_row_version: r.row_version, p_reason: reason,
    p_idempotency_key: key });
export const recordExport = (o: string, reportId: string, version: number, format: "json" | "csv" | "print") =>
  rpc<{ ok: boolean }>("record_health_report_export", { ...org(o), p_report_id: reportId, p_version: version, p_format: format });

/** Months that have ended at a site, newest first: the 1st of each month, for the last two years. */
export function endedMonths(timezone: string, now = new Date(), count = 24): string[] {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
    out.push(`${y}-${String(m).padStart(2, "0")}-01`);
  }
  return out;
}
