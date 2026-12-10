import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { FlagBadge } from "./FlagBadge";
import { LabOrderCard } from "./LabOrderCard";
import { ValuesTable } from "./ResultValues";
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
    <section aria-labelledby="visit-lab-title" className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-4"
      data-testid="visit-lab-orders">
      <h2 id="visit-lab-title" className="font-bold">{t("labOrder.sentTitle")}</h2>
      {orders.map((o) => (
        <Fragment key={`${o.id}-${o.rowVersion}`}>
          <LabOrderCard organizationId={organizationId} order={o} timezone={timezone} canCancel={(x) => x.requestedByMe}
            onChange={(changed) => setOrders(orders.map((x) => (x.id === changed.id ? { ...changed, results: x.results } : x)))} />
          {o.results.length > 0 && (
            <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3" data-testid="visit-lab-results">
              {o.results.map((r) => (
                <div key={r.itemId} className="flex flex-col gap-1" aria-label={t("labResult.formFor", { test: r.testName })} role="group">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">
                    {r.testName} <FlagBadge flag={r.flag} />
                    {r.correcting && <span className="text-sm font-normal text-muted">{t("labReport.correcting")}</span>}
                  </p>
                  <ValuesTable values={r.values} />
                  {r.comment && <p className="text-sm"><span className="text-muted">{t("labResult.comment")} : </span>{r.comment}</p>}
                </div>
              ))}
              <Link to={`/lab/orders/${o.id}/report`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("labReport.open")}</Link>
            </div>
          )}
        </Fragment>
      ))}
    </section>
  );
}
