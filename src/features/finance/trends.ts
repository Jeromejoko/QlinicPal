import { getSupabase } from "@/lib/supabase";

/**
 * How many payments were taken today: the cashier's own, or the whole site's for who reads the finance reports. Never the amount: a
 * cashier counts the drawer without knowing what it should hold (07.05).
 */
export async function paymentsToday(organizationId: string, siteId: string): Promise<number> {
  const { data, error } = await getSupabase().rpc("today_trends", { p_organization_id: organizationId, p_facility_id: siteId });
  if (error) throw error;
  return Number((data as { payments?: { today?: number | string } }).payments?.today ?? 0);
}
