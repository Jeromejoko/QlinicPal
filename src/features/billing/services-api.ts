import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";
export { canSeePrices } from "@/features/finance/access";

/** 04.01 / 04.02: the clinic's billable services and their prices. */
export const SERVICE_CATEGORIES = [
  "consultation", "procedure", "nursing", "laboratory", "imaging", "medication", "other",
] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

export interface Service {
  id: string;
  name: string;
  code: string | null;
  category: ServiceCategory;
  archived: boolean;
  rowVersion: number;
  amountMinor: number | null;
  currency: CurrencyCode | null;
  priceSince: string | null;
  priceSetBy: string | null;
}

export interface PriceChange { amountMinor: number; currency: CurrencyCode; validFrom: string; setBy: string | null }

interface ServiceJson { id: string; name: string; code: string | null; category: ServiceCategory; archived: boolean;
  row_version: number; amount_minor: number | null; currency: CurrencyCode | null; price_since: string | null; price_set_by: string | null }
const toService = (s: ServiceJson): Service => ({
  id: s.id, name: s.name, code: s.code, category: s.category, archived: s.archived, rowVersion: s.row_version,
  // bigint arrives as a number for any realistic price (below 2^53).
  amountMinor: s.amount_minor === null ? null : Number(s.amount_minor), currency: s.currency,
  priceSince: s.price_since, priceSetBy: s.price_set_by,
});

export async function listServices(organizationId: string, includeArchived = false): Promise<Service[]> {
  const { data, error } = await getSupabase().rpc("list_services", {
    p_organization_id: organizationId, p_include_archived: includeArchived,
  });
  if (error) throw error;
  return ((data ?? []) as ServiceJson[]).map(toService);
}

export async function createService(
  organizationId: string, s: { name: string; code: string; category: ServiceCategory; amountMinor: number }, idempotencyKey: string,
): Promise<Service> {
  const { data, error } = await getSupabase().rpc("create_service", {
    p_organization_id: organizationId, p_name: s.name, p_code: s.code.trim() || null, p_category: s.category,
    p_amount_minor: s.amountMinor, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toService(data as ServiceJson);
}

export async function updateService(
  organizationId: string, current: Service, s: { name: string; code: string | null; category: ServiceCategory; archived: boolean },
  idempotencyKey: string,
): Promise<Service> {
  const { data, error } = await getSupabase().rpc("update_service", {
    p_organization_id: organizationId, p_service_id: current.id, p_row_version: current.rowVersion,
    p_name: s.name, p_code: s.code?.trim() || null, p_category: s.category, p_archived: s.archived,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toService(data as ServiceJson);
}

export async function setServicePrice(organizationId: string, current: Service, amountMinor: number, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("set_service_price", {
    p_organization_id: organizationId, p_service_id: current.id, p_row_version: current.rowVersion,
    p_amount_minor: amountMinor, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toService(data as ServiceJson);
}

export async function listServicePrices(organizationId: string, serviceId: string): Promise<PriceChange[]> {
  const { data, error } = await getSupabase().rpc("list_service_prices", {
    p_organization_id: organizationId, p_service_id: serviceId,
  });
  if (error) throw error;
  return ((data ?? []) as { amount_minor: number; currency: CurrencyCode; valid_from: string; set_by: string | null }[])
    .map((p) => ({ amountMinor: Number(p.amount_minor), currency: p.currency, validFrom: p.valid_from, setBy: p.set_by }));
}

/** Backlog task 8: the service billed at check-in for each type of visit ("lab only" visits bill their tests). */
export const CHECK_IN_VISIT_TYPES = ["consultation", "follow_up", "emergency", "procedure", "imaging_only"] as const;
export type CheckInVisitType = (typeof CHECK_IN_VISIT_TYPES)[number];
export type CheckInServices = Partial<Record<CheckInVisitType, string>>;

const toCheckInServices = (rows: { visit_type: CheckInVisitType; service_id: string }[]): CheckInServices =>
  Object.fromEntries(rows.map((r) => [r.visit_type, r.service_id]));

export async function listCheckInServices(organizationId: string): Promise<CheckInServices> {
  const { data, error } = await getSupabase().rpc("list_visit_type_services", { p_organization_id: organizationId });
  if (error) throw error;
  return toCheckInServices((data ?? []) as { visit_type: CheckInVisitType; service_id: string }[]);
}

export async function setCheckInService(
  organizationId: string, visitType: CheckInVisitType, serviceId: string | null, idempotencyKey: string,
): Promise<CheckInServices> {
  const { data, error } = await getSupabase().rpc("set_visit_type_service", {
    p_organization_id: organizationId, p_visit_type: visitType, p_service_id: serviceId, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toCheckInServices((data ?? []) as { visit_type: CheckInVisitType; service_id: string }[]);
}
