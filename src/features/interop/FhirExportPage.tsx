import { PageHeader } from "@/components/ui/PageHeader";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { vitalsText } from "@/features/clinical/note-format";
import { patientAge, patientName } from "@/features/patients/format";
import { EXPORT_REASONS, type ExportReason } from "@/features/patients/record-export-api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import { isTranslationKey, type TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { recordToBundle } from "../../../supabase/functions/_shared/fhir/to-fhir";
import { canExportFhir } from "./access";
import { exportPatientFhir, fhirBaseUrl, type FhirExport } from "./fhir-api";

/**
 * 11.13: one patient's whole record as a FHIR R4 file, and a printable referral summary, from one audited request.
 * The rights are data.export + patient.record.export + clinical access (ADR 0010); the server checks them again.
 */
export function FhirExportPage() {
  const { patientId = "" } = useParams();
  const { t } = useI18n();
  const { clinic } = useClinic();
  const [reason, setReason] = useState<ExportReason | null>(null);
  const [data, setData] = useState<FhirExport | null>(null);
  const [printing, setPrinting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const back = `/patients/${patientId}`;

  if (clinic && !canExportFhir(clinic.permissions)) return <Navigate to={back} replace />;

  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (!clinic || !reason) return;
    setBusy(true);
    setError(null);
    try {
      setData(await exportPatientFhir(clinic.organizationId, patientId, reason));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const backLink = <Link to={back} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("rp.back")}</Link>;
  if (data && printing) {
    return (
      <ReferralSummary data={data} top={(
        <button type="button" onClick={() => setPrinting(false)} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">
          {t("fhir.backToExport")}
        </button>
      )} />
    );
  }

  const bundle = data ? recordToBundle(data, fhirBaseUrl(data.organization.id)) : null;
  function download() {
    if (!data || !bundle) return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/fhir+json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${data.patient.patient_number}-fhir.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <PageHeader title={t("fhir.title")} back={backLink}><p className="w-full text-muted">{t("fhir.intro")}</p></PageHeader>
      <Card className="flex flex-col gap-4 p-5">
        {!data && (
          <form onSubmit={(e) => void prepare(e)} className="flex flex-col gap-4" aria-label={t("fhir.title")}>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 font-semibold">{t("fhir.reasonQuestion")}</legend>
              {EXPORT_REASONS.map((r) => (
                <label key={r} className="flex min-h-11 items-center gap-3 text-[15px]">
                  <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-5" />
                  {t(`rp.reason.${r}`)}
                </label>
              ))}
            </fieldset>
            <p className="text-sm text-muted">{t("fhir.logged")}</p>
            {error && <Alert>{t(error)}</Alert>}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={!reason || busy}>{busy ? t("common.loading") : t("fhir.prepare")}</Button>
              <Link to={back} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline">{t("common.cancel")}</Link>
            </div>
          </form>
        )}
        {data && bundle && (
          <div className="flex flex-col gap-4" data-testid="fhir-ready">
            <Alert tone="info">{t("fhir.ready", { count: bundle.entry.length })}</Alert>
            <div className="flex flex-wrap gap-3">
              <Button onClick={download} data-testid="fhir-download">{t("fhir.download")}</Button>
              <Button variant="secondary" onClick={() => setPrinting(true)} data-testid="fhir-print">{t("fhir.printSummary")}</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function Section({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section className="flex flex-col gap-2 break-inside-avoid-page" data-testid={testId}>
      <h2 className="border-b border-line pb-1 text-lg font-bold print:border-ink">{title}</h2>
      {children}
    </section>
  );
}

const latest = <T,>(items: T[], at: (item: T) => string, n = 10) => [...items].sort((a, b) => at(b).localeCompare(at(a))).slice(0, n);

/** A4 summary for a referral: who the patient is and what the next doctor needs first. Print to PDF from the browser. */
function ReferralSummary({ data: r, top }: { data: FhirExport; top: ReactNode }) {
  const { t, locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const site = r.facilities.find((f) => f.id === r.patient.registered_facility_id) ?? r.facilities[0];
  const tz = site?.timezone ?? "Africa/Douala";
  const day = (iso: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: tz }).format(new Date(iso));
  const plainDay = (d: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const none = <p className="text-muted print:text-ink">{t("fhir.sum.none")}</p>;
  const p = r.patient;
  const people = new Map(r.practitioners.map((x) => [x.id, x.name]));
  const vitals = latest(r.vitals.filter((v) => !v.struck), (v) => v.recorded_at, 1)[0];
  const many = (n: number) => n > 10 && <p className="text-sm text-muted print:text-ink">{t("fhir.sum.recent")}</p>;
  const label = (key: string, fallback: string) => (isTranslationKey(key) ? t(key) : fallback);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {top}
        <Button onClick={() => window.print()}>{t("rx.print")}</Button>
      </div>
      <article className="flex flex-col gap-6 rounded-lg border border-line bg-surface p-10 text-[15px] print:border-0 print:p-0" data-testid="referral-summary">
        <header className="flex flex-wrap justify-between gap-4 border-b-2 border-ink pb-4">
          <div>
            <p className="text-xl font-bold">{r.organization.name}</p>
            {site && site.name !== r.organization.name && <p>{site.name}</p>}
            {site?.address && <p className="text-muted print:text-ink">{site.address}</p>}
            {site?.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: site.phone })}</p>}
          </div>
          <p className="self-start rounded border-2 border-ink px-3 py-1 text-sm font-bold uppercase">{t("rp.confidential")}</p>
        </header>
        <div>
          <h1 className="text-2xl font-bold">{t("fhir.sum.title")}</h1>
          <p className="mt-2 text-lg font-semibold">{patientName({ familyName: p.family_name, givenNames: p.given_names })}</p>
          <p className="text-muted print:text-ink">
            {[p.patient_number, t(`patients.sex.${p.sex}`),
              p.date_of_birth ? `${t("fhir.sum.born", { date: plainDay(p.date_of_birth) })}${p.dob_is_estimated ? ` ${t("fhir.sum.estimated")}` : ""}` : null,
              p.date_of_birth ? patientAge(t, { dateOfBirth: p.date_of_birth, dobIsEstimated: p.dob_is_estimated }) : null,
              p.phone_primary ? formatPhone(p.phone_primary) : null].filter(Boolean).join(" · ")}
          </p>
        </div>

        <Section title={t("fhir.sum.allergies")} testId="sum-allergies">
          {r.allergies.length === 0 ? none : (
            <ul className="list-disc pl-5">
              {r.allergies.map((a) => (
                <li key={a.id}><span className="font-semibold">{a.label}</span> · {t(`severity.${a.severity}`)}{a.detail ? ` · ${a.detail}` : ""}</li>
              ))}
            </ul>
          )}
        </Section>

        <Section title={t("fhir.sum.diagnoses")} testId="sum-diagnoses">
          {r.conditions.length === 0 ? none : (
            <ul className="list-disc pl-5">
              {latest(r.conditions, (c) => c.recorded_at).map((c) => (
                <li key={c.id}>
                  <span className="font-semibold">{c.label}</span>{c.code ? ` (${c.code})` : ""} · {t(`fhir.sum.${c.certainty}`)} · {day(c.recorded_at)}
                </li>
              ))}
            </ul>
          )}
          {many(r.conditions.length)}
        </Section>

        <Section title={t("fhir.sum.medicines")} testId="sum-medicines">
          {r.medications.length === 0 ? none : (
            <ul className="list-disc pl-5">
              {latest(r.medications, (m) => m.authored_at).map((m) => (
                <li key={m.id}>
                  <span className="font-semibold">{[m.medicine, m.strength].filter(Boolean).join(" ")}</span>
                  {" — "}{[m.dose, m.frequency, m.duration_days ? t("notes.rx.forDays", { n: m.duration_days }) : null].filter(Boolean).join(", ")}
                  {" · "}{day(m.authored_at)}
                </li>
              ))}
            </ul>
          )}
          {many(r.medications.length)}
        </Section>

        <Section title={t("fhir.sum.vitals")} testId="sum-vitals">
          {vitals ? <p>{day(vitals.recorded_at)} · {vitalsText(t, locale, vitals)}</p> : none}
        </Section>

        <Section title={t("fhir.sum.lab")} testId="sum-lab">
          {r.lab_reports.length === 0 ? none : (
            <ul className="flex flex-col gap-2">
              {latest(r.lab_reports, (l) => l.validated_at).map((l) => (
                <li key={l.id}>
                  <p className="font-semibold">{l.test} · {day(l.validated_at)}</p>
                  <p>{l.values.filter((v) => v.value !== null && v.value !== "")
                    .map((v) => `${v.name}: ${v.value}${v.unit ? ` ${v.unit}` : ""}${v.flag && v.flag !== "normal" ? ` (${label(`labResult.flag.${v.flag}`, v.flag)})` : ""}`)
                    .join(" · ")}</p>
                  {l.comment && <p className="text-muted print:text-ink">{l.comment}</p>}
                </li>
              ))}
            </ul>
          )}
          {many(r.lab_reports.length)}
        </Section>

        <Section title={t("fhir.sum.visits")} testId="sum-visits">
          {r.encounters.length === 0 ? none : (
            <ul className="list-disc pl-5">
              {latest(r.encounters, (e) => e.checked_in_at).map((e) => (
                <li key={e.id}>
                  {day(e.checked_in_at)} · {t(`visitType.${e.visit_type}`)}{e.facility_name ? ` · ${e.facility_name}` : ""}
                  {e.assigned_id && people.get(e.assigned_id) ? ` · ${people.get(e.assigned_id)}` : ""}
                </li>
              ))}
            </ul>
          )}
          {many(r.encounters.length)}
        </Section>

        <footer className="flex flex-col gap-6 border-t border-line pt-4 text-sm print:border-ink">
          <p>{t("fhir.sum.preparedBy", { name: r.exported_by, date: day(r.generated_at) })}</p>
          <p className="pt-8">{t("fhir.sum.signature")}: ________________________________</p>
        </footer>
      </article>
    </div>
  );
}
