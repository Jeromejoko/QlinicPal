import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { FlagBadge } from "./FlagBadge";
import { listPatientLabResults, type LabOrder } from "./orders-api";
import { ValuesTable } from "./ResultValues";

type Row = LabOrder & { timezone: string; facilityName: string };

/** 06.13: the patient's validated lab results, newest first. Opened on demand (it is written to the access list). */
export function PatientLabResults({ organizationId, patientId, onOpened }: {
  organizationId: string; patientId: string; onOpened?: () => void;
}) {
  const { t, locale } = useI18n();
  const [orders, setOrders] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      setOrders(await listPatientLabResults(organizationId, patientId));
      onOpened?.();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const day = (o: Row) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: o.timezone })
    .format(new Date(o.createdAt));
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="patient-lab-results">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{t("labResults.title")}</h2>
        {!orders && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void open()}>{t("labResults.show")}</Button>}
      </div>
      {error && <p className="text-sm text-danger" role="alert">{t(error)}</p>}
      {orders && orders.length === 0 && <p className="text-muted">{t("labResults.none")}</p>}
      {orders?.map((o) => (
        <section key={o.id} className="flex flex-col gap-3 border-t border-line-soft pt-3 first-of-type:border-t-0"
          aria-label={o.orderNumber}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">{day(o)} · <span className="font-mono">{o.orderNumber}</span>
              <span className="font-normal text-muted"> · {o.facilityName}</span></p>
            <Link to={`/lab/orders/${o.id}/report`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("labReport.open")}</Link>
          </div>
          {o.results.map((r) => (
            <div key={r.itemId} className="flex flex-col gap-1">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                {r.testName} <FlagBadge flag={r.flag} />
                {r.correcting && <span className="text-sm font-normal text-muted">{t("labReport.correcting")}</span>}
              </p>
              <ValuesTable values={r.values} />
            </div>
          ))}
        </section>
      ))}
    </Card>
  );
}
