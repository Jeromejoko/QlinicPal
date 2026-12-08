import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextAreaField, TextField } from "@/components/ui/Field";
import { patientAge, patientName } from "@/features/patients/format";
import { ageInYears } from "@/lib/age";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listLabTests, type LabTest } from "@/features/lab/api";
import { VisitLabOrders } from "@/features/lab/VisitLabOrders";
import { canReadClinical } from "./api";
import { ClinicalCard } from "./ClinicalCard";
import { allergyMatches } from "./icd10-starter";
import { certificateLine } from "./note-format";
import {
  CertificatesEditor, DiagnosesEditor, PlanView, PrescriptionEditor, ReferralEditor, RequestsEditor,
} from "./PlanEditors";
import {
  cancelAmendment, NOTE_PARTS, openVisitNotes, saveNoteDraft, signNote, startAmendment, startNote,
  type ClinicalNote, type NoteContent, type NoteKind, type VisitNotes,
} from "./notes-api";

/** Some codes are shared with other screens whose messages do not fit notes. */
const NOTE_ERRORS: Partial<Record<TranslationKey, TranslationKey>> = {
  "error.NOTE_TOO_LONG": "notes.error.tooLong", "error.NOTHING_TO_CHANGE": "notes.error.nothingChanged",
  "error.REASON_REQUIRED": "notes.error.reason", "error.INVALID_REASON": "notes.error.reason",
  "error.VISIT_CANCELLED": "notes.error.cancelled", "error.INVALID_TRANSITION": "notes.error.state",
};
const errorKey = (caught: unknown): TranslationKey => {
  const key = errorMessageKey(caught);
  return NOTE_ERRORS[key] ?? key;
};

const EMPTY: NoteContent = { complaint: null, history: null, examination: null, assessment: null, plan: null };

