import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { TextAreaField, TextField } from "@/components/ui/Field";
import type { LabTest } from "@/features/lab/api";
import type { LabOrder } from "@/features/lab/orders-api";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { cancelAmendment, NOTE_PARTS, type ClinicalNote, type NoteContent } from "./notes-api";
import { textLink, WriteBox } from "./parts";
import { CertificatesEditor, DiagnosesEditor, PrescriptionEditor, ReferralEditor } from "./PlanEditors";
import { TestsRow } from "./TestsRow";
import { noteErrorKey, referralHalfFilled, useNoteDraft } from "./use-note-draft";

const EMPTY: NoteContent = { complaint: null, history: null, examination: null, assessment: null, plan: null };
const MORE_PARTS = ["history", "assessment", "plan"] as const;

export interface NoteEditorHandle {
  /** Everything written, saved as far as possible, with the version the server holds. */
  settle: () => Promise<{ note: ClinicalNote; content: NoteContent }>;
  /** Signed or finished: stop saving. */
  stop: () => void;
  /** Open "Add test". */
  addTest: () => void;
}

/**
 * The note being written, by its author only (docs/design/screen-standard/4-consultation.png): why they came, what was found, the
 * diagnosis, tests and medicines; the rest behind "Add more", open by itself when it holds something. A nursing note has
 * the first two and "Add more". It saves by itself; Finish or Sign, on the page's title line, sign it.
 */
