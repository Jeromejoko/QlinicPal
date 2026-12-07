import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canReadClinical } from "./api";
import { getNoteDocument, NOTE_PARTS, type Diagnosis, type DocumentKind, type NoteDocument, type VitalsSet } from "./notes-api";
import { ExamLine, MedicineLine, PlanView } from "./PlanEditors";
import { PrintShell } from "./PrintShell";

type T = ReturnType<typeof useI18n>["t"];
const KINDS: DocumentKind[] = ["summary", "lab", "imaging", "referral", "certificate"];

/** 05.10-05.13: printable documents of a signed consultation. Opening one is audited. */
export function DocumentPage() {
  const { visitId = "", noteId = "", document = "" } = useParams();
  const [params] = useSearchParams();
  const index = params.get("n") === null ? null : Number(params.get("n"));
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canReadClinical(clinic?.permissions);
  const kind = KINDS.includes(document as DocumentKind) ? (document as DocumentKind) : null;
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed || !kind) return;
    getNoteDocument(organizationId, noteId, kind, index).then(setDoc, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, noteId, kind, index, allowed]);

  const back = `/visits/${visitId}/notes`;
  if (clinic && !allowed) return <Navigate to="/visits" replace />;
  if (error || !kind) {
    return (
      <div className="flex flex-col gap-4">
        <Link to={back} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("rx.back")}</Link>
        <Alert>{t(!kind || error === "error.NOT_FOUND" ? "doc.notFound" : error!)}</Alert>
      </div>
    );
  }
  if (!doc) return <p className="text-muted">{t("common.loading")}</p>;
  const title = kind === "certificate" && doc.certificate ? t(`doc.title.certificate.${doc.certificate.kind}`) : t(`doc.title.${kind as Exclude<DocumentKind, "certificate">}`);

  return (
    <PrintShell doc={{ ...doc, version: doc.version }} title={title} back={back} testId="document">
      {kind === "summary" && <Summary t={t} doc={doc} />}
      {(kind === "lab" || kind === "imaging") && <ExamRequestBody t={t} doc={doc} />}
      {kind === "referral" && <ReferralBody t={t} doc={doc} />}
      {kind === "certificate" && <CertificateBody t={t} doc={doc} />}
    </PrintShell>
  );
}

function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="flex flex-col gap-1" data-testid={testId}>
      <h2 className="font-bold">{title}</h2>
      {children}
    </section>
  );
}

const useDay = (doc: NoteDocument) => {
  const { locale } = useI18n();
  return (d: Date | string, style: "long" | "medium" = "long") => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { dateStyle: style, timeZone: typeof d === "string" ? "UTC" : doc.site.timezone })
    .format(typeof d === "string" ? new Date(`${d}T00:00:00Z`) : d);
};

function vitalsText(t: T, locale: string, v: VitalsSet): string {
  const parts: string[] = [];
  const num = (n: number) => new Intl.NumberFormat(locale === "fr" ? "fr-CM" : "en-GB", { maximumFractionDigits: 1 }).format(n);
  if (v.temperature != null) parts.push(`${t("vitals.temperature")} ${num(v.temperature)} ${t("vitals.unit.celsius")}`);
  if (v.pulse != null) parts.push(`${t("vitals.pulse")} ${v.pulse}${t("vitals.unit.perMinute")}`);
  if (v.systolic != null) parts.push(`${t("vitals.bp")} ${v.systolic}/${v.diastolic} ${t("vitals.unit.mmhg")}`);
  if (v.respiratory_rate != null) parts.push(`${t("vitals.respiratory_rate")} ${v.respiratory_rate}${t("vitals.unit.perMinute")}`);
  if (v.spo2 != null) parts.push(`${t("vitals.spo2")} ${v.spo2} ${t("vitals.unit.percent")}`);
  if (v.weight != null) parts.push(`${t("vitals.weight")} ${num(v.weight)} ${t("vitals.unit.kg")}`);
  if (v.height != null) parts.push(`${t("vitals.height")} ${v.height} ${t("vitals.unit.cm")}`);
  if (v.glucose != null) parts.push(`${t("vitals.glucose")} ${num(v.glucose)} ${t("vitals.unit.mmol")}`);
  if (v.pain != null) parts.push(`${t("vitals.pain")} ${v.pain}${t("vitals.unit.outOf10")}`);
  return parts.join(" · ");
}

function Vitals({ t, doc }: { t: T; doc: NoteDocument }) {
  const { locale } = useI18n();
  if (!doc.vitals?.length) return null;
  return (
    <Section title={t("vitals.title")} testId="doc-vitals">
      <ul>{doc.vitals.map((v, i) => <li key={i}>{vitalsText(t, locale, v)}</li>)}</ul>
    </Section>
  );
}

function Allergies({ t, doc }: { t: T; doc: NoteDocument }) {
  const list = doc.allergies ?? [];
  return (
    <Section title={t("doc.allergies")} testId="doc-allergies">
      <p className={list.length ? "font-semibold" : ""}>
        {list.length ? list.map((a) => a.label + (a.detail ? ` (${a.detail})` : "")).join(", ") : t("doc.noAllergies")}
      </p>
    </Section>
  );
}