/** 05.04: one page for the patient in front of the doctor: clinical information, then the notes of this visit. */
export function ConsultationPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const { visitId = "" } = useParams();
  const [params] = useSearchParams();
  const allowed = canReadClinical(clinic?.permissions);
  const [page, setPage] = useState<VisitNotes | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const started = useRef(false);
  const [ordersKey, setOrdersKey] = useState(0);
  const [labTests, setLabTests] = useState<LabTest[]>([]);
  const canRequestLab = clinic?.permissions.has("lab.request") ?? false;

  useEffect(() => {
    if (!organizationId || !allowed) return;
    openVisitNotes(organizationId, visitId).then(setPage, (caught: unknown) => setError(errorKey(caught)));
  }, [organizationId, visitId, allowed]);

  useEffect(() => {
    if (!organizationId || !canRequestLab) return;
    listLabTests(organizationId).then(setLabTests, () => setLabTests([]));
  }, [organizationId, canRequestLab]);

  const replace = (note: ClinicalNote) => {
    setPage((p) => p && { ...p, notes: p.notes.some((n) => n.id === note.id) ? p.notes.map((n) => (n.id === note.id ? note : n)) : [...p.notes, note] });
    // Signing may send tests to the lab (06.03): reload the visit's orders.
    if (note.status === "signed") setOrdersKey((k) => k + 1);
  };

  async function begin(kind: NoteKind) {
    if (!organizationId) return;
    setError(null);
    try {
      replace(await startNote(organizationId, visitId, kind, newIdempotencyKey()));
    } catch (caught) {
      setError(errorKey(caught));
    }
  }

  // From the waiting room, the doctor's consultation opens straight away.
  const startKind = params.get("start");
  useEffect(() => {
    if (!page || started.current || (startKind !== "consultation" && startKind !== "nursing")) return;
    started.current = true;
    const can = startKind === "consultation" ? page.canWriteConsultation : page.canWriteNursing;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    if (can && !page.notes.some((n) => n.isMine && n.kind === startKind)) void begin(startKind);
  });

  if (clinic && !allowed) return <Navigate to="/visits" replace />;
  if (error && !page) return <Alert>{t(error === "error.NOT_FOUND" ? "notes.notFound" : error)}</Alert>;
  if (!page || !organizationId) return <p className="text-muted">{t("common.loading")}</p>;

  const { visit, patient } = page;
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const active = visit.status === "checked_in" || visit.status === "in_care";
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const day = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: visit.timezone }).format(new Date(visit.checkedInAt));
  const mine = (kind: NoteKind) => page.notes.find((n) => n.isMine && n.kind === kind);
  const ordered = [...page.notes].sort((a, b) => Number(b.isMine) - Number(a.isMine));

  return (
    <div className="flex flex-col gap-6">
      <Link to={active ? "/visits" : `/patients/${patient.id}`} className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline">
        ← {t(active ? "notes.backQueue" : "notes.backRecord")}
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-[26px] font-bold">
          <Link to={`/patients/${patient.id}`} className="hover:underline">{patientName(patient)}</Link>
        </h1>
        <p className="text-muted">
          {t(`patients.sex.${patient.sex}`)} · {patientAge(t, patient)} · <span className="font-mono">{patient.patientNumber}</span>
          {" · "}{t("queue.ticket", { n: visit.ticketNumber })} · {t(`visitType.${visit.visitType}`)} · {day} · {visit.facilityName}
          {" · "}{t(active ? "notes.visitOpen" : visit.status === "cancelled" ? "pastVisits.cancelled" : "pastVisits.ended")}
        </p>
      </div>
      {error && <Alert>{t(error)}</Alert>}

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        <div className="flex flex-col gap-4">
          {visit.status !== "cancelled" && (
            <div className="flex flex-wrap gap-2">
              {page.canWriteConsultation && !mine("consultation") && (
                <Button onClick={() => void begin("consultation")}>{t("notes.writeConsultation")}</Button>
              )}
              {page.canWriteNursing && !mine("nursing") && (
                <Button variant="secondary" onClick={() => void begin("nursing")}>{t("notes.writeNursing")}</Button>
              )}
            </div>
          )}
          {ordered.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("notes.none")}</p>}
          {ordered.map((n) => (
            n.isMine && n.status !== "signed"
              ? <NoteEditor key={`${n.id}-${n.status}`} organizationId={organizationId} note={n} onChange={replace}
                  allergies={page.allergies.map((a) => a.label)} canPrescribe={page.canPrescribe} timezone={visit.timezone}
                  rights={{ requests: has("lab.request"), referral: has("referral.create"), certificates: has("certificate.issue") }}
                  labTests={labTests} />
              : <NoteView key={n.id} organizationId={organizationId} note={n} visitId={visit.id} timezone={visit.timezone} onChange={replace} />
          ))}
          <VisitLabOrders organizationId={organizationId} visitId={visit.id} timezone={visit.timezone} refreshKey={ordersKey} />
        </div>
        <aside className="order-first xl:order-none">
          <ClinicalCard organizationId={organizationId} patientId={patient.id}
            ageYears={patient.dateOfBirth ? ageInYears(patient.dateOfBirth) : null}
            activeVisit={active ? { id: visit.id, ticketNumber: visit.ticketNumber } : null}
            canWrite={clinic?.permissions.has("clinical.write") ?? false}
            canRecordVitals={clinic?.permissions.has("triage.record") ?? false}
            canManageChronic={(clinic?.permissions.has("clinical.write") ?? false) && (clinic?.permissions.has("visit.close_clinical") ?? false)}
            startOnVitals={false} />
        </aside>
      </div>
    </div>
  );
}

const PART_LABEL: Record<(typeof NOTE_PARTS)[number], TranslationKey> = {
  complaint: "notes.part.complaint", history: "notes.part.history", examination: "notes.part.examination",
  assessment: "notes.part.assessment", plan: "notes.part.plan",
};