export function NoteEditor({ organizationId, note, onChange, allergies, canPrescribe, rights, timezone, labTests, orders, onOrder, currency,
  moreLink, sign, ref }: {
  organizationId: string; note: ClinicalNote; onChange: (n: ClinicalNote) => void; allergies: string[]; canPrescribe: boolean;
  /** What else this person may add to a consultation (05.10-05.12); the server checks it too. */
  rights: { requests: boolean; referral: boolean; certificates: boolean }; timezone: string; labTests: LabTest[];
  orders: LabOrder[]; onOrder: (o: LabOrder) => void; currency: string;
  /** At the end of "Add more": a nursing note, for a doctor who may write one. */
  moreLink?: ReactNode;
  /** A second note on the page has its own Sign. */
  sign?: ReactNode; ref: Ref<NoteEditorHandle>;
}) {
  const { t } = useI18n();
  const consultation = note.kind === "consultation";
  const [initial] = useState<NoteContent>(() => {
    const c: NoteContent = { ...EMPTY, ...note.draft };
    return consultation ? { ...c, diagnoses: c.diagnoses ?? [], prescriptions: c.prescriptions ?? [], advice: c.advice ?? null,
      review_in_days: c.review_in_days ?? null, requests: c.requests ?? [], referral: c.referral ?? null,
      certificates: c.certificates ?? [] } : c;
  });
  const { content, edit, state, error, save, settle, stop } = useNoteDraft(organizationId, note, initial);
  const [dxQuery, setDxQuery] = useState("");
  const [addingTest, setAddingTest] = useState(false);
  const [more, setMore] = useState(() => MORE_PARTS.some((p) => initial[p]) || !!initial.advice || !!initial.referral
    || !!initial.review_in_days || (initial.certificates?.length ?? 0) > 0);
  const [cancelError, setCancelError] = useState<TranslationKey | null>(null);
  const amending = note.status === "amending";

  useImperativeHandle(ref, () => ({
    settle: () => {
      const typed = dxQuery.trim();
      // Text left in the Diagnosis box, not picked from the list, is a diagnosis too.
      if (consultation && typed.length >= 2) {
        edit({ diagnoses: [...(content.diagnoses ?? []), { code: null, label: typed, certainty: "provisional" }] });
        setDxQuery("");
      }
      return settle();
    },
    stop, addTest: () => setAddingTest(true),
  }), [dxQuery, consultation, content.diagnoses, edit, settle, stop]);

  async function cancel() {
    try {
      const { note: current } = await settle();
      const back = await cancelAmendment(organizationId, current, newIdempotencyKey());
      stop();
      onChange(back);
    } catch (caught) {
      setCancelError(noteErrorKey(caught));
    }
  }

  return (
    <section className="flex flex-col gap-5" aria-label={t(`notes.kind.${note.kind}`)} data-testid="note-editor">
      {amending && (
        <Alert tone="info">
          {t("notes.amendingExplain", { reason: note.amendReason ?? "" })}{" "}
          <button type="button" className={textLink} onClick={() => void cancel()}>{t("notes.cancelAmend")}</button>
        </Alert>
      )}
      {cancelError && <Alert>{t(cancelError)}</Alert>}
      {(note.lateEntry || !consultation) && (
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
          {!consultation && t("notes.kind.nursing")}
          {note.lateEntry && <Badge tone="neutral">{t("notes.lateEntry")}</Badge>}
        </p>
      )}
      <WriteBox label={t("cons.why")} value={content.complaint ?? ""} rows={2} maxLength={500} onChange={(e) => edit({ complaint: e.target.value })} />
      <WriteBox label={t("cons.found")} value={content.examination ?? ""} rows={3} maxLength={5000}
        onChange={(e) => edit({ examination: e.target.value })} />
      {consultation && (
        <>
          <DiagnosesEditor value={content.diagnoses ?? []} onChange={(diagnoses) => edit({ diagnoses })} query={dxQuery} onQuery={setDxQuery} />
          <div className="flex flex-col border-t border-line">
            <TestsRow value={content.requests ?? []} onChange={(requests) => edit({ requests })} orders={orders} onOrder={onOrder}
              organizationId={organizationId} labTests={labTests} currency={currency} canRequest={rights.requests}
              adding={addingTest} onAdding={setAddingTest} />
            <PrescriptionEditor value={content.prescriptions ?? []} onChange={(prescriptions) => edit({ prescriptions })}
              allergies={allergies} canPrescribe={canPrescribe} />
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className={textLink} aria-expanded={more} onClick={() => setMore(!more)}>{t(more ? "cons.showLess" : "cons.addMore")}</button>
        <p className="text-sm text-muted" role="status" data-testid="save-state">
          {referralHalfFilled(content) && state !== "failed" ? <span className="text-danger">{t("error.INVALID_REFERRAL")}</span>
            : state === "saving" ? t("cons.saving") : state === "saved" ? t("cons.saved") : state === "failed" ? (
              <span className="text-danger">
                {t("cons.notSaved")} {error && t(error)}{" "}
                <button type="button" className={textLink} onClick={() => void save()}>{t("cons.saveAgain")}</button>
              </span>
            ) : t("notes.privateDraft")}
        </p>
      </div>
      {more && (
        <div className="flex flex-col gap-5" data-testid="note-more">
          {MORE_PARTS.map((part) => (
            <WriteBox key={part} label={t(`notes.part.${part}`)} value={content[part] ?? ""} rows={3} maxLength={5000}
              onChange={(e) => edit({ [part]: e.target.value })} />
          ))}
          {consultation && (
            <>
              <TextAreaField label={t("notes.advice")} value={content.advice ?? ""} rows={3} maxLength={1000}
                onChange={(e) => edit({ advice: e.target.value })} />
              <div className="max-w-60">
                <TextField label={t("notes.review")} type="number" min={1} max={365} value={content.review_in_days ?? ""}
                  onChange={(e) => edit({ review_in_days: e.target.value ? Number(e.target.value) : null })} />
              </div>
              {(rights.referral || content.referral) && (
                <ReferralEditor value={content.referral ?? null} onChange={(referral) => edit({ referral })} />
              )}
              {(rights.certificates || (content.certificates?.length ?? 0) > 0) && (
                <CertificatesEditor value={content.certificates ?? []} onChange={(certificates) => edit({ certificates })}
                  today={new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date())} />
              )}
            </>
          )}
          {moreLink}
        </div>
      )}
      {sign}
    </section>
  );
}

/** What the signed note shows, in reading order (NOTE_PARTS), with the page's names for the first and third. */
// eslint-disable-next-line react-refresh/only-export-components -- shared with SignedNote
export const PART_LABEL: Record<(typeof NOTE_PARTS)[number], TranslationKey> = {
  complaint: "cons.why", history: "notes.part.history", examination: "cons.found", assessment: "notes.part.assessment", plan: "notes.part.plan",
};
