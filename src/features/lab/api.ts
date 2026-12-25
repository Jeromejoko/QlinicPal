import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";
import { definitionJson } from "./lab-format";
import { canSeeLabTests } from "@/features/finance/access";

/** 06.01 / 06.02 / 06.09: the laboratory's tests, what each measures, units, reference ranges and price. */
export const SECTIONS = ["haematology", "biochemistry", "parasitology", "microbiology", "serology", "urine_stool", "hormones", "other"] as const;
export type Section = (typeof SECTIONS)[number];
export const SAMPLE_TYPES = ["blood", "serum", "plasma", "urine", "stool", "swab", "sputum", "csf", "other"] as const;
export type SampleType = (typeof SAMPLE_TYPES)[number];
export const PARAMETER_KINDS = ["number", "choice", "text"] as const;
export type ParameterKind = (typeof PARAMETER_KINDS)[number];
export const RANGE_SEXES = ["any", "male", "female"] as const;
export type RangeSex = (typeof RANGE_SEXES)[number];

export interface ReferenceRange {
  sex: RangeSex;
  ageFromDays: number;
  ageToDays: number | null;
  low: number | null;
  high: number | null;
  criticalLow: number | null;
  criticalHigh: number | null;
}

export interface LabParameter {
  key: string;
  name: string;
  kind: ParameterKind;
  unit?: string;
  decimals?: number;
  ranges?: ReferenceRange[];
  choices?: string[];
  abnormal?: string[];
}

export interface LabTestDefinition {
  name: string;
  code: string | null;
  section: Section;
  sampleType: SampleType;
  turnaroundHours: number | null;
  serviceId: string | null;
  parameters: LabParameter[];
}

export interface LabTest extends LabTestDefinition {
  id: string;
  archived: boolean;
  serviceName: string | null;
  amountMinor: number | null;
  currency: CurrencyCode | null;
  updatedAt: string;
  updatedByName: string | null;
  rowVersion: number;
  /** UAT-50: it has a price (0 = free), so it can be ordered. */
  orderable: boolean;
  /** UAT-51: times ordered in the last 90 days, for the picker. */
  recentOrders: number;
}

/** UAT-48: a lab service with a price but no test behind it. */
export interface UnlinkedLabService { id: string; name: string; code: string | null; amountMinor: number; currency: CurrencyCode }

interface RangeJson { sex: RangeSex; age_from_days: number; age_to_days: number | null; low: number | null; high: number | null;
  critical_low: number | null; critical_high: number | null }
interface ParameterJson { key: string; name: string; kind: ParameterKind; unit?: string; decimals?: number; ranges?: RangeJson[];
  choices?: string[]; abnormal?: string[] }
interface LabTestJson { id: string; name: string; code: string | null; section: Section; sample_type: SampleType;
  turnaround_hours: number | null; service_id: string | null; parameters: ParameterJson[]; archived: boolean; service_name: string | null;
  amount_minor: number | null; currency: CurrencyCode | null; updated_at: string; updated_by_name: string | null; row_version: number;
  orderable?: boolean; recent_orders?: number }

const num = (v: number | string | null) => (v === null ? null : Number(v));
const toParameter = (p: ParameterJson): LabParameter => ({
  key: p.key, name: p.name, kind: p.kind,
  ...(p.kind === "number" ? { unit: p.unit ?? "", decimals: p.decimals ?? 0, ranges: (p.ranges ?? []).map((r) => ({
    sex: r.sex, ageFromDays: r.age_from_days, ageToDays: r.age_to_days, low: num(r.low), high: num(r.high),
    criticalLow: num(r.critical_low), criticalHigh: num(r.critical_high) })) } : {}),
  ...(p.kind === "choice" ? { choices: p.choices ?? [], abnormal: p.abnormal ?? [] } : {}),
});
const toTest = (t: LabTestJson): LabTest => ({
  id: t.id, name: t.name, code: t.code, section: t.section, sampleType: t.sample_type, turnaroundHours: t.turnaround_hours,
  serviceId: t.service_id, parameters: t.parameters.map(toParameter), archived: t.archived, serviceName: t.service_name,
  amountMinor: t.amount_minor === null ? null : Number(t.amount_minor), currency: t.currency, updatedAt: t.updated_at,
  updatedByName: t.updated_by_name, rowVersion: t.row_version,
  orderable: t.orderable ?? (!t.archived && t.amount_minor !== null), recentOrders: Number(t.recent_orders ?? 0),
});

export async function listLabTests(organizationId: string, includeArchived = false): Promise<LabTest[]> {
  const { data, error } = await getSupabase().rpc("list_lab_tests", { p_organization_id: organizationId, p_include_archived: includeArchived });
  if (error) throw error;
  return ((data ?? []) as LabTestJson[]).map(toTest);
}

export async function listLabServicesWithoutTest(organizationId: string): Promise<UnlinkedLabService[]> {
  const { data, error } = await getSupabase().rpc("list_lab_services_without_test", { p_organization_id: organizationId });
  if (error) throw error;
  return ((data ?? []) as { id: string; name: string; code: string | null; amount_minor: number; currency: CurrencyCode }[])
    .map((s) => ({ id: s.id, name: s.name, code: s.code, amountMinor: Number(s.amount_minor), currency: s.currency }));
}

export async function createLabTest(organizationId: string, d: LabTestDefinition, idempotencyKey: string): Promise<LabTest> {
  const { data, error } = await getSupabase().rpc("create_lab_test", { p_organization_id: organizationId,
    p_definition: definitionJson(d), p_idempotency_key: idempotencyKey });
  if (error) throw error;
  return toTest(data as LabTestJson);
}

export async function updateLabTest(organizationId: string, current: LabTest, d: LabTestDefinition, archived: boolean,
  idempotencyKey: string): Promise<LabTest> {
  const { data, error } = await getSupabase().rpc("update_lab_test", { p_organization_id: organizationId, p_test_id: current.id,
    p_row_version: current.rowVersion, p_definition: definitionJson(d), p_archived: archived, p_idempotency_key: idempotencyKey });
  if (error) throw error;
  return toTest(data as LabTestJson);
}

/** Who sees the Laboratory menu. Every member may read the catalogue; the server checks every change. */
export const canSeeLab = canSeeLabTests;

/** Lab redesign: a test's price from now on (Lab prices role, owner, or whoever manages all prices). */
export async function setLabTestPrice(organizationId: string, testId: string, amountMinor: number, idempotencyKey: string): Promise<LabTest> {
  const { data, error } = await getSupabase().rpc("set_lab_test_price", { p_organization_id: organizationId, p_test_id: testId,
    p_price_minor: amountMinor, p_idempotency_key: idempotencyKey });
  if (error) throw error;
  return toTest(data as LabTestJson);
}

export const canSetLabPrices = (p: Set<string> | undefined) => !!p && (p.has("lab.price.manage") || p.has("price.manage"));
