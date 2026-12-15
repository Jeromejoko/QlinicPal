import { useEffect, useState } from "react";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import type { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";

/** The site chosen on this device, shared by the worklist and the history. */
export function useLabSite() {
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.worklist.read") ?? false;
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((s) => { setSites(s); setSiteId(rememberedSite(organizationId, s)); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);
  const choose = (id: string) => { setSiteId(id); if (organizationId) rememberSite(organizationId, id); };
  const timezone = sites?.find((s) => s.id === siteId)?.timezone ?? "Africa/Douala";
  return { sites, siteId, choose, timezone, error };
}

/** Who asked: the doctor of the consultation, or a walk-in (with the outside doctor's name if any). */
export function requesterLabel(t: ReturnType<typeof useI18n>["t"], o: { source: string; prescriber: string | null }) {
  if (o.source === "consultation") return t("labx.orderedBy", { name: o.prescriber ?? "" });
  if (o.source === "external" && o.prescriber) return t("labx.outsideDoctor", { name: o.prescriber });
  return t("labx.walkIn");
}

