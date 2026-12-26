import { PageHeader } from "@/components/ui/PageHeader";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MEASURES } from "@/features/clinical/api";
import { PART_TITLE, vitalsText } from "@/features/clinical/note-format";
import { NOTE_PARTS, type VitalsSet } from "@/features/clinical/notes-api";
import { PlanView } from "@/features/clinical/PlanEditors";
import { FlagBadge } from "@/features/lab/FlagBadge";
import { ValuesTable } from "@/features/lab/ResultValues";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import { isTranslationKey, type TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { patientAge, patientName } from "./format";
import { canExportRecord, EXPORT_REASONS, exportPatientRecord, type ExportReason, type PatientRecordExport } from "./record-export-api";

/**
 * TD-171: the patient's whole record on paper, for a patient's request for their record or a transfer of care.
 * The reason is asked first; the server writes the audit event before it returns anything.
 */
export function RecordPrintPage() {
  const { patientId = "" } = useParams();
  const { t } = useI18n();
  const { clinic } = useClinic();
  const [reason, setReason] = useState<ExportReason | null>(null);
  const [record, setRecord] = useState<PatientRecordExport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const back = `/patients/${patientId}`;

  if (clinic && !canExportRecord(clinic.permissions)) return <Navigate to={back} replace />;

  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (!clinic || !reason) return;
    setBusy(true);
    setError(null);
    try {
      setRecord(await exportPatientRecord(clinic.organizationId, patientId, reason));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const backLink = <Link to={back} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("rp.back")}</Link>;
  if (!record) {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <PageHeader title={t("rp.button")} back={backLink} />
        <Card className="flex flex-col gap-4 p-5">
          <form onSubmit={(e) => void prepare(e)} className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 font-semibold">{t("rp.reasonQuestion")}</legend>
              {EXPORT_REASONS.map((r) => (
                <label key={r} className="flex min-h-11 items-center gap-3 text-[15px]">
                  <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-5" />
                  {t(`rp.reason.${r}`)}
                </label>
              ))}
            </fieldset>
            <p className="text-sm text-muted">{t("rp.logged")}</p>
            {error && <Alert>{t(error)}</Alert>}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={!reason || busy}>{busy ? t("common.loading") : t("rp.prepare")}</Button>
              <Link to={back} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline">{t("common.cancel")}</Link>
            </div>
          </form>
        </Card>
      </div>
    );
  }
  return <RecordDocument record={record} backLink={backLink} />;
}

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Section({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section className="flex flex-col gap-2 break-inside-avoid-page" data-testid={testId}>
      <h2 className="border-b border-line pb-1 text-lg font-bold print:border-ink">{title}</h2>
      {children}
    </section>
  );
}

