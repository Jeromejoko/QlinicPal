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
import { Letterhead } from "@/features/print/Letterhead";
import { DocumentLanguage } from "@/lib/i18n/DocumentLanguage";
import { newIdempotencyKey } from "@/lib/supabase";
import { ValuesTable } from "./ResultValues";

/** 06.12: the printable report of one order: validated tests with values; the others listed as pending. */
export function LabReportPage() {
  const { orderId = "" } = useParams();
  const navigate = useNavigate();
  const { t } = useI18n();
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

  // Dates are written in the report's language too.
  const fmt = report.language === "fr" ? "fr-CM" : "en-GB";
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
      {/* UAT-53: one language, the patient's own; it fits one A4 page when short; no diagnosis on the paper. */}
      <DocumentLanguage locale={report.language}>
        <ReportSheet report={report} when={when} />
      </DocumentLanguage>
    </div>
  );
}

/** UAT-53 / UAT-54: the printed report, in the language of its DocumentLanguage. */
function ReportSheet({ report, when }: { report: LabReport; when: (iso: string) => string }) {
  const { t } = useI18n();
  return (
    <article className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-10 text-[15px] print:gap-3 print:border-0 print:p-0 print:text-[13px]"
      data-testid="lab-report" lang={report.language}>
      <Letterhead clinicName={report.clinic.name} site={report.site} aside={(
        <div className="text-right">
          <p className="font-mono font-bold">{report.orderNumber}</p>
          <p>{t("labReport.requested", { date: when(report.createdAt) })}</p>
        </div>
      )} />
      <h1 className="text-xl font-bold uppercase tracking-wide">{t("labReport.title")}</h1>
      <div className="flex flex-wrap items-start justify-between gap-3" data-testid="report-patient">
        <div>
          <p className="text-2xl font-bold" data-testid="report-patient-name">{patientName(report)}</p>
          <p className="font-mono" data-testid="report-patient-number">{t("labReport.patientNo", { number: report.patientNumber })}</p>
          <p>{t(`patients.sex.${report.sex}` as TranslationKey)} · {patientAge(t, report)}</p>
        </div>
        <p className="sm:text-right">
          {t("labReport.prescriber")} <span className="font-semibold">{report.prescriber ?? "—"}</span>
        </p>
      </div>
      {report.results.map((r) => (
        <section key={r.itemId} className="flex flex-col gap-2 break-inside-avoid print:gap-1" aria-label={r.testName} data-testid="report-test">
          <h2 className="border-b border-line pb-1 font-bold">
            {r.testName}
            {r.specimenNumber && <span className="font-mono text-sm font-normal"> · {r.specimenNumber}</span>}
            {r.collectedAt && <span className="text-sm font-normal"> · {t("labReport.sampled", { date: when(r.collectedAt) })}</span>}
          </h2>
          <ValuesTable values={r.values} normals={report.choiceNormals[r.itemId]} />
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
      <div className="mt-4 grid grid-cols-2 gap-6 break-inside-avoid print:mt-2" data-testid="report-signature">
        <div className="flex h-28 flex-col justify-end print:h-24">
          <p className="border-t border-ink pt-2 text-center text-sm">{t("labReport.signature")}</p>
        </div>
        <div className="flex h-28 items-end justify-center rounded-lg border-2 border-dashed border-line-strong p-2 text-center text-sm text-muted print:h-24 print:border-ink print:text-ink">
          {t("labReport.stamp")}
        </div>
      </div>
      <footer className="flex flex-wrap items-end justify-between gap-4 text-[13px] text-muted print:text-[11px] print:text-ink">
        <p>{t("labReport.printed", { date: when(new Date().toISOString()) })}</p>
        <p>{t("labReport.flagsNote")}</p>
      </footer>
    </article>
  );
}
