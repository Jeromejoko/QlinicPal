import { listSchedules } from "@/features/appointments/api";
import { loadSites } from "@/features/visits/api";

/**
 * Appointments v2: doctors and nurses who have no working hours at any site, so cannot be booked. Reading the hours needs
 * the calendar rights; sites the viewer may not read are skipped, and with none readable nobody is flagged.
 */
export async function notBookableIds(organizationId: string): Promise<Set<string>> {
  const sites = await loadSites(organizationId);
  const lists = await Promise.all(sites.map((s) => listSchedules(organizationId, s.id).catch(() => null)));
  const seen = new Map<string, boolean>();
  for (const list of lists) {
    for (const p of list ?? []) seen.set(p.membershipId, (seen.get(p.membershipId) ?? false) || (p.schedule?.blocks.length ?? 0) > 0);
  }
  return new Set([...seen].filter(([, has]) => !has).map(([id]) => id));
}
