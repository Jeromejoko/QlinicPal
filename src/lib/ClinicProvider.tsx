import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "./auth-context";
import type { CurrencyCode } from "./money";
import { useI18n } from "./i18n/context";
import { ClinicContext, type ClinicValue, type CurrentClinic, type PendingInvitation } from "./clinic-context";
import { getSupabase } from "./supabase";
import { setClinicCountry } from "./clinic-country";

interface MembershipRow {
  id: string;
  organization_id: string;
  main_role_key?: string | null;
  status: "active" | "invited" | "suspended";
  organizations: { name: string; slug: string; logo_path: string | null; default_locale: "fr-CM" | "en-CM"; default_currency?: string;
    require_second_factor?: boolean; country_code?: string | null } | null;
  membership_roles: {
    roles: {
      key: string;
      role_permissions: { permission_key: string; permissions: { requires_second_factor: boolean } | null }[];
    } | null;
  }[];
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
    logoPath: row.organizations?.logo_path ?? null,
    defaultLocale: row.organizations?.default_locale ?? "fr-CM",
    defaultCurrency: (row.organizations?.default_currency ?? "XAF") as CurrencyCode,
    countryCode: row.organizations?.country_code ?? "CM",
    roleKeys: roleKeys(row),
    mainRole: row.main_role_key ?? null,
    permissions: new Set(
      row.membership_roles.flatMap((mr) => mr.roles?.role_permissions.map((p) => p.permission_key) ?? []),
    ),
    requireSecondFactor: row.organizations?.require_second_factor ?? false,
    needsSecondFactor: (row.organizations?.require_second_factor ?? false) && row.membership_roles.some((mr) =>
      mr.roles?.role_permissions.some((p) => p.permissions?.requires_second_factor) ?? false),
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
        "id, organization_id, status, main_role_key, organizations(name, slug, logo_path, default_locale, default_currency, require_second_factor, country_code), membership_roles(roles(key, role_permissions(permission_key, permissions(requires_second_factor))))",
      )
      .eq("user_id", userId)
      .in("status", ["active", "invited", "suspended"])
      .order("created_at")
      .returns<MembershipRow[]>()
      .then(({ data, error }) => {
        if (!active) return;
        const rows = data ?? [];
        const clinic = toClinic(rows.find((r) => r.status === "active"));
        setClinicCountry(clinic?.countryCode);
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

  // While reloading, keep showing the same person's previous result so pages are not torn down.
  const current = userId && result?.key.startsWith(`${userId}:`) ? result.value : null;

  // People who never picked a language see the app in their clinic's language.
  const { adoptDefault } = useI18n();
  const clinicLocale = current?.clinic?.defaultLocale;
  useEffect(() => {
    if (clinicLocale) adoptDefault(clinicLocale === "en-CM" ? "en" : "fr");
  }, [clinicLocale, adoptDefault]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const value = useMemo<ClinicValue>(
    () => ({
      clinic: current?.clinic ?? null,
      invitations: current?.invitations ?? [],
      suspended: current?.suspended ?? false,
      // A stale "no clinic" answer could send the person to the wrong page, so wait for the fresh one.
      loading: key !== null && (current === null || (result?.key !== key && !current.clinic)),
      error: current?.error ?? null,
      reload,
    }),
    [current, key, result?.key, reload],
  );
  return <ClinicContext.Provider value={value}>{children}</ClinicContext.Provider>;
}
