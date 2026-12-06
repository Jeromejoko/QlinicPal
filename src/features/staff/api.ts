import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

/** The standard roles, in the order shown to people (docs/04-Roles-and-Permissions.md). */
export const ROLE_KEYS = [
  "owner",
  "clinic_admin",
  "receptionist",
  "cashier",
  "nurse",
  "doctor",
  "lab_technician",
  "inventory_officer",
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export type MemberStatus = "invited" | "active" | "suspended" | "removed";

export interface StaffMember {
  id: string;
  userId: string;
  fullName: string;
  jobTitle: string | null;
  status: MemberStatus;
  roleKeys: string[];
}

interface Row {
  id: string;
  user_id: string;
  status: MemberStatus;
  job_title: string | null;
  profiles: { full_name: string } | null;
  membership_roles: { roles: { key: string } | null }[];
}

export async function loadStaff(organizationId: string): Promise<{ members: StaffMember[]; siteCount: number }> {
  const supabase = getSupabase();
  const [members, sites] = await Promise.all([
    supabase
      .from("memberships")
      .select("id, user_id, status, job_title, profiles!memberships_user_id_fkey(full_name), membership_roles(roles(key))")
      .eq("organization_id", organizationId)
      .neq("status", "removed")
      .order("created_at")
      .returns<Row[]>(),
    supabase.from("facilities").select("id").eq("organization_id", organizationId).is("archived_at", null),
  ]);
  if (members.error) throw members.error;
  if (sites.error) throw sites.error;
  return {
    siteCount: sites.data?.length ?? 0,
    members: (members.data ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      fullName: row.profiles?.full_name ?? "",
      jobTitle: row.job_title,
      status: row.status,
      roleKeys: sortRoles(row.membership_roles.flatMap((mr) => (mr.roles ? [mr.roles.key] : []))),
    })),
  };
}

export function sortRoles(keys: string[]): string[] {
  const order = (key: string) => {
    const index = (ROLE_KEYS as readonly string[]).indexOf(key);
    return index === -1 ? ROLE_KEYS.length : index;
  };
  return [...keys].sort((a, b) => order(a) - order(b));
}

export async function setMemberRoles(organizationId: string, membershipId: string, roleKeys: string[]) {
  const { error } = await getSupabase().rpc("set_member_roles", {
    p_organization_id: organizationId,
    p_membership_id: membershipId,
    p_role_keys: roleKeys,
    p_idempotency_key: newIdempotencyKey(),
  });
  if (error) throw error;
}

export async function setMemberStatus(organizationId: string, membershipId: string, status: "active" | "suspended") {
  const { error } = await getSupabase().rpc("set_member_status", {
    p_organization_id: organizationId,
    p_membership_id: membershipId,
    p_status: status,
    p_idempotency_key: newIdempotencyKey(),
  });
  if (error) throw error;
}
