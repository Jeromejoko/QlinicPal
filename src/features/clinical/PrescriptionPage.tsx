import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { patientAge, patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canReadClinical } from "./api";
import { getPrescription, type Prescription } from "./notes-api";
import { MedicineLine } from "./PlanEditors";

/** 05.09: the signed prescription on A4, for the patient (the app menu is hidden when printing). Opening it is audited. */
export function PrescriptionPage() {
  const { visitId = "", noteId = "" } = useParams();
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canReadClinical(clinic?.permissions);
  const [rx, setRx] = useState<Prescription | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    getPrescription(organizationId, noteId).then(setRx, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, noteId, allowed]);

  const back = <Link to={`/visits/${visitId}/notes`} className="text-sm font-semibold text-brand-hover underline">← {t("rx.back")}</Link>;
  if (clinic && !allowed) return <Navigate to="/visits" replace />;
  if (error) return <div className="flex flex-col gap-4">{back}<Alert>{t(error === "error.NOT_FOUND" ? "rx.notFound" : error)}</Alert></div>;
  if (!rx) return <p className="text-muted">{t("common.loading")}</p>;

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const day = (d: Date) => new Intl.DateTimeFormat(fmt, { dateStyle: "long", timeZone: rx.site.timezone }).format(d);
  const signed = new Date(rx.signedAt);
  const stamp = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone: rx.site.timezone }).format(signed);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {back}
        <Button onClick={() => window.print()}>{t("rx.print")}</Button>
      </div>
      <article className="flex min-h-[260mm] flex-col gap-6 rounded-lg border border-line bg-surface p-10 text-[15px] print:min-h-0 print:border-0 print:p-0"
        data-testid="prescription">
        <header className="flex flex-wrap justify-between gap-4 border-b-2 border-ink pb-4">
          <div>
            <p className="text-xl font-bold">{rx.clinic.name}</p>
            <p>{rx.site.name}</p>
            {rx.site.address && <p className="text-muted print:text-ink">{rx.site.address}</p>}
            {rx.site.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: rx.site.phone })}</p>}
          </div>
          <div className="text-right" data-testid="rx-doctor">
            <p className="font-bold">{rx.doctor.name}</p>
            {rx.doctor.jobTitle && <p>{rx.doctor.jobTitle}</p>}
            {rx.doctor.regNo && <p>{t("rx.regNo", { no: rx.doctor.regNo })}</p>}
          </div>
        </header>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-bold uppercase tracking-wide">{t("rx.title")}</h1>
          <p>{t("rx.date", { date: day(signed) })}</p>
        </div>
        <p data-testid="rx-patient">
          {t("rx.patient")} <span className="font-semibold">{patientName(rx.patient)}</span>
          {" · "}{t(`patients.sex.${rx.patient.sex}`)} · {patientAge(t, rx.patient)}
          {" · "}<span className="font-mono">{rx.patient.patientNumber}</span>
        </p>
        <ol className="flex list-decimal flex-col gap-4 pl-6">
          {rx.items.map((item, i) => (
            <li key={i} data-testid="rx-line"><span className="flex flex-col"><MedicineLine t={t} item={item} /></span></li>
          ))}
        </ol>
        {rx.advice && (
          <section>
            <p className="font-semibold">{t("rx.advice")}</p>
            <p className="whitespace-pre-wrap">{rx.advice}</p>
          </section>
        )}
        {rx.reviewInDays && (
          <p className="font-semibold">
            {t("rx.review", { n: rx.reviewInDays, date: day(new Date(signed.getTime() + rx.reviewInDays * 86_400_000)) })}
          </p>
        )}
        <footer className="mt-auto flex flex-wrap items-end justify-between gap-4 pt-10">
          <p className="text-[13px] text-muted print:text-ink">
            {t("rx.signedIn", { date: stamp })}{rx.version > 1 && ` · ${t("rx.version", { n: rx.version })}`}
          </p>
          <div className="w-64 border-t border-ink pt-2 text-center text-sm">{t("rx.signature")}</div>
        </footer>
      </article>
    </div>
  );
}
