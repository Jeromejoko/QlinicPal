import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { PageHeader } from "@/components/ui/PageHeader";
import { buttonClass } from "@/components/ui/styles";
import { NextDialog } from "@/features/board/NextDialog";
import { listLabTests, type LabTest } from "@/features/lab/api";
import { listVisitLabOrders, type LabOrder } from "@/features/lab/orders-api";
import { patientName } from "@/features/patients/format";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { ageInYears } from "@/lib/age";
import { useClinic } from "@/lib/clinic-context";
import { AreaTexts } from "@/components/AreaTexts";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { drName } from "@/lib/doctor";
import { newIdempotencyKey } from "@/lib/supabase";
import { canReadClinical } from "./api";
import { ConsultationSide } from "./ConsultationSide";
import { allergyMatches } from "./icd10-starter";
import { NoteEditor, type NoteEditorHandle } from "./NoteEditor";
import { openVisitNotes, signNote, startNote, type ClinicalNote, type NoteContent, type NoteKind, type VisitNotes } from "./notes-api";
import { textLink } from "./parts";
import { SignedNote } from "./SignedNote";
import { hasTestsToDo } from "./test-lines";
import { TestsRow } from "./TestsRow";
import { noteErrorKey } from "./use-note-draft";

const AREAS = ["ops", "queue"] as const;
/** 05.04, screen standard phase 3: one page for the patient in front of the doctor or the nurse. */
export function ConsultationPage() {
  return <AreaTexts areas={AREAS}><Consultation /></AreaTexts>;
}

type Settled = { note: ClinicalNote; content: NoteContent };
/** Papers to give the patient: then the page stays open after Finish, to print them. */
const toPrint = (c: NoteContent) => (c.prescriptions?.length ?? 0) + (c.requests?.length ?? 0) + (c.certificates?.length ?? 0) > 0 || !!c.referral;

