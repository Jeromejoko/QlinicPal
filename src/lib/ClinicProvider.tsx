import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "./auth-context";
import { ClinicContext, type ClinicValue, type CurrentClinic, type PendingInvitation } from "./clinic-context";
import { getSupabase } from "./supabase";

interface MembershipRow {
  id: string;
  organization_id: string;
  status: "active" | "invited" | "suspended";
  organizations: { name: string; slug: string } | null;
  membership_roles: { roles: { key: string; role_permissions: { permission_key: string }[] } | null }[];
}

interface Result {
  key: string;
  value: Pick<ClinicValue, "clinic" | "invitations" | "suspended" | "error">;
}

const roleKeys = (row: MembershipRow) => row.membership_roles.flatMap((mr) => (mr.roles ? [mr.roles.key] : []));

function toClinic(row: MembershipRow | undefined): CurrentClinic | null {
  if (!row) return null;
  return {
    membershipId: row.id,
    organizationId: row.organization_id,
    name: row.organizations?.name ?? "",
    slug: row.organizations?.slug ?? "",
    roleKeys: roleKeys(row),
    permissions: new Set(
      row.membership_roles.flatMap((mr) => mr.roles?.role_permissions.map((p) => p.permission_key) ?? []),
    ),
  };
}

function toInvitation(row: MembershipRow): PendingInvitation {
  return { membershipId: row.id, clinicName: row.organizations?.name ?? "", roleKeys: roleKeys(row) };
}

/**
 * Loads the signed-in person's memberships: their active clinic (choosing between several comes later),
 * the invitations waiting for an answer, and whether they have been suspended.
 */
export function ClinicProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const userId = session?.user.id;
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  // One key per signed-in person and reload; a result for another key is stale.
  const key = userId ? `${userId}:${version}` : null;

  useEffect(() => {
    if (!key || !userId) return;
    let active = true;
    getSupabase()
      .from("memberships")
      .select(
        "id, organization_id, status, organizations(name, slug), membership_roles(roles(key, role_permissions(permission_key)))",
      )
      .eq("user_id", userId)
      .in("status", ["active", "invited", "suspended"])
      .order("created_at")
      .returns<MembershipRow[]>()
      .then(({ data, error }) => {
        if (!active) return;
        const rows = data ?? [];
        const clinic = toClinic(rows.find((r) => r.status === "active"));
        setResult({
          key,
          value: {
            clinic,
            invitations: rows.filter((r) => r.status === "invited").map(toInvitation),
            suspended: !clinic && rows.some((r) => r.status === "suspended"),
            error,
          },
        });
      });
    return () => {
      active = false;
    };
  }, [key, userId]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const current = key !== null && result?.key === key ? result.value : null;
  const value = useMemo<ClinicValue>(
    () => ({
      clinic: current?.clinic ?? null,
      invitations: current?.invitations ?? [],
      suspended: current?.suspended ?? false,
      loading: key !== null && current === null,
      error: current?.error ?? null,
      reload,
    }),
    [current, key, reload],
  );
  return <ClinicContext.Provider value={value}>{children}</ClinicContext.Provider>;
}
