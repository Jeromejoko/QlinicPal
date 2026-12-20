import type { Route } from "@playwright/test";
import { USER, type MockState } from "./mock-supabase";

// 11.12 (docs/feature-specs/11.12-dhis2-reporting.md): the government reporting commands, simplified. The real counting,
// locking and rights are tested against PostgreSQL in tests/db/health-reports.test.ts; this only lets the screens be
// driven. Synthetic data only: counts, no patients.

type Rec = Record<string, unknown>;
export interface MockGovLine { id: string; position: number; name: string; data_element_uid: string | null;
  category_option_combo_uid: string | null; rule: Rec | null }
export interface MockGovForm { id: string; name: string; data_set_uid: string | null; is_example: boolean; archived: boolean;
  row_version: number; updated_at: string; lines: MockGovLine[] }
export interface MockGovVersion { version: number; status: "draft" | "approved"; lines: Rec[]; warnings: Rec; counted_at: string;
  prepared_at: string; approved_at: string | null; approved_by: string | null; reason: string | null }
export interface MockGovReport { id: string; facility_id: string; form_id: string; period: string; current_version: number;
  row_version: number; updated_at: string; versions: MockGovVersion[] }
export interface MockGov { units: Record<string, string | null>; forms: MockGovForm[]; reports: MockGovReport[];
  /** What each counted line gives, by line name (else 4). */ counts?: Record<string, number>; exports: Rec[] }

export const DHIS2_RPCS = ["get_health_reporting", "get_health_report_form", "save_health_report_form", "create_example_health_report_form",
  "archive_health_report_form", "set_facility_org_unit", "list_health_reports", "get_health_report", "prepare_health_report",
  "recount_health_report", "correct_health_report_value", "approve_health_report", "revise_health_report", "record_health_report_export"];

const UID = /^[A-Za-z][A-Za-z0-9]{10}$/;
let seq = 0;
const newId = (p: string) => `${p}-${++seq}`;

