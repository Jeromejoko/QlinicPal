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


/**
 * UAT-40: the steps of a request, the same on the worklist and on the request page, in this order: Waiting for payment,
 * Take sample, Enter result, Check result, Give result. A request still to be paid before its sample (not urgent) waits
 * for payment (UAT-41).
 */
export const LAB_STEPS = ["to_pay", "to_sample", "in_progress", "to_validate", "done"] as const;
export type LabStep = (typeof LAB_STEPS)[number];
export const labStepOf = (o: { stage: string; payFirst: boolean }): LabStep | "cancelled" =>
  o.stage === "to_sample" && o.payFirst ? "to_pay" : (o.stage as LabStep | "cancelled");

/** UAT-46: the lab confirms normal results; a doctor confirms the others (abnormal, critical, or not compared). */
export const needsDoctor = (flag: string | null) => flag !== "normal";
