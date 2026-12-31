import { useCallback, useEffect, useRef, useState } from "react";
import { canSeeAppointments } from "@/features/appointments/access";
import { siteToday } from "@/features/appointments/api";
import { dayCounts, loadDay } from "@/features/today/day";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { loadFollowUps, type HomeItem } from "./follow-ups";
import { homeRole } from "./roles";
import { SETUPS } from "./setups";

/** As often as the numbers of the menu; and at once when the page is shown again. */
const REFRESH_MS = 30_000;

/** What Home shows, at the site this device works at. The numbers and the follow-ups fail apart: one never hides the other. */
export function useHome() {
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId ?? "";
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const role = homeRole(clinic?.roleKeys);
  const setup = role ? SETUPS[role] : null;
  const mayPlan = has("appointment.manage") || has("visit.assign");
  const mayFollowUp = canSeeAppointments(clinic?.permissions);
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [counts, setCounts] = useState<ReturnType<typeof dayCounts> | null>(null);
  const [items, setItems] = useState<HomeItem[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [itemsError, setItemsError] = useState<TranslationKey | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [tries, setTries] = useState(0);
  const latest = useRef(0);
  const site = sites?.find((s) => s.id === siteId);
  const timeZone = site?.timezone;

  useEffect(() => {
    if (!organizationId) return;
    loadSites(organizationId).then((list) => { setSites(list); setSiteId(rememberedSite(organizationId, list)); setError(null); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, tries]);

  const refresh = useCallback(() => {
    if (!organizationId || !siteId || !timeZone || !setup) return;
    const request = ++latest.current;
    const current = () => request === latest.current;
    const at = new Date();
    setNow(at);
    loadDay(organizationId, siteId, mayPlan).then((d) => { if (current()) { setCounts(dayCounts(d)); setError(null); } },
      // A number that can no longer be checked is not shown.
      (caught: unknown) => { if (current()) { setCounts(null); setError(errorMessageKey(caught)); } });
    if (!mayFollowUp) return;
    loadFollowUps(setup.followUps, organizationId, siteId, timeZone, siteToday(timeZone, at)).then(
      (list) => { if (current()) { setItems(list); setItemsError(null); } },
      (caught: unknown) => { if (current()) { setItems(null); setItemsError(errorMessageKey(caught)); } });
  }, [organizationId, siteId, timeZone, setup, mayPlan, mayFollowUp]);
  useRefresh(refresh, REFRESH_MS, !!siteId);

  const chooseSite = (id: string) => {
    setSiteId(id);
    setCounts(null);
    setItems(null);
    rememberSite(organizationId, id);
  };
  /** After a failure: the sites too, when they are what is missing. */
  const retry = () => (sites ? refresh() : setTries((n) => n + 1));

  return { setup, has, sites, siteId, chooseSite, timeZone, now, counts, items, error, itemsError, mayFollowUp, retry };
}