function Consultation() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const organizationId = clinic?.organizationId;
  const { visitId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const allowed = canReadClinical(clinic?.permissions);
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const [page, setPage] = useState<VisitNotes | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [orders, setOrders] = useState<LabOrder[]>([]);
  const [labTests, setLabTests] = useState<LabTest[]>([]);
  const [finishing, setFinishing] = useState<{ settled: Settled | null } | null>(null);
  const [signing, setSigning] = useState<{ kind: NoteKind; allergyMatch: boolean } | null>(null);
  const canRequestLab = has("lab.request");
  const consultationEditor = useRef<NoteEditorHandle>(null);
  const nursingEditor = useRef<NoteEditorHandle>(null);
  const editorOf = (kind: NoteKind) => (kind === "consultation" ? consultationEditor : nursingEditor);

  const read = useCallback(async () => {
    if (!organizationId || !allowed) return;
    try {
      setPage(await openVisitNotes(organizationId, visitId));
    } catch (caught) {
      setError(noteErrorKey(caught));
    }
    // The page still opens when the lab's part cannot be read; it says so.
    try {
      setOrders(await listVisitLabOrders(organizationId, visitId));
    } catch (caught) {
      setError(noteErrorKey(caught));
    }
  }, [organizationId, visitId, allowed]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    if (!organizationId || !canRequestLab) return;
    listLabTests(organizationId).then(setLabTests, () => setLabTests([]));
  }, [organizationId, canRequestLab]);

  const replace = (note: ClinicalNote) => {
    setPage((p) => p && { ...p, notes: p.notes.some((n) => n.id === note.id) ? p.notes.map((n) => (n.id === note.id ? note : n)) : [...p.notes, note] });
    // Signing may send tests to the lab (06.03): read the visit's requests again.
    if (note.status === "signed" && organizationId) void listVisitLabOrders(organizationId, visitId).then(setOrders, () => undefined);
  };

  async function begin(kind: NoteKind) {
    if (!organizationId) return;
    setError(null);
    try {
      replace(await startNote(organizationId, visitId, kind, newIdempotencyKey()));
    } catch (caught) {
      setError(noteErrorKey(caught));
    }
  }

  // From Today, the note opens straight away; "Finish" on a ticket opens "What happens next?" too.
  const started = useRef(false);
  const startKind = params.get("start");
  const finishAsked = params.get("finish") === "1";
  useEffect(() => {
    if (!page || started.current || (startKind !== "consultation" && startKind !== "nursing")) return;
    started.current = true;
    const can = startKind === "consultation" ? page.canWriteConsultation : page.canWriteNursing;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    if (can && page.visit.status !== "cancelled" && !page.notes.some((n) => n.isMine && n.kind === startKind)) void begin(startKind);
  });

  const allergies = page?.allergies.map((a) => a.label) ?? [];
  const matches = (c: NoteContent) => (c.prescriptions ?? []).some((i) => allergyMatches(i.medicine, allergies).length > 0);
  const mine = (kind: NoteKind) => page?.notes.find((n) => n.isMine && n.kind === kind) ?? null;
  const writing = (kind: NoteKind) => { const n = mine(kind); return n && n.status !== "signed" ? n : null; };
  const withDoctor = !!page && (page.finish ? page.finish.stage === "with_doctor" && page.finish.service === "consultation"
    : page.visit.status === "in_care" && page.visit.waitingFor === "doctor");
  const canFinish = withDoctor && !!page?.canWriteConsultation && writing("consultation")?.status !== "amending";
  const primary: NoteKind | null = writing("consultation") ? "consultation" : writing("nursing") ? "nursing" : null;

  async function openFinish() {
    setError(null);
    const editor = consultationEditor.current;
    setFinishing({ settled: editor ? await editor.settle() : null });
  }
  async function openSign(kind: NoteKind) {
    const settled = await editorOf(kind).current?.settle();
    if (settled) setSigning({ kind, allergyMatch: kind === "consultation" && matches(settled.content) });
  }
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !finishAsked || !canFinish || (!mine("consultation") && !error)) return;
    asked.current = true;
    setParams((p) => { p.delete("finish"); return p; }, { replace: true });
    void openFinish();
  });

  if (clinic && !allowed) return <Navigate to="/today" replace />;
  if (error && !page) return <Alert>{t(error === "error.NOT_FOUND" ? "notes.notFound" : error)}</Alert>;
  if (!page || !organizationId) return <p className="text-muted">{t("common.loading")}</p>;

  const { visit, patient } = page;
  const name = patientName(patient);
  const code = page.finish?.serviceLabel ?? t("queue.ticket", { n: visit.ticketNumber });
  const years = patient.dateOfBirth ? ageInYears(patient.dateOfBirth) : null;
  const age = years === null ? "—" : `${patient.dobIsEstimated ? "≈ " : ""}${t("cons.age", { years })}`;
  const active = visit.status === "checked_in" || visit.status === "in_care";
  const currency = page.finish?.currency ?? "XAF";
  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: visit.timezone });
  const others = page.notes.filter((n) => !(n.isMine && n.status !== "signed")).sort((a, b) => Number(b.isMine) - Number(a.isMine));
  const mayNurse = page.canWriteNursing && !mine("nursing") && visit.status !== "cancelled";
  const nursingLink = mayNurse
    ? <button type="button" className={`${textLink} self-start`} onClick={() => void begin("nursing")}>{t("notes.writeNursing")}</button> : null;
  const signButton = (kind: NoteKind, solid: boolean) => (
    <button type="button" className={buttonClass(solid ? "solid" : "soft")} onClick={() => void openSign(kind)}>{t("notes.sign")}</button>
  );
  const write = page.canWriteConsultation && !mine("consultation") && visit.status !== "cancelled";
  // One solid button: Finish while the patient is with the doctor; else Sign what is being written; else start writing.
  const action = canFinish ? <button type="button" className={buttonClass("solid")} onClick={() => void openFinish()} data-testid="finish">{t("today.finish")}</button>
    : primary ? signButton(primary, true)
      : write ? <button type="button" className={buttonClass("solid")} onClick={() => void begin("consultation")}>{t("notes.writeConsultation")}</button>
        : null;

  const editor = (kind: NoteKind) => {
    const note = writing(kind);
    return note && (
      <NoteEditor key={`${note.id}-${note.status}`} ref={editorOf(kind)} organizationId={organizationId} note={note} onChange={replace}
        allergies={allergies} canPrescribe={page.canPrescribe} timezone={visit.timezone} labTests={labTests} orders={orders} currency={currency}
        rights={{ requests: canRequestLab, referral: has("referral.create"), certificates: has("certificate.issue") }}
        onOrder={(o) => setOrders((all) => all.map((x) => (x.id === o.id ? { ...o, results: x.results } : x)))}
        moreLink={kind === "consultation" ? nursingLink : null}
        sign={kind === "nursing" && (primary !== "nursing" || canFinish) ? <div>{signButton("nursing", false)}</div> : null} />
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={<Link to={`/patients/${patient.id}`} className="hover:underline">{name}</Link>} action={action}
        back={(
          <Link to={active ? "/today" : `/patients/${patient.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
            ← {t(active ? "notes.backQueue" : "notes.backRecord")}
          </Link>
        )}>
        <p className="-mt-2 w-full text-[15px] text-muted" data-testid="consultation-line">
          {[code, t(`visitType.${visit.visitType}`), `${t(`patients.sex.${patient.sex}`)}, ${age}`,
            active ? null : t(visit.status === "cancelled" ? "pastVisits.cancelled" : "pastVisits.ended")].filter(Boolean).join(" · ")}
        </p>
      </PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {page.unsignedNotes.map((n) => (
        <Alert key={n.startedAt} tone="info">
          <span data-testid="unsigned-note">
            {t("notes.unsignedBy", { name: drName(t, n.authorName), date: dateTime.format(new Date(n.startedAt)) })}
          </span>
        </Alert>
      ))}
      {notice && <Alert tone="info">{t(notice, { name })}</Alert>}

      <div className="flex flex-col gap-10 lg:flex-row lg:gap-14">
        <div className="flex min-w-0 flex-col gap-6 lg:flex-1">
          {editor("consultation")}
          {editor("nursing")}
          {!writing("consultation") && orders.length > 0 && (
            <div className="border-t border-line">
              <TestsRow value={null} onChange={() => undefined} orders={orders} organizationId={organizationId} labTests={labTests} currency={currency}
                onOrder={(o) => setOrders((all) => all.map((x) => (x.id === o.id ? { ...o, results: x.results } : x)))}
                canRequest={false} adding={false} onAdding={() => undefined} />
            </div>
          )}
          {others.map((n) => (
            <SignedNote key={n.id} organizationId={organizationId} note={n} visitId={visit.id} timezone={visit.timezone} onChange={replace} />
          ))}
          {page.notes.length === 0 && <p className="text-[15px] text-muted">{t("notes.none")}</p>}
          {write && canFinish && (
            <button type="button" className={`${buttonClass("soft")} self-start`} onClick={() => void begin("consultation")}>{t("notes.writeConsultation")}</button>
          )}
          {!writing("consultation") && nursingLink}
        </div>
        <div className="min-w-0 lg:w-80 lg:flex-none">
          <ConsultationSide organizationId={organizationId} patientId={patient.id} timezone={visit.timezone} lastVisit={page.lastVisit}
            ageYears={years}
            activeVisit={active ? { id: visit.id, ticketNumber: visit.ticketNumber } : null}
            rights={{ write: has("clinical.write"), vitals: has("triage.record"), chronic: has("clinical.write") && has("visit.close_clinical") }} />
        </div>
      </div>

      {finishing && (
        <NextDialog code={code} name={name} visit={visit} organizationId={organizationId} siteId={visit.facilityId} timeZone={visit.timezone}
          doctorId={page.finish?.doctorMembershipId ?? clinic?.membershipId ?? null} note={finishing.settled} testsToday={!!page.finish}
          testsPending={hasTestsToDo(finishing.settled?.content.requests ?? [], orders)}
          allergyMatch={!!finishing.settled && matches(finishing.settled.content)}
          onAddTest={writing("consultation") && canRequestLab ? () => { setFinishing(null); consultationEditor.current?.addTest(); } : null}
          onClose={() => setFinishing(null)}
          onConflict={() => { setFinishing(null); setError("cons.changed"); void read(); }}
          onDone={(r) => {
            consultationEditor.current?.stop();
            const content = finishing.settled?.content;
            setFinishing(null);
            if (r.signed && content && toPrint(content)) {
              setNotice("cons.finishedPrint");
              void read();
              return;
            }
            void navigate("/today", { state: { notice: t(r.next === "tests_today" ? "next.sent" : "close.done", { name }) } });
          }} />
      )}
      {signing && (
        <SignDialog allergyMatch={signing.allergyMatch} onClose={() => setSigning(null)}
          onSign={async () => {
            const editor = editorOf(signing.kind).current!;
            const { note, content } = await editor.settle();
            const signed = await signNote(organizationId, note, content, newIdempotencyKey());
            editor.stop();
            setSigning(null);
            replace(signed);
          }} />
      )}
    </div>
  );
}

/** Sign: a nursing note, a correction, or a note written after the visit. */
function SignDialog({ allergyMatch, onSign, onClose }: { allergyMatch: boolean; onSign: () => Promise<void>; onClose: () => void }) {
  const { t } = useI18n();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  async function sign() {
    setBusy(true);
    setError(null);
    try {
      await onSign();
    } catch (caught) {
      setError(noteErrorKey(caught));
      setBusy(false);
    }
  }
  return (
    <FlowDialog title={t("notes.confirmSign")} onClose={onClose} testId="sign-dialog">
      <p className="text-[15px]">{t("notes.signExplain")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {allergyMatch && (
        <label className="flex items-start gap-2 text-[15px] font-semibold text-danger">
          <input type="checkbox" className="mt-0.5 size-5 accent-brand" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {t("notes.allergyCheck")}
        </label>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={`${textLink} px-3`} onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" className={buttonClass("solid")} disabled={busy || (allergyMatch && !checked)} onClick={() => void sign()}>{t("notes.confirmSign")}</button>
      </div>
    </FlowDialog>
  );
}
