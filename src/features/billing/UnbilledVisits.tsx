import { useCallback, useRef, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { buttonClass } from "@/components/ui/styles";
import { patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { listUnbilledVisits, UNBILLED_LIMIT, type UnbilledVisit } from "./billing-api";

/** As the list under it (UnpaidList). */
const REFRESH_MS = 5_000;

/**
 * "No bill yet", above the unpaid bills (ADR 0016): visits checked in to pay later while no price was linked. There is no
 * amount to show, so they would be forgotten. A visit leaves the list once its service is on its bill. Hidden when empty.
 */
export function UnbilledVisits({ organizationId }: { organizationId: string }) {
  const { t, locale } = useI18n();
  const ready = useI18nArea("billing");
  const [rows, setRows] = useState<UnbilledVisit[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const latest = useRef(0);
  const read = useCallback(() => {
    const request = ++latest.current;
    listUnbilledVisits(organizationId).then((list) => {
      if (request !== latest.current) return;
      setRows(list);
      setError(null);
    }, (caught: unknown) => { if (request === latest.current) setError(errorMessageKey(caught)); });
  }, [organizationId]);
  useRefresh(read, REFRESH_MS);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!ready || rows.length === 0) return null;
  const date = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" });
  const severalSites = new Set(rows.map((r) => r.facilityId)).size > 1;
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="unbilled-visits">
      <div>
        <h2 className="text-xl font-bold">{t("unbilled.title", { count: Math.min(rows.length, UNBILLED_LIMIT) })}</h2>
        <p className="text-muted">{t("unbilled.intro")}</p>
      </div>
      {rows.length > UNBILLED_LIMIT && <Alert tone="info">{t("unbilled.more", { count: UNBILLED_LIMIT })}</Alert>}
      <ul className="divide-y divide-line-soft">
        {rows.slice(0, UNBILLED_LIMIT).map((r) => (
          <li key={r.visitId} className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-testid="unbilled-visit">
            <div className="min-w-0">
              <span className="font-semibold">{patientName(r.patient)}</span>{" "}
              <span className="font-mono text-[13px] text-muted">{r.patient.patientNumber}</span>
              <span className="block text-sm text-muted">
                {[date.format(new Date(`${r.ticketDate}T00:00:00Z`)), r.serviceLabel, t(`visitType.${r.visitType}` as TranslationKey),
                  severalSites ? r.facilityName : ""].filter(Boolean).join(" · ")}
              </span>
              <span className="block text-[13px] text-muted">
                <Badge tone="warning">{t("unpaid.payLater")}</Badge>
                {(r.unpaidReason ?? r.reason) && <> {t("gateInfo.reason", {
                  reason: r.unpaidReason && r.unpaidReason !== "other" ? t(`checkIn.reason.${r.unpaidReason}`) : r.reason ?? "" })}</>}
              </span>
            </div>
            <Link to={`/finance/invoices/visits/${r.visitId}`} className={buttonClass("secondary", "sm")}
              aria-label={`${t("unbilled.open")} ${patientName(r.patient)}`}>
              {t("unbilled.open")}
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
