import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

/**
 * The main role of a member; null: the usual order; undefined: it cannot be read, as on a database older than this app (TD-344).
 * It only orders Home, so not knowing it never stops anyone. Asked for apart, so that an older database still opens the clinic.
 */
export async function loadMainRole(organizationId: string, membershipId: string): Promise<string | null | undefined> {
  const { data, error } = await getSupabase().from("memberships").select("main_role_key")
    .eq("organization_id", organizationId).eq("id", membershipId).returns<{ main_role_key: string | null }[]>();
  return error ? undefined : data?.[0]?.main_role_key;
}

export async function setMainRole(organizationId: string, membershipId: string, roleKey: string | null) {
  const { error } = await getSupabase().rpc("set_member_main_role", { p_organization_id: organizationId, p_membership_id: membershipId,
    p_role_key: roleKey, p_idempotency_key: newIdempotencyKey() });
  if (error) throw error;
}