function NoteEditor({ organizationId, note, onChange, allergies, canPrescribe, rights, timezone, labTests }: {
  organizationId: string; note: ClinicalNote; onChange: (n: ClinicalNote) => void; allergies: string[]; canPrescribe: boolean;
  /** What else this person may add to a consultation (05.10-05.12); the server checks it too. */
  rights: { requests: boolean; referral: boolean; certificates: boolean }; timezone: string; labTests: LabTest[];
}) {
  const { t } = useI18n();
  const consultation = note.kind === "consultation";
  // A consultation also carries diagnoses, medicines, advice and review (05.07-05.09); a nursing note only the five parts.
  const [content, setContent] = useState<NoteContent>(() => {
    const c: NoteContent = { ...EMPTY, ...note.draft };
    return consultation ? { ...c, diagnoses: c.diagnoses ?? [], prescriptions: c.prescriptions ?? [], advice: c.advice ?? null,
      review_in_days: c.review_in_days ?? null, requests: c.requests ?? [], referral: c.referral ?? null,
      certificates: c.certificates ?? [] } : c;
  });
  const [checkedAllergies, setCheckedAllergies] = useState(false);
  const flagged = (content.prescriptions ?? []).some((i) => allergyMatches(i.medicine, allergies).length > 0);
  const edit = (patch: Partial<NoteContent>) => { setSaved(false); setContent({ ...content, ...patch }); };
  const [current, setCurrent] = useState(note);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [saved, setSaved] = useState(false);

  async function run(action: () => Promise<ClinicalNote>, after?: (n: ClinicalNote) => void) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const n = await action();
      setCurrent(n);
      after?.(n);
    } catch (caught) {
      setError(errorKey(caught));
    }
    setBusy(false);
  }

  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(() => saveNoteDraft(organizationId, current, content, newIdempotencyKey()), () => setSaved(true));
  };
  const sign = () => {
    setConfirming(false);
    void run(() => signNote(organizationId, current, content, newIdempotencyKey()), onChange);
  };
  const amending = current.status === "amending";

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="note-editor">
      <form onSubmit={save} aria-label={t(`notes.kind.${note.kind}`)} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">{t(`notes.kind.${note.kind}`)}</h2>
          <span className="flex gap-2">
            {note.lateEntry && <Badge tone="neutral">{t("notes.lateEntry")}</Badge>}
            <Badge tone="brand">{t(amending ? "notes.amending" : "notes.draft")}</Badge>
          </span>
        </div>
        {amending && <Alert tone="info">{t("notes.amendingExplain", { reason: current.amendReason ?? "" })}</Alert>}
        <p className="text-sm text-muted">{t("notes.privateDraft")}</p>
        {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
        {NOTE_PARTS.map((part) => (
          <TextAreaField key={part} label={t(PART_LABEL[part])} value={content[part] ?? ""} rows={part === "complaint" ? 2 : 4}
            maxLength={part === "complaint" ? 500 : 5000}
            onChange={(e) => edit({ [part]: e.target.value })} />
        ))}
        {consultation && (
          <>
            <DiagnosesEditor value={content.diagnoses ?? []} onChange={(diagnoses) => edit({ diagnoses })} />
            <PrescriptionEditor value={content.prescriptions ?? []} onChange={(prescriptions) => edit({ prescriptions })}
              allergies={allergies} canPrescribe={canPrescribe} />
            <TextAreaField label={t("notes.advice")} value={content.advice ?? ""} rows={3} maxLength={1000}
              onChange={(e) => edit({ advice: e.target.value })} />
            <div className="max-w-60">
              <TextField label={t("notes.review")} type="number" min={1} max={365} value={content.review_in_days ?? ""}
                onChange={(e) => edit({ review_in_days: e.target.value ? Number(e.target.value) : null })} />
            </div>
            {(rights.requests || (content.requests?.length ?? 0) > 0) && (
              <RequestsEditor value={content.requests ?? []} onChange={(requests) => edit({ requests })} labTests={labTests} />
            )}
            {(rights.referral || content.referral) && (
              <ReferralEditor value={content.referral ?? null} onChange={(referral) => edit({ referral })} />
            )}
            {(rights.certificates || (content.certificates?.length ?? 0) > 0) && (
              <CertificatesEditor value={content.certificates ?? []} onChange={(certificates) => edit({ certificates })}
                today={new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date())} />
            )}
          </>
        )}
        {saved && <p role="status" className="text-sm text-muted">{t("notes.saved")}</p>}
        {confirming ? (
          <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
            <p className="text-[15px] font-semibold">{t("notes.signExplain")}</p>
            {flagged && (
              <label className="flex items-start gap-2 text-[15px] font-semibold text-danger">
                <input type="checkbox" className="mt-0.5 size-5 accent-brand" checked={checkedAllergies}
                  onChange={(e) => setCheckedAllergies(e.target.checked)} />
                {t("notes.allergyCheck")}
              </label>
            )}
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
              <Button size="sm" disabled={busy || (flagged && !checkedAllergies)} onClick={sign}>{t("notes.confirmSign")}</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="secondary" disabled={busy}>{t("notes.saveDraft")}</Button>
            <Button disabled={busy} onClick={() => setConfirming(true)}>{t("notes.sign")}</Button>
            {amending && (
              <Button variant="secondary" disabled={busy}
                onClick={() => void run(() => cancelAmendment(organizationId, current, newIdempotencyKey()), onChange)}>
                {t("notes.cancelAmend")}
              </Button>
            )}
          </div>
        )}
      </form>
    </Card>
  );
}

