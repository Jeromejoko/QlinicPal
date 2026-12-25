import { useCallback, useEffect, useState } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { loadSites } from "@/features/visits/api";
import { rememberedSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { LabRequestCard } from "./LabWorklistPage";
import { listLabToConfirm, type WorklistOrder } from "./orders-api";

/**
 * UAT-46: results the lab entered that are not normal wait for a doctor. Critical first, then urgent, then oldest.
 * Each card opens the request, where the doctor checks and confirms each result.
 */
export function LabConfirmPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.result.confirm_abnormal") ?? false;
  const [siteId, setSiteId] = useState("");
  const [timezone, setTimezone] = useState("Africa/Douala");
  const [orders, setOrders] = useState<WorklistOrder[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((sites) => {
      const id = rememberedSite(organizationId, sites);
      setSiteId(id);
      setTimezone(sites.find((s) => s.id === id)?.timezone ?? "Africa/Douala");
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  const load = useCallback(() => {
    if (!organizationId || !siteId) return;
    listLabToConfirm(organizationId, siteId).then((o) => { setOrders(o); setError(null); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);
  useRefresh(load, 30_000, Boolean(siteId));

  if (clinic && !allowed) return <Navigate to="/" replace />;
  if (!ready) return <p className="text-muted">{t("common.loading")}</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{t("labx.toConfirmTitle")}</h1>
        <p className="text-sm text-muted">{t("labx.toConfirmHint")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {orders === null && !error && <p className="text-muted">{t("common.loading")}</p>}
      {orders?.length === 0 && <p className="text-muted" data-testid="lab-confirm-empty">{t("labx.toConfirmEmpty")}</p>}
      {orders && orders.length > 0 && (
        <ul className="flex flex-col gap-3" data-testid="lab-confirm-list">
          {orders.map((o) => <li key={o.id}><LabRequestCard order={o} timezone={timezone} /></li>)}
        </ul>
      )}
    </div>
  );
}