export function dhis2Rpc(route: Route, state: MockState, name: string, body: Rec) {
  const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json({ code: "P0001", message: code, details: null, hint: null }, 400);
  const gov = (state.gov ??= { units: {}, forms: [], reports: [], exports: [] });
  if (!(state.permissions ?? []).includes("report.government.manage")) return fail("PERMISSION_DENIED");
  const sites = [state.facility, ...(state.otherSites ?? [])] as { id: string; name: string; code: string; timezone?: string; row_version?: number }[];
  const site = (id: string) => sites.find((s) => s.id === id);
  const formJson = (f: MockGovForm) => f;
  const reportJson = (r: MockGovReport, version?: number | null) => {
    const s = site(r.facility_id)!;
    const f = gov.forms.find((x) => x.id === r.form_id)!;
    const v = r.versions.find((x) => x.version === (version ?? r.current_version))!;
    return {
      id: r.id, period: r.period, current_version: r.current_version, row_version: r.row_version,
      site: { id: s.id, name: s.name, code: s.code, timezone: s.timezone ?? "Africa/Douala", dhis2_org_unit: gov.units[s.id] ?? null },
      form: { id: f.id, name: f.name, data_set_uid: f.data_set_uid, is_example: f.is_example },
      versions: [...r.versions].reverse().map((x) => ({ version: x.version, status: x.status, prepared_at: x.prepared_at,
        prepared_by: USER.fullName, approved_at: x.approved_at, approved_by: x.approved_by, reason: x.reason })),
      version: v,
    };
  };
  const count = (f: MockGovForm, before: Rec[] = []) => f.lines.map((l) => {
    const kept = before.find((b) => b.id === l.id && b.reason);
    return { ...l, computed: l.rule ? (gov.counts?.[l.name] ?? 4) : null, value: kept?.value ?? null, reason: kept?.reason ?? null,
      corrected_by: kept?.corrected_by ?? null, corrected_at: kept?.corrected_at ?? null };
  });
  const findReport = () => gov.reports.find((r) => r.id === body.p_report_id);
  const locked = (r: MockGovReport) => r.row_version !== body.p_row_version ? "CONFLICT" : null;
  const current = (r: MockGovReport) => r.versions.find((v) => v.version === r.current_version)!;
  const bump = (r: MockGovReport) => { r.row_version += 1; r.updated_at = new Date().toISOString(); };
  const setLines = (f: MockGovForm, lines: Rec[]) => {
    f.lines = lines.map((l, i) => ({ id: String(l.id ?? newId("line")), position: i + 1, name: String(l.name),
      data_element_uid: (l.data_element_uid as string | null) ?? null, category_option_combo_uid: (l.category_option_combo_uid as string | null) ?? null,
      rule: (l.rule as Rec | null) ?? null }));
  };

  switch (name) {
    case "get_health_reporting":
      return json({
        forms: gov.forms.map((f) => ({ id: f.id, name: f.name, data_set_uid: f.data_set_uid, is_example: f.is_example, archived: f.archived,
          row_version: f.row_version, lines: f.lines.length, covered: f.lines.filter((l) => l.rule).length })),
        sites: sites.map((s) => ({ id: s.id, name: s.name, code: s.code, timezone: s.timezone ?? "Africa/Douala",
          dhis2_org_unit: gov.units[s.id] ?? null, row_version: s.row_version ?? 1 })),
        can_approve: (state.roleKey ?? "owner") === "owner",
      });
    case "get_health_report_form": {
      const f = gov.forms.find((x) => x.id === body.p_form_id);
      return f ? json(formJson(f)) : fail("NOT_FOUND");
    }
    case "set_facility_org_unit": {
      const unit = body.p_org_unit === null ? null : String(body.p_org_unit);
      if (unit !== null && !UID.test(unit)) return fail("INVALID_ORG_UNIT");
      if (unit && Object.entries(gov.units).some(([id, u]) => u === unit && id !== body.p_facility_id)) return fail("ORG_UNIT_TAKEN");
      gov.units[String(body.p_facility_id)] = unit;
      return json({ id: body.p_facility_id, dhis2_org_unit: unit });
    }
    case "create_example_health_report_form": {
      const f: MockGovForm = { id: newId("form"), name: "Rapport mensuel d'activités (exemple)", data_set_uid: null, is_example: true,
        archived: false, row_version: 1, updated_at: new Date().toISOString(), lines: [] };
      setLines(f, [
        { name: "Consultations — femmes 5 ans et plus", rule: { counter: "visits", visit_types: ["consultation"], sex: "female", age_min_months: 60 } },
        { name: "Paludisme confirmé", rule: { counter: "diagnoses", icd10: ["B50-B54"], certainty: "confirmed" } },
        { name: "Tests de dépistage rapide du paludisme réalisés", rule: null },
      ]);
      gov.forms.push(f);
      return json(formJson(f));
    }
    case "save_health_report_form": {
      const def = body.p_definition as { name: string; data_set_uid: string | null; lines: Rec[] };
      if (def.lines.some((l) => (l.data_element_uid && !UID.test(String(l.data_element_uid))))) return fail("INVALID_UID");
      let f = gov.forms.find((x) => x.id === body.p_form_id);
      if (!f) {
        f = { id: newId("form"), name: def.name, data_set_uid: def.data_set_uid, is_example: false, archived: false, row_version: 0,
          updated_at: "", lines: [] };
        gov.forms.push(f);
      } else if (f.row_version !== body.p_row_version) return fail("CONFLICT");
      Object.assign(f, { name: def.name, data_set_uid: def.data_set_uid, row_version: f.row_version + 1, updated_at: new Date().toISOString() });
      setLines(f, def.lines);
      return json(formJson(f));
    }
    case "archive_health_report_form": {
      const f = gov.forms.find((x) => x.id === body.p_form_id);
      if (!f) return fail("NOT_FOUND");
      Object.assign(f, { archived: Boolean(body.p_archived), row_version: f.row_version + 1 });
      return json(formJson(f));
    }
    case "list_health_reports":
      return json([...gov.reports].sort((a, b) => b.period.localeCompare(a.period)).map((r) => {
        const v = current(r);
        return { id: r.id, period: r.period, current_version: r.current_version, status: v.status, approved_at: v.approved_at,
          site_id: r.facility_id, site_name: site(r.facility_id)!.name, form_id: r.form_id,
          form_name: gov.forms.find((f) => f.id === r.form_id)!.name, updated_at: r.updated_at };
      }));
    case "get_health_report": {
      const r = findReport();
      return r ? json(reportJson(r, body.p_version as number | null)) : fail("NOT_FOUND");
    }
    case "prepare_health_report": {
      const f = gov.forms.find((x) => x.id === body.p_form_id);
      if (!f || !site(String(body.p_facility_id))) return fail("NOT_FOUND");
      if (!f.lines.length) return fail("EMPTY_FORM");
      let r = gov.reports.find((x) => x.facility_id === body.p_facility_id && x.form_id === f.id && x.period === body.p_period);
      if (!r) {
        const at = new Date().toISOString();
        r = { id: newId("report"), facility_id: String(body.p_facility_id), form_id: f.id, period: String(body.p_period), current_version: 1,
          row_version: 1, updated_at: at, versions: [{ version: 1, status: "draft", lines: count(f), warnings: { uncoded_diagnoses: 1, no_birth_date: 0, imported_patients: 3 },
            counted_at: at, prepared_at: at, approved_at: null, approved_by: null, reason: null }] };
        gov.reports.push(r);
      }
      return json(reportJson(r));
    }
    case "recount_health_report":
    case "correct_health_report_value":
    case "approve_health_report":
    case "revise_health_report": {
      const r = findReport();
      if (!r) return fail("NOT_FOUND");
      if (name === "approve_health_report" && (state.roleKey ?? "owner") !== "owner") return fail("PERMISSION_DENIED");
      const conflict = locked(r);
      if (conflict) return fail(conflict);
      const v = current(r);
      if (name === "revise_health_report") {
        if (v.status !== "approved") return fail("REPORT_NOT_APPROVED");
        const why = String(body.p_reason ?? "").trim();
        if (why.length < 3) return fail("INVALID_REASON");
        const at = new Date().toISOString();
        r.versions.push({ ...v, version: v.version + 1, status: "draft", lines: count(gov.forms.find((f) => f.id === r.form_id)!, v.lines),
          counted_at: at, prepared_at: at, approved_at: null, approved_by: null, reason: why });
        r.current_version += 1;
      } else {
        if (v.status !== "draft") return fail("REPORT_APPROVED");
        if (name === "recount_health_report") v.lines = count(gov.forms.find((f) => f.id === r.form_id)!, v.lines);
        if (name === "approve_health_report") Object.assign(v, { status: "approved", approved_at: new Date().toISOString(), approved_by: USER.fullName });
        if (name === "correct_health_report_value") {
          const line = v.lines.find((l) => l.id === body.p_line_id);
          if (!line) return fail("NOT_FOUND");
          if (body.p_value === null) Object.assign(line, { value: null, reason: null, corrected_by: null, corrected_at: null });
          else {
            const n = Number(body.p_value);
            if (!Number.isInteger(n) || n < 0 || n > 9999999) return fail("INVALID_VALUE");
            const why = String(body.p_reason ?? "").trim();
            if (why.length < 3) return fail("INVALID_REASON");
            Object.assign(line, { value: n, reason: why, corrected_by: USER.fullName, corrected_at: new Date().toISOString() });
          }
        }
      }
      bump(r);
      return json(reportJson(r));
    }
    case "record_health_report_export": {
      const r = findReport();
      if (!r) return fail("NOT_FOUND");
      const v = r.versions.find((x) => x.version === body.p_version);
      if (body.p_format !== "print" && v?.status !== "approved") return fail("REPORT_NOT_APPROVED");
      if (body.p_format !== "print" && !gov.units[r.facility_id]) return fail("ORG_UNIT_MISSING");
      gov.exports.push(body);
      return json({ ok: true });
    }
  }
  return fail("NOT_FOUND");
}
