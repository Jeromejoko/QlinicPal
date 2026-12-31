import type { VisitCard } from "@/features/visits/board";
import { getSupabase } from "@/lib/supabase";

/** A doctor's or nurse's own day (my_clinical_day): never what a note says. */
export interface MyDay {
  /** My notes that are not signed, once the patient has gone. */
  notes: { noteId: string; visitId: string; day: string; familyName: string | null; givenNames: string | null }[];
  /** The visits of today I finished, or whose consultation I wrote. */
  seen: string[];
}
interface MyDayJson { notes: { note_id: string; visit_id: string; day: string; family_name: string | null; given_names: string | null }[]; seen: string[] }

/** Null on a database older than this app (TD-340). */
export async function loadMyDay(organizationId: string, siteId: string): Promise<MyDay | null> {
  const { data, error } = await getSupabase().rpc("my_clinical_day", { p_organization_id: organizationId, p_facility_id: siteId });
  if (error?.code === "PGRST202") return null;
  if (error) throw error;
  const r = data as MyDayJson;
  return { seen: r.seen, notes: r.notes.map((n) => ({ noteId: n.note_id, visitId: n.visit_id, day: n.day, familyName: n.family_name, givenNames: n.given_names })) };
}

/**
 * "Only mine", the same on Home and on Today (`?mine=1`): waiting for me, or for no doctor yet; with me; seen by me.
 * Without `seen` (an older database), a finished visit is mine when it was assigned to me.
 */
export function isMine(v: Pick<VisitCard, "id" | "stage" | "assigned" | "withMembershipId">, me: string, seen: readonly string[] | null): boolean {
  switch (v.stage) {
    case "waiting": return !v.assigned || v.assigned.membershipId === me;
    case "with_doctor": return v.withMembershipId === me;
    case "done": return seen ? seen.includes(v.id) : v.assigned?.membershipId === me;
    default: return true;
  }
}
