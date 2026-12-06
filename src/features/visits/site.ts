import type { Site } from "./api";

const SITE_KEY = "qlinicpal.site";

/** The site this device works at, remembered between visits (per clinic). */
export function rememberedSite(organizationId: string, sites: Site[]): string {
  const saved = localStorage.getItem(`${SITE_KEY}.${organizationId}`);
  return sites.find((s) => s.id === saved)?.id ?? sites[0]?.id ?? "";
}
export function rememberSite(organizationId: string, siteId: string) {
  localStorage.setItem(`${SITE_KEY}.${organizationId}`, siteId);
}