function RecordDocument({ record: r, backLink }: { record: PatientRecordExport; backLink: ReactNode }) {
  const { t, locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const tz = r.site.timezone;
  const dateTime = (iso: string, zone = tz) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(iso));
  const day = (iso: string, zone = tz) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: zone }).format(new Date(iso));
  const plainDay = (d: string) => day(`${d}T00:00:00Z`, "UTC");
  const none = <p className="text-muted print:text-ink">{t("rp.none")}</p>;
  const p = r.patient;
  const c = r.clinical;
  const label = (key: string) => (isTranslationKey(key) ? t(key) : key);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {backLink}
        <Button onClick={() => window.print()}>{t("rx.print")}</Button>
      </div>
      <article className="flex flex-col gap-6 rounded-lg border border-line bg-surface p-10 text-[15px] print:border-0 print:p-0" data-testid="record-print">
        <header className="flex flex-wrap justify-between gap-4 border-b-2 border-ink pb-4">
          <div>
            <p className="text-xl font-bold">{r.clinic.name}</p>
            <p>{r.site.name}</p>
            {r.site.address && <p className="text-muted print:text-ink">{r.site.address}</p>}
            {r.site.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: r.site.phone })}</p>}
          </div>
          <p className="self-start rounded border-2 border-ink px-3 py-1 text-sm font-bold uppercase">{t("rp.confidential")}</p>
        </header>
        <div>
          <h1 className="text-2xl font-bold uppercase tracking-wide">{t("rp.docTitle")}</h1>
          <p className="text-lg font-semibold">{patientName(p)} · <span className="font-mono">{p.patientNumber}</span></p>
        </div>

        <Section title={t("profile.identity")} testId="rp-identity">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted print:text-ink">{t("register.sex")}</dt><dd>{t(`patients.sex.${p.sex}`)}</dd>
            <dt className="text-muted print:text-ink">{t("register.dateOfBirth")}</dt>
            <dd>{p.dateOfBirth ? `${plainDay(p.dateOfBirth)}${p.dobIsEstimated ? ` (${t("rp.estimated")})` : ""} · ${patientAge(t, p)}` : "—"}</dd>
            {p.phone && <><dt className="text-muted print:text-ink">{t("register.phonePrimary")}</dt><dd>{formatPhone(p.phone)}</dd></>}
            {p.phoneSecondary && <><dt className="text-muted print:text-ink">{t("register.phoneSecondary")}</dt><dd>{formatPhone(p.phoneSecondary)}</dd></>}
            {(p.addressText || p.city) && <><dt className="text-muted print:text-ink">{t("settings.address")}</dt><dd>{[p.addressText, p.city].filter(Boolean).join(", ")}</dd></>}
            {p.occupation && <><dt className="text-muted print:text-ink">{t("register.occupation")}</dt><dd>{p.occupation}</dd></>}
            {p.identifiers.map((i) => (
              <span key={i.id} className="contents"><dt className="text-muted print:text-ink">{t(`identifier.${i.type}`)}</dt><dd className="font-mono">{i.value}</dd></span>
            ))}
            <dt className="text-muted print:text-ink">{t("profile.registeredOn")}</dt>
            <dd>{day(p.createdAt)}{p.registeredSite && ` · ${p.registeredSite.name}`}</dd>
          </dl>
          {p.emergencyContacts.length > 0 && (
            <p><span className="font-semibold">{t("contacts.title")} :</span>{" "}
              {p.emergencyContacts.map((e) => `${e.fullName} (${t(`relationship.${e.relationship}`)}) ${formatPhone(e.phone)}`).join(" · ")}</p>
          )}
          {p.insurance.length > 0 && (
            <p><span className="font-semibold">{t("insurance.title")} :</span>{" "}
              {p.insurance.map((n) => `${n.insurerName} ${n.policyNumber}${n.coveragePercent != null ? ` (${n.coveragePercent} %)` : ""}`).join(" · ")}</p>
          )}
        </Section>

        <Section title={t("rp.background")} testId="rp-background">
          {c.noKnownAllergies && (
            <p>{t("rp.noKnownAllergies", { name: c.noKnownAllergies.confirmedByName, date: day(c.noKnownAllergies.confirmedAt) })}</p>
          )}
          {c.items.length === 0 && !c.noKnownAllergies ? none : (
            <ul className="flex flex-col gap-1">
              {c.items.map((i) => (
                <li key={i.id}>
                  <span className="font-semibold">{upperFirst(t(`clinicalKind.${i.kind}`))} :</span> {i.label}
                  {i.allergyType && ` · ${t(`allergyType.${i.allergyType}`)}`}
                  {i.severity && i.severity !== "unknown" && ` · ${t(`severity.${i.severity}`)}`}
                  {i.year && ` · ${i.year}`}
                  {i.status && i.kind !== "allergy" && ` · ${label(`itemStatus.${i.status}`)}`}
                  {i.detail && ` · ${i.detail}`}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {c.chronic.length > 0 && (
          <Section title={t("rp.chronic")} testId="rp-chronic">
            <ul className="flex flex-col gap-1">
              {c.chronic.map((f) => (
                <li key={f.id}>
                  <span className="font-semibold">{f.programme === "other" && f.otherName ? f.otherName : t(`chronic.programme.${f.programme}`)}</span>
                  {" · "}{t("rp.since", { date: day(f.enrolledAt) })}
                  {f.endedAt && ` · ${t("rp.ended", { date: day(f.endedAt) })}`}
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section title={t("rp.diagnoses")} testId="rp-diagnoses">
          {c.diagnoses.length === 0 ? none : (
            <ul className="flex flex-col gap-1">
              {c.diagnoses.map((d, i) => (
                <li key={i}>{plainDay(d.ticketDate)} · {d.code && <span className="font-mono">{d.code} · </span>}{d.label}
                  {d.certainty && isTranslationKey(`notes.dx.${d.certainty}`) && ` (${t(`notes.dx.${d.certainty}` as TranslationKey)})`}</li>
              ))}
            </ul>
          )}
        </Section>

        <Section title={t("vitals.title")} testId="rp-vitals">
          {c.vitals.length === 0 ? none : (
            <ul className="flex flex-col gap-1">
              {c.vitals.map((v) => (
                <li key={v.id} className={v.struckAt ? "line-through" : ""}>
                  <span className="font-semibold">{dateTime(v.recordedAt)}</span> · {vitalsText(t, locale,
                    Object.fromEntries(MEASURES.filter((m) => v[m] !== null).map((m) => [m, v[m]])) as Omit<VitalsSet, "recorded_at">)}
                  {v.note && ` · ${v.note}`}
                  {v.struckAt && <span className="no-underline"> · {t("vitals.struck", { reason: v.struckReason ?? "" })}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title={t("rp.visits")} testId="rp-visits">
          {r.visits.length === 0 ? none : r.visits.map((v) => (
            <div key={v.id} className="flex flex-col gap-2 border-t border-line-soft pt-3 first-of-type:border-t-0 print:border-ink" data-testid="rp-visit">
              <p className="font-semibold">
                {plainDay(v.ticketDate)} · {t("queue.ticket", { n: v.ticketNumber })} · {t(`visitType.${v.visitType}`)} · {v.facilityName}
                {v.assignedName && ` · ${v.assignedName}`}
                {v.outcome && ` · ${t(`outcome.${v.outcome}`)}`}
              </p>
              {v.notes.map((n) => {
                const latest = n.versions[0];
                if (!latest) return null;
                const amendments = n.versions.filter((x) => x.amendmentReason);
                return (
                  <div key={n.id} className="flex flex-col gap-2 pl-4" data-testid="rp-note">
                    <p className="text-sm">
                      <span className="font-semibold">{t(`notes.kind.${n.kind}`)}</span>
                      {" · "}{t("notes.signedBy", { name: latest.signedByName, date: dateTime(latest.signedAt, v.timezone) })}
                      {n.versions.length > 1 && ` · ${t("rx.version", { n: latest.version })}`}
                    </p>
                    {amendments.map((a) => <p key={a.version} className="text-sm italic">{t("notes.amendedBecause", { reason: a.amendmentReason! })}</p>)}
                    {NOTE_PARTS.filter((part) => latest.content[part]).map((part) => (
                      <div key={part}><p className="font-semibold">{t(PART_TITLE[part])}</p><p className="whitespace-pre-wrap">{latest.content[part]}</p></div>
                    ))}
                    <PlanView content={latest.content} />
                  </div>
                );
              })}
            </div>
          ))}
        </Section>

        <Section title={t("labResults.title")} testId="rp-lab">
          {r.lab.length === 0 ? none : r.lab.map((o) => (
            <div key={o.id} className="flex flex-col gap-2">
              <p className="font-semibold">{day(o.createdAt, o.timezone)} · <span className="font-mono">{o.orderNumber}</span> · {o.facilityName}</p>
              {o.results.map((res) => (
                <div key={res.itemId} className="flex flex-col gap-1 pl-4">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">{res.testName} <FlagBadge flag={res.flag} /></p>
                  <ValuesTable values={res.values} />
                </div>
              ))}
            </div>
          ))}
        </Section>

        <Section title={t("rp.documents")} testId="rp-documents">
          {r.documents.length === 0 ? none : (
            <ul className="flex flex-col gap-1">
              {r.documents.map((d) => (
                <li key={d.id}>{day(d.uploadedAt)} · {label(`attachments.category.${d.category}`)} · {d.title}</li>
              ))}
            </ul>
          )}
          <p className="text-sm text-muted print:text-ink">{t("rp.documentsNote")}</p>
        </Section>

        <footer className="mt-6 flex flex-col gap-4 border-t-2 border-ink pt-4 text-sm" data-testid="rp-footer">
          <p>{t("rp.printedBy", { name: r.printedBy, date: dateTime(r.printedAt), reason: t(`rp.reason.${r.reason}`) })}</p>
          <p>{t("rp.sites", { sites: r.sites.join(", ") })}</p>
          <div className="flex min-h-24 flex-col rounded border border-ink p-3">
            <p className="font-semibold">{t("rp.receivedBy")}</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
