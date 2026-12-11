/** Which Today a person sees (UX restructure PR 6 and Today layout), from their permissions; the first that fits wins. */
export type TodayRole = "manager" | "doctor" | "nurse" | "lab" | "cashier" | "reception" | "stock" | "member";

export function todayRole(p: Set<string> | undefined): TodayRole {
  if (!p) return "member";
  if (p.has("clinic.settings.manage")) return "manager";
  // Nurses also write (nursing) notes; only doctors end a consultation (docs/04).
  if (p.has("visit.close_clinical")) return "doctor";
  if (p.has("triage.record")) return "nurse";
  if (p.has("lab.worklist.read")) return "lab";
  if (p.has("invoice.read") && (p.has("payment.record") || p.has("cash_session.open"))) return "cashier";
  if (p.has("queue.manage") || p.has("visit.checkin") || p.has("patient.create")) return "reception";
  if (p.has("stock.movement.post") || p.has("procurement.manage")) return "stock";
  return "member";
}
