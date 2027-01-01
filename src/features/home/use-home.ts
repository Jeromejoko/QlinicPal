import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { siteToday } from "@/features/appointments/api";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { FOLLOW_UPS, loadFollowUps, type HomeItem } from "./follow-ups";
import { homeReader } from "./reader";
import { homeRoles } from "./roles";
import { ACTIONS, NUMBERS, setupFor, splitActions, type ActionKey, type HomeValue, type NumberKey } from "./setups";

/** As often as the numbers of the menu; and at once when the page is shown again. */
const REFRESH_MS = 30_000;

/** What Home shows, at the site this device works at. The numbers and the follow-ups fail apart: one never hides the other. */
export function useHome() {
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId ?? "";
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const roleKeys = clinic?.roleKeys;
  const me = clinic?.membershipId ?? "";
  const mainRole = clinic?.mainRole;
  const setup = useMemo(() => setupFor(homeRoles(roleKeys, mainRole)), [roleKeys, mainRole]);
  const kinds = useMemo(() => setup?.followUps.filter((k) => FOLLOW_UPS[k].show(has)) ?? [], [setup, has]);
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [values, setValues] = useState<Partial<Record<NumberKey, HomeValue>>>({});
  /** Where an action starts today: the next patient, request or ticket. */
  const [next, setNext] = useState<Partial<Record<ActionKey, string>>>({});
  const [items, setItems] = useState<HomeItem[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [itemsError, setItemsError] = useState<TranslationKey | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [tries, setTries] = useState(0);
  const latest = useRef(0);
  const site = sites?.find((s) => s.id === siteId);
  const timeZone = site?.timezone;
  const severalSites = (sites?.length ?? 0) > 1;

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
    const reader = homeReader({ organizationId, siteId, severalSites, timeZone, today: siteToday(timeZone, at), has, me });
    void Promise.allSettled(setup.numbers.map((key) => NUMBERS[key].read(reader))).then((results) => {
      if (!current()) return;
      // A number that can no longer be checked is not shown.
      setValues(Object.fromEntries(results.flatMap((r, i) => (r.status === "fulfilled" ? [[setup.numbers[i]!, r.value]] : []))));
      const failed = results.find((r) => r.status === "rejected");
      setError(failed ? errorMessageKey(failed.reason) : null);
    });
    const { main } = splitActions(setup.actions, has);
    const find = main && (ACTIONS[main] as { next?: (r: typeof reader) => Promise<string | null> }).next;
    // Without it the action opens the list.
    if (main && find) find(reader).then((to) => { if (current()) setNext(to ? { [main]: to } : {}); }, () => { if (current()) setNext({}); });
    if (kinds.length === 0) return;
    loadFollowUps(kinds, reader).then(
      (list) => { if (current()) { setItems(list); setItemsError(null); } },
      (caught: unknown) => { if (current()) { setItems(null); setItemsError(errorMessageKey(caught)); } });
  }, [organizationId, siteId, severalSites, timeZone, setup, kinds, has, me]);
  useRefresh(refresh, REFRESH_MS, !!siteId);

  const chooseSite = (id: string) => {
    setSiteId(id);
    setValues({});
    setNext({});
    setItems(null);
    rememberSite(organizationId, id);
  };
  /** After a failure: the sites too, when they are what is missing. */
  const retry = () => (sites ? refresh() : setTries((n) => n + 1));

  return { setup, has, sites, siteId, chooseSite, timeZone, now, values, next, items, error, itemsError, mayFollowUp: kinds.length > 0, retry };
}
