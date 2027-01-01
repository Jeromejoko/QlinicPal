import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

/** The standard roles, in the order shown to people (docs/04-Roles-and-Permissions.md). */
export const ROLE_KEYS = [
  "owner",
  "clinic_admin",
  "receptionist",
  "cashier",
  "discount_approver",
  "refund_approver",
  "nurse",
  "doctor",
  "lab_technician",
  "lab_payments",
  "lab_prices",
  "register_import",
  "pharmacist",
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
  /** Leads on their Home; null: the usual order. Never a permission. */
  mainRole: string | null;
  specialtyIds: string[];
}

export interface Specialty {
  id: string;
  name: string;
  archived: boolean;
}

interface Row {
  id: string;
  user_id: string;
  status: MemberStatus;
  job_title: string | null;
  main_role_key: string | null;
  profiles: { full_name: string } | null;
  membership_roles: { roles: { key: string } | null }[];
  membership_specialties: { specialty_id: string }[];
}

export async function loadStaff(
  organizationId: string,
): Promise<{ members: StaffMember[]; siteCount: number; specialties: Specialty[] }> {
  const supabase = getSupabase();
  const [members, sites, specialties] = await Promise.all([
    supabase
      .from("memberships")
      .select(
        "id, user_id, status, job_title, main_role_key, profiles!memberships_user_id_fkey(full_name), membership_roles(roles(key)), membership_specialties(specialty_id)",
      )
      .eq("organization_id", organizationId)
      .neq("status", "removed")
      .order("created_at")
      .returns<Row[]>(),
    supabase.from("facilities").select("id").eq("organization_id", organizationId).is("archived_at", null),
    supabase.from("specialties").select("id, name, archived_at").eq("organization_id", organizationId).order("name"),
  ]);
  if (members.error) throw members.error;
  if (sites.error) throw sites.error;
  if (specialties.error) throw specialties.error;
  return {
    specialties: (specialties.data ?? []).map((s: { id: string; name: string; archived_at: string | null }) => ({
      id: s.id, name: s.name, archived: s.archived_at !== null,
    })),
    siteCount: sites.data?.length ?? 0,
    members: (members.data ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      fullName: row.profiles?.full_name ?? "",
      jobTitle: row.job_title,
      status: row.status,
      mainRole: row.main_role_key,
      roleKeys: sortRoles(row.membership_roles.flatMap((mr) => (mr.roles ? [mr.roles.key] : []))),
      specialtyIds: (row.membership_specialties ?? []).map((ms) => ms.specialty_id),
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

/** One of the person's roles; null: the usual order. Each change is logged. */
export async function setMemberMainRole(organizationId: string, membershipId: string, roleKey: string | null) {
  const { error } = await getSupabase().rpc("set_member_main_role", { p_organization_id: organizationId, p_membership_id: membershipId,
    p_role_key: roleKey, p_idempotency_key: newIdempotencyKey() });
  if (error) throw error;
}

export async function setMemberSpecialties(organizationId: string, membershipId: string, specialtyIds: string[]) {
  const { error } = await getSupabase().rpc("set_member_specialties", {
    p_organization_id: organizationId,
    p_membership_id: membershipId,
    p_specialty_ids: specialtyIds,
    p_idempotency_key: newIdempotencyKey(),
  });
  if (error) throw error;
}

/** "removed" on an invited person cancels the invitation. */
export async function setMemberStatus(
  organizationId: string,
  membershipId: string,
  status: "active" | "suspended" | "removed",
) {
  const { error } = await getSupabase().rpc("set_member_status", {
    p_organization_id: organizationId,
    p_membership_id: membershipId,
    p_status: status,
    p_idempotency_key: newIdempotencyKey(),
  });
  if (error) throw error;
}

export interface InviteInput {
  email: string;
  fullName: string;
  jobTitle: string;
  roleKeys: string[];
}

/** "email_sent": a new account was created and emailed. "existing_account": they see it at next sign-in. */
export type InviteDelivery = "email_sent" | "existing_account";

/**
 * Invite a person by email through the invite-staff server function (it needs the service role to
 * create accounts, which the browser must never hold). Throws an Error whose message is a stable code.
 */
export async function inviteStaff(organizationId: string, input: InviteInput, idempotencyKey: string): Promise<InviteDelivery> {
  const { data, error } = await getSupabase().functions.invoke<{ delivery: InviteDelivery }>("invite-staff", {
    body: {
      organization_id: organizationId,
      email: input.email.trim(),
      full_name: input.fullName.trim(),
      job_title: input.jobTitle.trim() || null,
      role_keys: input.roleKeys,
      idempotency_key: idempotencyKey,
      redirect_to: `${window.location.origin}/welcome`,
    },
  });
  if (error) {
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const body = (await context.json().catch(() => null)) as { error?: string } | null;
      if (body?.error) throw new Error(body.error);
    }
    throw error;
  }
  return data?.delivery ?? "email_sent";
}
