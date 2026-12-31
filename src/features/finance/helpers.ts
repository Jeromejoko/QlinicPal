import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { loadSites, type Site } from "@/features/visits/api";
import { useI18n } from "@/lib/i18n/context";
import type { SessionStatus } from "./cash-api";

export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A period (this month by default) and a site (or all sites). A link may choose them: `?from=&to=&site=` (09.15). */
export function usePeriod(organizationId: string | undefined) {
  const today = new Date();
  const [params] = useSearchParams();
  const asked = (key: string) => (/^\d{4}-\d{2}-\d{2}$/.test(params.get(key) ?? "") ? params.get(key) : null);
  const [from, setFrom] = useState(() => asked("from") ?? isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(() => asked("to") ?? isoDay(today));
  const [siteId, setSiteId] = useState(() => params.get("site") ?? "");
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
