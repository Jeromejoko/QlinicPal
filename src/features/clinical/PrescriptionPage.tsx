import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canReadClinical } from "./api";
import { getPrescription, type Prescription } from "./notes-api";
import { MedicineLine } from "./PlanEditors";
import { PrintShell } from "./PrintShell";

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

  const back = <Link to={`/visits/${visitId}/notes`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("rx.back")}</Link>;
  if (clinic && !allowed) return <Navigate to="/visits" replace />;
  if (error) return <div className="flex flex-col gap-4">{back}<Alert>{t(error === "error.NOT_FOUND" ? "rx.notFound" : error)}</Alert></div>;
  if (!rx) return <p className="text-muted">{t("common.loading")}</p>;

  const day = (d: Date) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "long", timeZone: rx.site.timezone })
    .format(d);
  return (
    <PrintShell doc={rx} title={t("rx.title")} back={`/visits/${visitId}/notes`} testId="prescription">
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
          {t("rx.review", { n: rx.reviewInDays, date: day(new Date(new Date(rx.signedAt).getTime() + rx.reviewInDays * 86_400_000)) })}
        </p>
      )}
    </PrintShell>
  );
}
