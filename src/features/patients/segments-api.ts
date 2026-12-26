import { call } from "@/features/stock/api";
import type { CurrencyCode } from "@/lib/money";

/**
 * Backlog task 22: patient segments and News messages. Owner and clinic admin only (checked on the server).
 * A filter is a small object; the server checks it and keeps only the known keys.
 */
export type VisitFilter = "seen" | "new" | "returning" | "lapsed";
export const VISIT_FILTERS: VisitFilter[] = ["seen", "new", "returning", "lapsed"];
export interface SegmentFilter {
  visit?: VisitFilter; from?: string; to?: string; age_min?: number; age_max?: number;
  sex?: "female" | "male" | "other" | "unknown"; town?: string; service_id?: string;
  last_visit_from?: string; last_visit_to?: string;
  /** UAT-32: one patient (Send message on the record). */
  patient_id?: string;
  /** TD-292: the patients the record asks again (agreed under the reminders-only text, or to clinic messages only). */
  messages?: "ask_again";
}

export const canUseSegments = (p: Set<string> | undefined) =>
  !!p && p.has("reports.operational.read") && p.has("clinic.settings.manage") && p.has("patient.read");

/** Address parameters ↔ filter, so a filter can be linked to (from a report) and survives a refresh. */
const PARAMS: [keyof SegmentFilter, string, "text" | "number"][] = [["visit", "visit", "text"], ["from", "from", "text"], ["to", "to", "text"],
  ["age_min", "amin", "number"], ["age_max", "amax", "number"], ["sex", "sex", "text"], ["town", "town", "text"],
  ["service_id", "service", "text"], ["last_visit_from", "lvfrom", "text"], ["last_visit_to", "lvto", "text"], ["messages", "msg", "text"]];

export function filterFromParams(params: URLSearchParams): SegmentFilter {
  const f: Record<string, string | number> = {};
  for (const [key, name, kind] of PARAMS) {
    const v = params.get(name)?.trim();
    if (!v) continue;
    if (kind === "number") { const n = Number(v); if (Number.isInteger(n)) f[key] = n; } else f[key] = v;
  }
  if (f.visit && !VISIT_FILTERS.includes(f.visit as VisitFilter)) delete f.visit;
  if (f.messages && f.messages !== "ask_again") delete f.messages;
  // A period matters only for seen / new / returning (and the service).
  if (!f.visit || f.visit === "lapsed") { if (!f.service_id) { delete f.from; delete f.to; } }
  return f as SegmentFilter;
}

export function filterToParams(f: SegmentFilter): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, name] of PARAMS) out[name] = f[key] === undefined || f[key] === "" ? "" : String(f[key]);
  return out;
}

const query = (f: SegmentFilter) => new URLSearchParams(Object.entries(filterToParams(f)).filter(([, v]) => v)).toString();
/** UAT-31: the patient list with this filter (report links). */
export const segmentLink = (f: SegmentFilter) => `/patients?${query(f)}`;
/** The News page for the patients of this filter. */
export const newsLink = (f: SegmentFilter, segmentId?: string | null) =>
  `/patients/news?${query(f)}${segmentId ? `&segment=${encodeURIComponent(segmentId)}` : ""}`;

/** The keys the patient list sends as segment filters; sex and age are its own filters. */
export const MORE_KEYS = ["visit", "from", "to", "town", "service_id", "last_visit_from", "last_visit_to", "messages"] as const;
export const moreFilters = (f: SegmentFilter): SegmentFilter =>
  Object.fromEntries(MORE_KEYS.filter((k) => f[k] !== undefined).map((k) => [k, f[k]])) as SegmentFilter;

export interface SegmentPatient {
  id: string; patientNumber: string; givenNames: string; familyName: string; sex: string; dateOfBirth: string | null;
  city: string | null; lastVisit: string | null; news: "yes" | "no" | null;
}
interface Raw { [k: string]: unknown }

export const findSegmentPatients = (organizationId: string, filter: SegmentFilter, offset = 0, limit = 50) =>
  call<{ total: number; with_news: number; patients: Raw[] }>("find_segment_patients",
    { p_organization_id: organizationId, p_filter: filter, p_limit: limit, p_offset: offset })
    .then((r) => ({ total: Number(r.total), withNews: Number(r.with_news), patients: r.patients.map((p): SegmentPatient => ({
      id: String(p.id), patientNumber: String(p.patient_number), givenNames: String(p.given_names), familyName: String(p.family_name),
      sex: String(p.sex), dateOfBirth: (p.date_of_birth as string | null) ?? null, city: (p.city as string | null) ?? null,
      lastVisit: (p.last_visit as string | null) ?? null, news: (p.news as "yes" | "no" | null) ?? null })) }));

export interface Segment { id: string; name: string; filter: SegmentFilter }
export const listSegments = (organizationId: string) =>
  call<Segment[]>("list_patient_segments", { p_organization_id: organizationId });
export const saveSegment = (organizationId: string, name: string, filter: SegmentFilter, key: string) =>
  call<Segment>("save_patient_segment", { p_organization_id: organizationId, p_name: name, p_filter: filter, p_idempotency_key: key });
export const archiveSegment = (organizationId: string, segmentId: string, key: string) =>
  call("archive_patient_segment", { p_organization_id: organizationId, p_segment_id: segmentId, p_idempotency_key: key });

export interface NewsEstimate {
  matched: number; recipients: number; whatsapp: number; sms: number; costMinor: number; currency: CurrencyCode;
  budgetLeftMinor: number | null;
}
export const previewNews = (organizationId: string, filter: SegmentFilter) =>
  call<Raw>("preview_news", { p_organization_id: organizationId, p_filter: filter }).then((r): NewsEstimate => ({
    matched: Number(r.matched), recipients: Number(r.recipients), whatsapp: Number(r.whatsapp), sms: Number(r.sms),
    costMinor: Number(r.cost_minor), currency: (r.currency as CurrencyCode) ?? "XAF",
    budgetLeftMinor: r.budget_left_minor === null || r.budget_left_minor === undefined ? null : Number(r.budget_left_minor) }));

export const sendNews = (organizationId: string, filter: SegmentFilter, segmentId: string | null, body: string, expected: number,
  key: string) =>
  call<{ id: string; recipients: number }>("send_news", { p_organization_id: organizationId, p_filter: filter, p_segment_id: segmentId,
    p_body: body, p_expected_recipients: expected, p_idempotency_key: key });

export interface NewsSend {
  id: string; body: string; createdAt: string; recipients: number; costMinor: number; currency: CurrencyCode;
  segmentName: string | null; by: string | null; pending: number; skipped: number; delivered: number; failed: number;
}
export const listNewsSends = (organizationId: string) =>
  call<Raw[]>("list_news_broadcasts", { p_organization_id: organizationId }).then((rows) => rows.map((r): NewsSend => ({
    id: String(r.id), body: String(r.body), createdAt: String(r.created_at), recipients: Number(r.recipients),
    costMinor: Number(r.estimated_cost_minor), currency: (r.currency as CurrencyCode) ?? "XAF",
    segmentName: (r.segment_name as string | null) ?? null, by: (r.by as string | null) ?? null, pending: Number(r.pending),
    skipped: Number(r.skipped), delivered: Number(r.delivered), failed: Number(r.failed) })));

/** The age band of a report row as a filter (backlog task 21 bands). */
export const AGE_BANDS: Record<string, [number, number | undefined]> = {
  "0_4": [0, 4], "5_14": [5, 14], "15_24": [15, 24], "25_44": [25, 44], "45_64": [45, 64], "65_plus": [65, undefined],
};
