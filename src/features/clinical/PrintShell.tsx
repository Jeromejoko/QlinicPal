import type { ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { patientAge, patientName } from "@/features/patients/format";
import { useI18n } from "@/lib/i18n/context";
import type { Prescription } from "./notes-api";

/** The A4 page shared by printed clinical documents (05.09-05.13): letterhead, title, patient, signature. */
export function PrintShell({ doc, title, back, children, testId }: {
  doc: Pick<Prescription, "clinic" | "site" | "doctor" | "patient" | "signedAt" | "version">;
  title: string; back: string; children: ReactNode; testId: string;
}) {
  const { t, locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const signed = new Date(doc.signedAt);
  const day = new Intl.DateTimeFormat(fmt, { dateStyle: "long", timeZone: doc.site.timezone }).format(signed);
  const stamp = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone: doc.site.timezone }).format(signed);
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link to={back} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("rx.back")}</Link>
        <Button onClick={() => window.print()}>{t("rx.print")}</Button>
      </div>
      <article className="flex min-h-[260mm] flex-col gap-6 rounded-lg border border-line bg-surface p-10 text-[15px] print:min-h-0 print:border-0 print:p-0"
        data-testid={testId}>
        <header className="flex flex-wrap justify-between gap-4 border-b-2 border-ink pb-4">
          <div>
            <p className="text-xl font-bold">{doc.clinic.name}</p>
            <p>{doc.site.name}</p>
            {doc.site.address && <p className="text-muted print:text-ink">{doc.site.address}</p>}
            {doc.site.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: doc.site.phone })}</p>}
          </div>
          <div className="text-right" data-testid="doc-doctor">
            <p className="font-bold">{doc.doctor.name}</p>
            {doc.doctor.jobTitle && <p>{doc.doctor.jobTitle}</p>}
            {doc.doctor.regNo && <p>{t("rx.regNo", { no: doc.doctor.regNo })}</p>}
          </div>
        </header>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-bold uppercase tracking-wide">{title}</h1>
          <p>{t("rx.date", { date: day })}</p>
        </div>
        <p data-testid="doc-patient">
          {t("rx.patient")} <span className="font-semibold">{patientName(doc.patient)}</span>
          {" · "}{t(`patients.sex.${doc.patient.sex}`)} · {patientAge(t, doc.patient)}
          {" · "}<span className="font-mono">{doc.patient.patientNumber}</span>
        </p>
        {children}
        <footer className="mt-auto flex flex-wrap items-end justify-between gap-4 pt-10">
          <p className="text-[13px] text-muted print:text-ink">
            {t("rx.signedIn", { date: stamp })}{doc.version > 1 && ` · ${t("rx.version", { n: doc.version })}`}
          </p>
          <div className="w-64 border-t border-ink pt-2 text-center text-sm">{t("rx.signature")}</div>
        </footer>
      </article>
    </div>
  );
}
