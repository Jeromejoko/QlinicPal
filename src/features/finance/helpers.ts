import { useEffect, useState } from "react";
import { loadSites, type Site } from "@/features/visits/api";
import { useI18n } from "@/lib/i18n/context";
import type { SessionStatus } from "./cash-api";

/** /finance: the first part the person may use. */
export function financeHome(permissions: Set<string> | undefined) {
  if (permissions?.has("cash_session.open")) return "/finance/cash";
  if (permissions?.has("cash_session.reconcile") || permissions?.has("finance.reports.read")) return "/finance/sessions";
  if (permissions?.has("expense.create") || permissions?.has("expense.approve")) return "/finance/expenses";
  if (permissions?.has("data.export")) return "/finance/reports";
  return "/dashboard";
}

export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A period (this month by default) and a site (or all sites). */
export function usePeriod(organizationId: string | undefined) {
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(isoDay(today));
  const [siteId, setSiteId] = useState("");
  const [sites, setSites] = useState<Site[]>([]);
  useEffect(() => {
    if (organizationId) loadSites(organizationId).then(setSites, () => setSites([]));
  }, [organizationId]);
  return { from, setFrom, to, setTo, siteId, setSiteId, sites };
}

export const STATUS_TONE: Record<SessionStatus, "brand" | "danger" | "success"> = { open: "brand", closed: "danger", reconciled: "success" };

export function useWhen() {
  const { locale } = useI18n();
  return (iso: string, timeZone: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
}
