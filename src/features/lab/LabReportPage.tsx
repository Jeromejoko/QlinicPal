import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { patientAge, patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getLabReport, recordLabDelivery, type LabReport } from "./orders-api";
import { newIdempotencyKey } from "@/lib/supabase";
import { ValuesTable } from "./ResultValues";

/** 06.12: the printable report of one order: validated tests with values; the others listed as pending. */
export function LabReportPage() {
  const { orderId = "" } = useParams();
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const [report, setReport] = useState<LabReport | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId) return;
    getLabReport(organizationId, orderId).then(setReport, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, orderId]);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!report) return <p className="text-muted">{t("common.loading")}</p>;

  // UAT-56: every print is logged (who, when), by the lab, a nurse or a doctor. It is not a handover: the lab marks the
  // result "Given to patient" (UAT-43). The report only ever shows confirmed results; one that is not complete yet is
  // still printed, but the server does not log it (NOT_VALIDATED) and nothing is shown.
  async function print() {
    if (organizationId) await recordLabDelivery(organizationId, orderId, "print", newIdempotencyKey()).catch(() => undefined);
    window.print();
  }

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const when = (iso: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone: report.site.timezone })
    .format(new Date(iso));

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline" onClick={() => void navigate(-1)}>
          ← {t("labReport.back")}
        </button>
        <Button onClick={() => void print()}>{t("labReport.print")}</Button>
      </div>
      <article className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-10 text-[15px] print:border-0 print:p-0"
        data-testid="lab-report">
        <header className="flex flex-wrap justify-between gap-4 border-b-2 border-ink pb-4">
          <div>
            <p className="text-xl font-bold">{report.clinic.name}</p>
            <p>{report.site.name}</p>
            {report.site.address && <p className="text-muted print:text-ink">{report.site.address}</p>}
            {report.site.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: report.site.phone })}</p>}
          </div>
          <div className="text-right">
            <p className="font-mono font-bold">{report.orderNumber}</p>
            <p>{t("labReport.requested", { date: when(report.createdAt) })}</p>
          </div>
        </header>
        <h1 className="text-2xl font-bold uppercase tracking-wide">{t("labReport.title")}</h1>
        <div className="grid gap-1 sm:grid-cols-2">
          <p>
            {t("rx.patient")} <span className="font-semibold">{patientName(report)}</span>
            {" · "}{t(`patients.sex.${report.sex}` as TranslationKey)} · {patientAge(t, report)}
            {" · "}<span className="font-mono">{report.patientNumber}</span>
          </p>
          <p className="sm:text-right">
            {t("labReport.prescriber")} <span className="font-semibold">{report.prescriber ?? "—"}</span>
          </p>
          {report.clinicalInfo && <p className="sm:col-span-2">{t("labOrder.clinicalInfo")} : {report.clinicalInfo}</p>}
        </div>
        {report.results.map((r) => (
          <section key={r.itemId} className="flex flex-col gap-2 break-inside-avoid" aria-label={r.testName} data-testid="report-test">
            <h2 className="border-b border-line pb-1 font-bold">
              {r.testName}
              {r.specimenNumber && <span className="font-mono text-sm font-normal"> · {r.specimenNumber}</span>}
              {r.collectedAt && <span className="text-sm font-normal"> · {t("labReport.sampled", { date: when(r.collectedAt) })}</span>}
            </h2>
            <ValuesTable values={r.values} />
            {r.comment && <p className="text-sm">{t("labResult.comment")} : {r.comment}</p>}
            <p className="text-sm text-muted print:text-ink">
              {t("labResult.validatedBy", { name: r.validatedByName, date: when(r.validatedAt) })}
              {r.correcting && ` · ${t("labReport.correcting")}`}
            </p>
          </section>
        ))}
        {report.results.length === 0 && <p className="text-muted">{t("labReport.none")}</p>}
        {report.pending.length > 0 && (
          <p className="text-sm"><span className="font-semibold">{t("labReport.pending")} :</span> {report.pending.join(", ")}</p>
        )}
        <footer className="mt-6 flex flex-wrap items-end justify-between gap-4 text-[13px] text-muted print:text-ink">
          <p>{t("labReport.printed", { date: when(new Date().toISOString()) })}</p>
          <p>{t("labReport.flagsNote")}</p>
        </footer>
      </article>
    </div>
  );
}
