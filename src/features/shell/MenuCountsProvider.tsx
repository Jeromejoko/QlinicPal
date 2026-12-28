import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { useRefresh } from "@/lib/use-refresh";
import { COUNTED, loadMenuCounts, MenuCountsContext, NO_COUNTS, type MenuCounts } from "./menu-counts";

const REFRESH_MS = 30_000;

/**
 * The menu's numbers, at the site this device works at. Read again every 30 seconds, when the page comes back into view
 * and when another page is opened. When they cannot be read the menu keeps working with the last ones.
 */
export function MenuCountsProvider({ pathname, children }: { pathname: string; children: ReactNode }) {
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const wanted = !!organizationId && COUNTED.some((k) => clinic.permissions.has(k));
  const [sites, setSites] = useState<{ organizationId: string; list: Site[] } | null>(null);
  const [read, setRead] = useState<{ organizationId: string; counts: MenuCounts } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    loadSites(organizationId!).then((list) => { if (live) setSites({ organizationId: organizationId!, list }); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, wanted]);

  const refresh = useCallback(() => {
    if (!wanted || sites?.organizationId !== organizationId) return;
    // Read each time: the site can be changed on Today.
    const site = rememberedSite(organizationId!, sites!.list);
    if (!site) return;
    const request = ++latest.current;
    loadMenuCounts(organizationId!, site).then((counts) => {
      if (request === latest.current) setRead({ organizationId: organizationId!, counts });
    }, () => undefined);
  }, [organizationId, wanted, sites]);
  useRefresh(refresh, REFRESH_MS, wanted && !!sites);
  const page = useRef(pathname);
  useEffect(() => {
    if (page.current === pathname) return;
    page.current = pathname;
    refresh();
  }, [pathname, refresh]);

  const counts = wanted && read?.organizationId === organizationId ? read!.counts : NO_COUNTS;
  const value = useMemo(() => ({ counts, refresh }), [counts, refresh]);
  return <MenuCountsContext value={value}>{children}</MenuCountsContext>;
}