function Diagnoses({ t, list }: { t: T; list: Diagnosis[] | undefined }) {
  if (!list?.length) return null;
  return (
    <Section title={t("notes.dx.title")} testId="doc-diagnoses">
      <ul>
        {list.map((d, i) => (
          <li key={i}>{d.code && <span className="font-mono">{d.code} · </span>}{d.label} ({t(`notes.dx.${d.certainty}`)})</li>
        ))}
      </ul>
    </Section>
  );
}

const PART_TITLE = { complaint: "notes.part.complaint", history: "notes.part.history", examination: "notes.part.examination",
  assessment: "notes.part.assessment", plan: "notes.part.plan" } as const;

function Summary({ t, doc }: { t: T; doc: NoteDocument }) {
  const day = useDay(doc);
  const c = doc.content!;
  return (
    <>
      <p>{t("doc.visitLine", { date: day(new Date(doc.visit.checkedInAt)), ticket: doc.visit.ticketNumber })}</p>
      <Allergies t={t} doc={doc} />
      <Vitals t={t} doc={doc} />
      {NOTE_PARTS.filter((p) => c[p]).map((p) => (
        <Section key={p} title={t(PART_TITLE[p])}><p className="whitespace-pre-wrap">{c[p]}</p></Section>
      ))}
      <div className="flex flex-col gap-2"><PlanView content={c} /></div>
    </>
  );
}

function ExamRequestBody({ t, doc }: { t: T; doc: NoteDocument }) {
  return (
    <>
      <Section title={t("doc.exams")} testId="doc-exams">
        <ol className="flex list-decimal flex-col gap-2 pl-6">
          {(doc.requests ?? []).map((r, i) => <li key={i}><ExamLine t={t} item={r} /></li>)}
        </ol>
      </Section>
      <Section title={t("doc.clinicalInfo")}>
        {doc.complaint && <p>{t("notes.part.complaint")} : {doc.complaint}</p>}
      </Section>
      <Diagnoses t={t} list={doc.diagnoses} />
      <Allergies t={t} doc={doc} />
    </>
  );
}

function ReferralBody({ t, doc }: { t: T; doc: NoteDocument }) {
  const r = doc.referral!;
  return (
    <>
      <p data-testid="doc-referral-to">
        <span className="font-semibold">{t("doc.to")}</span> {r.to}{r.specialty && ` · ${r.specialty}`}
        {r.urgent && <span className="font-bold uppercase"> · {t("notes.urgent")}</span>}
      </p>
      <p>{t("doc.dearColleague")}</p>
      <p className="whitespace-pre-wrap">{t("doc.referring", { patient: patientName(doc.patient), reason: r.reason })}</p>
      {doc.complaint && <Section title={t("notes.part.complaint")}><p className="whitespace-pre-wrap">{doc.complaint}</p></Section>}
      {doc.examination && <Section title={t("notes.part.examination")}><p className="whitespace-pre-wrap">{doc.examination}</p></Section>}
      <Vitals t={t} doc={doc} />
      {doc.assessment && <Section title={t("notes.part.assessment")}><p className="whitespace-pre-wrap">{doc.assessment}</p></Section>}
      <Diagnoses t={t} list={doc.diagnoses} />
      {(doc.prescriptions?.length ?? 0) > 0 && (
        <Section title={t("doc.treatmentGiven")}>
          <ul className="flex flex-col gap-1">
            {doc.prescriptions!.map((item, i) => <li key={i}><span className="flex flex-col"><MedicineLine t={t} item={item} /></span></li>)}
          </ul>
        </Section>
      )}
      <Allergies t={t} doc={doc} />
      <p>{t("doc.thanks")}</p>
    </>
  );
}

function CertificateBody({ t, doc }: { t: T; doc: NoteDocument }) {
  const day = useDay(doc);
  const c = doc.certificate!;
  const seen = day(new Date(doc.signedAt));
  const patient = patientName(doc.patient);
  let text: string;
  if (c.kind === "sick_leave") {
    const end = new Date(new Date(`${c.start_on}T00:00:00Z`).getTime() + ((c.days ?? 1) - 1) * 86_400_000).toISOString().slice(0, 10);
    text = t("doc.cert.sickLeave", { doctor: doc.doctor.name, date: seen, patient, days: c.days ?? 0, start: day(c.start_on!), end: day(end) });
  } else if (c.kind === "fitness") {
    text = t("doc.cert.fitness", { doctor: doc.doctor.name, date: seen, patient, purpose: c.purpose ?? "" });
  } else {
    text = t("doc.cert.attendance", { doctor: doc.doctor.name, date: seen, patient, clinic: doc.clinic.name });
  }
  return (
    <div className="flex flex-col gap-4 text-base leading-relaxed" data-testid="doc-certificate">
      <p>{text}</p>
      {c.remarks && <p>{c.remarks}</p>}
      <p>{t("doc.cert.closing")}</p>
    </div>
  );
}
