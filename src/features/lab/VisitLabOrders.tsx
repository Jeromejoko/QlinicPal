import { useEffect, useState } from "react";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { LabOrderCard } from "./LabOrderCard";
import { listVisitLabOrders, type LabOrder } from "./orders-api";

/** 06.03: what this visit sent to the clinic's lab, with each test's status. The asking doctor may cancel. */
export function VisitLabOrders({ organizationId, visitId, timezone, refreshKey }: {
  organizationId: string; visitId: string; timezone: string; refreshKey: number;
}) {
  const { t } = useI18n();
  const [orders, setOrders] = useState<LabOrder[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    listVisitLabOrders(organizationId, visitId).then(setOrders, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, visitId, refreshKey]);

  if (error) return <p className="text-sm text-danger">{t(error)}</p>;
  if (!orders || orders.length === 0) return null;
  return (
    <section aria-labelledby="visit-lab-title" className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
      data-testid="visit-lab-orders">
      <h2 id="visit-lab-title" className="font-bold">{t("labOrder.sentTitle")}</h2>
      {orders.map((o) => (
        <LabOrderCard key={`${o.id}-${o.rowVersion}`} organizationId={organizationId} order={o} timezone={timezone} canCancel={(x) => x.requestedByMe}
          onChange={(changed) => setOrders(orders.map((x) => (x.id === changed.id ? changed : x)))} />
      ))}
    </section>
  );
}