function NoteView({ organizationId, note, visitId, timezone, onChange }: {
  organizationId: string; note: ClinicalNote; visitId: string; timezone: string; onChange: (n: ClinicalNote) => void;
}) {
  const { t, locale } = useI18n();
  const [amending, setAmending] = useState(false);
  const [reason, setReason] = useState("");
  const [showOld, setShowOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const when = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: timezone })
    .format(new Date(iso));
  const [latest, ...earlier] = note.versions;
  if (!latest) return null;

  async function amend(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await startAmendment(organizationId, note, reason, newIdempotencyKey()));
    } catch (caught) {
      setError(errorKey(caught));
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="signed-note">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{t(`notes.kind.${note.kind}`)} · {note.authorName}</h2>
        <span className="flex gap-2">
          {note.lateEntry && <Badge tone="neutral">{t("notes.lateEntry")}</Badge>}
          {note.status === "amending" && !note.isMine && <Badge tone="neutral">{t("notes.beingAmended")}</Badge>}
          <Badge tone="success">{t("notes.signedVersion", { n: latest.version })}</Badge>
        </span>
      </div>
      <p className="text-sm text-muted">
        {t("notes.signedBy", { name: latest.signedByName, date: when(latest.signedAt) })}
        {latest.amendmentReason && <> · {t("notes.amendedBecause", { reason: latest.amendmentReason })}</>}
      </p>
      <NoteText content={latest.content} />
      {note.kind === "consultation" && (
        <nav className="flex flex-wrap gap-2" aria-label={t("notes.print")}>
          {printLinks(t, latest.content).map(([label, path]) => (
            <Link key={path} to={`/visits/${visitId}/notes/${note.id}/${path}`}
              className="inline-flex min-h-9 items-center rounded-lg border border-line-strong bg-surface px-3 text-[13px] font-semibold text-ink hover:bg-canvas">
              {label}
            </Link>
          ))}
        </nav>
      )}
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      {note.isMine && note.status === "signed" && !amending && (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setAmending(true)}>{t("notes.amend")}</Button>
      )}
      {amending && (
        <form onSubmit={(e) => void amend(e)} aria-label={t("notes.amend")} className="flex flex-wrap items-end gap-2 rounded-lg bg-canvas p-3">
          <div className="min-w-60 flex-1">
            <TextField label={t("notes.amendReason")} value={reason} maxLength={200} required onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button variant="secondary" size="sm" onClick={() => setAmending(false)}>{t("common.cancel")}</Button>
          <Button type="submit" size="sm" disabled={busy}>{t("notes.startAmend")}</Button>
        </form>
      )}
      {earlier.length > 0 && (
        <div className="flex flex-col gap-3 border-t border-line-soft pt-3">
          <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline" aria-expanded={showOld}
            onClick={() => setShowOld(!showOld)}>
            {t(showOld ? "notes.hideEarlier" : "notes.showEarlier", { count: earlier.length })}
          </button>
          {showOld && earlier.map((v) => (
            <div key={v.version} className="flex flex-col gap-2 rounded-lg bg-canvas p-3" data-testid="earlier-version">
              <p className="text-sm text-muted">
                {t("notes.versionBy", { n: v.version, name: v.signedByName, date: when(v.signedAt) })}
                {v.amendmentReason && <> · {t("notes.amendedBecause", { reason: v.amendmentReason })}</>}
              </p>
              <NoteText content={v.content} />
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function NoteText({ content }: { content: NoteContent }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2">
      <dl className="flex flex-col gap-2">
        {NOTE_PARTS.filter((p) => content[p]).map((p) => (
          <div key={p}>
            <dt className="text-sm font-semibold text-muted">{t(PART_LABEL[p])}</dt>
            <dd className="whitespace-pre-wrap">{content[p]}</dd>
          </div>
        ))}
      </dl>
      <PlanView content={content} />
    </div>
  );
}

/** The documents a signed consultation can print (05.09-05.13). */
function printLinks(t: ReturnType<typeof useI18n>["t"], c: NoteContent): [string, string][] {
  const links: [string, string][] = [[t("notes.printSummary"), "print/summary"]];
  if ((c.prescriptions?.length ?? 0) > 0) links.push([t("notes.printRx"), "prescription"]);
  if (c.requests?.some((r) => r.category === "lab")) links.push([t("notes.printLab"), "print/lab"]);
  if (c.requests?.some((r) => r.category === "imaging")) links.push([t("notes.printImaging"), "print/imaging"]);
  if (c.referral) links.push([t("notes.printReferral"), "print/referral"]);
  (c.certificates ?? []).forEach((cert, i) => links.push([t("notes.printCertificate", { what: certificateLine(t, cert) }), `print/certificate?n=${i}`]));
  return links;
}
