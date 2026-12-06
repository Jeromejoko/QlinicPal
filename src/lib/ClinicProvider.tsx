import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "./auth-context";
import { ClinicContext, type CurrentClinic } from "./clinic-context";
import { getSupabase } from "./supabase";

interface MembershipRow {
  id: string;
  organization_id: string;
  organizations: { name: string; slug: string } | null;
  membership_roles: { roles: { key: string; role_permissions: { permission_key: string }[] } | null }[];
}

/** Loads the signed-in person's active clinic. (Choosing between several clinics comes later.) */
interface Result {
  key: string;
  clinic: CurrentClinic | null;
  error: unknown;
}

function toClinic(row: MembershipRow | undefined): CurrentClinic | null {
  if (!row) return null;
  return {
    membershipId: row.id,
    organizationId: row.organization_id,
    name: row.organizations?.name ?? "",
    slug: row.organizations?.slug ?? "",
    roleKeys: row.membership_roles.flatMap((mr) => (mr.roles ? [mr.roles.key] : [])),
    permissions: new Set(
      row.membership_roles.flatMap((mr) => mr.roles?.role_permissions.map((p) => p.permission_key) ?? []),
    ),
  };
}

/** Loads the signed-in person's active clinic. (Choosing between several clinics comes later.) */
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
        "id, organization_id, organizations(name, slug), membership_roles(roles(key, role_permissions(permission_key)))",
      )
      .eq("user_id", userId)
      .eq("status", "active")
      .order("created_at")
      .limit(1)
      .returns<MembershipRow[]>()
      .then(({ data, error }) => {
        if (active) setResult({ key, clinic: toClinic(data?.[0]), error });
      });
    return () => {
      active = false;
    };
  }, [key, userId]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const current = key !== null && result?.key === key ? result : null;
  const value = useMemo(
    () => ({
      clinic: current?.clinic ?? null,
      loading: key !== null && current === null,
      error: current?.error ?? null,
      reload,
    }),
    [current, key, reload],
  );
  return <ClinicContext.Provider value={value}>{children}</ClinicContext.Provider>;
}
