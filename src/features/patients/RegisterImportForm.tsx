import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { readBorn } from "@/features/appointments/quick";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { loadRegistrationSetup } from "./api";
import { patientName } from "./format";
import {
  acceptPhotos, checkPatientImport, importCode, importPatient, PAGE_ACCEPT, sendPhotos, type ImportDecision, type ImportMatch,
  type PagePhoto,
} from "./register-api";
import {
  checkImportDraft, EMPTY_DRAFT, IMPORT_SEXES, KEY_DIAGNOSES, type ImportDraft, type ImportField, type ImportProblem,
  type ImportRecord,
} from "./register-import";

export interface ImportedPatient { id: string; name: string; patientNumber: string }

/** Choose page photos: the phone's camera, or files. Not a <form> (this sits inside other forms). */
export function PagePhotoPicker({ photos, onChange, label }: { photos: PagePhoto[]; onChange: (p: PagePhoto[]) => void; label: string }) {
  const { t } = useI18n();
  const [rejected, setRejected] = useState(0);
  const camera = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  function take(list: FileList | null) {
    const r = acceptPhotos(list);
    setRejected(r.rejected);
    onChange([...photos, ...r.photos]);
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-semibold text-ink">{label}</legend>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => camera.current?.click()}>{t("imp.photo.camera")}</Button>
        <Button type="button" variant="secondary" size="sm" onClick={() => files.current?.click()}>{t("imp.photo.upload")}</Button>
        <input ref={camera} type="file" accept={PAGE_ACCEPT} capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
        <input ref={files} type="file" accept={PAGE_ACCEPT} multiple className="sr-only" tabIndex={-1} aria-hidden="true"
          data-testid="imp-photo-input" onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      </div>
      <p className="text-[13px] text-muted">{t("imp.photo.hint")}</p>
      {rejected > 0 && <p className="text-[13px] text-danger" role="alert">{t("imp.photo.rejected", { count: rejected })}</p>}
      {photos.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid="imp-photos">
          {photos.map((p) => (
            <li key={p.documentId} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-1.5 text-sm">
              <span className="truncate">{p.file.name}{p.failed && <span className="ml-2 text-danger">{t("imp.photo.failed")}</span>}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => onChange(photos.filter((x) => x !== p))}>
                {t("imp.photo.remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

const PROBLEM_KEY: Record<ImportProblem, TranslationKey> = {
  required: "imp.err.required", sexRequired: "imp.err.sexRequired", bornRequired: "imp.err.bornRequired",
  bornInvalid: "imp.err.bornInvalid", phoneOrNumber: "imp.err.phoneOrNumber", phoneInvalid: "imp.err.phoneInvalid",
  tooLong: "imp.err.tooLong", dateInvalid: "imp.err.dateInvalid", conditionsInvalid: "imp.err.conditionsInvalid",
};

/**
 * 02.12 "Add from register": a returning patient copied from the paper register book in about a minute. Keyboard
 * friendly (Enter saves from any one-line field). Possible matches are shown before saving: use one, or create a new
 * record anyway with a reason.
 */
export default function RegisterImportForm({ organizationId, facilityId, initialName = "", knownCountry = null, onDone, onCancel }: {
  organizationId: string; facilityId: string; initialName?: string;
  /** The clinic's country when the page already loaded it. */
  knownCountry?: string | null;
  onDone: (patient: ImportedPatient) => void; onCancel?: () => void;
}) {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const [draft, setDraft] = useState<ImportDraft>(() => {
    const words = initialName.trim().split(/\s+/).filter(Boolean);
    return { ...EMPTY_DRAFT, familyName: words[0] ?? "", givenNames: words.slice(1).join(" ") };
  });
  const [loadedCountry, setCountryCode] = useState<string | null>(null);
  const countryCode = knownCountry ?? loadedCountry;
  const [problems, setProblems] = useState<Partial<Record<ImportField, ImportProblem>>>({});
  const [photos, setPhotos] = useState<PagePhoto[]>([]);
  const [matches, setMatches] = useState<{ record: ImportRecord; list: ImportMatch[] } | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ patient: ImportedPatient; failed: PagePhoto[] } | null>(null);
  const [requestKey] = useState(newIdempotencyKey);

  useEffect(() => {
    if (knownCountry) return;
    let live = true;
    loadRegistrationSetup(organizationId).then((s) => { if (live) setCountryCode(s.countryCode); },
      () => { if (live) setCountryCode("CM"); });
    return () => { live = false; };
  }, [organizationId, knownCountry]);

  if (!ready) return null;
  // Editing a field clears its message (phone and register number answer the same one).
  const set = <K extends keyof ImportDraft>(k: K, v: ImportDraft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setProblems((p) => {
      const next = { ...p };
      delete next[k as ImportField];
      if (k === "phone" || k === "number") { if (next.number === "phoneOrNumber") delete next.number; }
      return next;
    });
  };
  const err = (f: ImportField) => (problems[f] ? t(PROBLEM_KEY[problems[f]!]) : null);
  const born = readBorn(draft.born);
  const estimated = born !== null && born !== "invalid" && born.years !== null;

  function showError(caught: unknown) {
    const code = importCode(caught);
    setError(code ? (`imp.code.${code}` as TranslationKey) : errorMessageKey(caught));
  }

  async function check() {
    const r = checkImportDraft(draft, countryCode ?? "CM");
    setProblems(r.problems ?? {});
    if (!r.record) return;
    setBusy(true);
    setError(null);
    try {
      const list = await checkPatientImport(organizationId, r.record);
      if (list.length > 0) setMatches({ record: r.record, list });
      else await save(r.record, { kind: "create", reason: null });
    } catch (caught) {
      showError(caught);
    }
    setBusy(false);
  }

  async function save(record: ImportRecord, decision: ImportDecision) {
    setBusy(true);
    setError(null);
    try {
      const key = `${requestKey}:${decision.kind === "use_existing" ? decision.patientId : "new"}`;
      const r = await importPatient(organizationId, facilityId, record, decision, key);
      const patient = { id: r.patient_id, name: patientName({ familyName: record.family_name, givenNames: record.given_names }),
        patientNumber: r.patient_number };
      const failed = await sendPhotos(organizationId, r.patient_id, photos, record.register_book, record.register_page);
      if (failed.length > 0) setSaved({ patient, failed });
      else onDone(patient);
    } catch (caught) {
      showError(caught);
    }
    setBusy(false);
  }

  async function retryPhotos() {
    if (!saved) return;
    setBusy(true);
    const failed = await sendPhotos(organizationId, saved.patient.id, saved.failed, draft.book.trim() || null, draft.page.trim() || null);
    setBusy(false);
    if (failed.length > 0) setSaved({ ...saved, failed });
    else onDone(saved.patient);
  }

  function createAnyway() {
    if (!matches) return;
    const why = reason.trim();
    if (why.length < 3) { setReasonError(true); return; }
    setReasonError(false);
    void save(matches.record, { kind: "create", reason: why });
  }

  // Enter in a one-line field saves (or, with matches shown, does nothing: the person chooses).
  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    const target = e.target as HTMLElement;
    if (e.key !== "Enter" || target.tagName !== "INPUT" || (target as HTMLInputElement).type === "checkbox") return;
    if ((target as HTMLInputElement).type === "file") return;
    e.preventDefault();
    if (matches) { if (target.dataset.reason !== undefined) createAnyway(); return; }
    if (!busy) void check();
  }

  if (saved) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border-2 border-line p-4" data-testid="imp-photos-failed">
        <Alert tone="info">{t("imp.photo.someFailed", { name: saved.patient.name, count: saved.failed.length })}</Alert>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => onDone(saved.patient)}>{t("imp.photo.later")}</Button>
          <Button disabled={busy} onClick={() => void retryPhotos()}>{busy ? t("common.loading") : t("imp.photo.retry")}</Button>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-4 rounded-lg border-2 border-line p-4" aria-label={t("imp.title")} data-testid="imp-form"
      onKeyDown={onKeyDown}>
      <div>
        <h3 className="font-bold">{t("imp.title")}</h3>
        <p className="text-sm text-muted">{t("imp.intro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {matches ? (
        <div className="flex flex-col gap-3" data-testid="imp-matches">
          <Alert tone="info">{t("imp.match.intro", { count: matches.list.length })}</Alert>
          <ul className="flex flex-col rounded-lg border border-line">
            {matches.list.map((m) => (
              <li key={m.patientId} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-3 py-2 first:border-t-0">
                <div className="flex flex-col">
                  <span className="font-semibold">{patientName(m)} <span className="font-mono text-sm font-normal text-muted">{m.patientNumber}</span></span>
                  <span className="text-sm text-muted">
                    {[m.dateOfBirth ? `${m.dateOfBirth.slice(0, 4)}${m.dobIsEstimated ? ` (${t("imp.estimated")})` : ""}` : null, m.phone,
                      m.registerNumber ? t("imp.match.number", { number: m.registerNumber }) : null].filter(Boolean).join(" · ")}
                  </span>
                  <span className="flex flex-wrap gap-1 pt-1">
                    {m.reasons.map((r) => <Badge key={r} tone="warning">{t(`imp.reason.${r}`)}</Badge>)}
                  </span>
                </div>
                <Button size="sm" disabled={busy} data-testid="imp-use-existing"
                  onClick={() => void save(matches.record, { kind: "use_existing", patientId: m.patientId })}>
                  {t("imp.match.use")}
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
            <TextField label={t("imp.match.reason")} hint={t("imp.match.reasonHint")} value={reason} maxLength={300}
              data-reason="" error={reasonError ? t("imp.code.REASON_REQUIRED") : null} onChange={(e) => setReason(e.target.value)} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setMatches(null)}>{t("imp.match.back")}</Button>
              <Button variant="secondary" disabled={busy} onClick={createAnyway} data-testid="imp-create-anyway">
                {t("imp.match.createAnyway")}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("imp.familyName")} value={draft.familyName} required autoFocus maxLength={100}
              error={err("familyName")} onChange={(e) => set("familyName", e.target.value)} />
            <TextField label={t("imp.givenNames")} value={draft.givenNames} required maxLength={150}
              error={err("givenNames")} onChange={(e) => set("givenNames", e.target.value)} />
            <div className="flex flex-col gap-1.5">
              <SelectField label={t("imp.sex")} value={draft.sex} required aria-invalid={problems.sex ? true : undefined}
                onChange={(e) => set("sex", e.target.value as ImportDraft["sex"])}>
                <option value="">{t("imp.sexChoose")}</option>
                {IMPORT_SEXES.map((x) => <option key={x} value={x}>{t(`patients.sex.${x}`)}</option>)}
              </SelectField>
              {problems.sex && <p className="text-[13px] text-danger">{err("sex")}</p>}
            </div>
            <TextField label={t("imp.born")} hint={estimated ? t("imp.bornEstimated") : t("imp.bornHint")} value={draft.born}
              required maxLength={10} error={err("born")} onChange={(e) => set("born", e.target.value)} />
            <TextField label={t("imp.phone")} type="tel" inputMode="tel" value={draft.phone} error={err("phone")}
              hint={t("imp.phoneHint")} onChange={(e) => set("phone", e.target.value)} />
            <TextField label={t("imp.number")} value={draft.number} maxLength={40} error={err("number")}
              hint={t("imp.numberHint")} onChange={(e) => set("number", e.target.value)} data-testid="imp-number" />
            <TextField label={t("imp.book")} value={draft.book} maxLength={60} error={err("book")} hint={t("imp.bookHint")}
              onChange={(e) => set("book", e.target.value)} />
            <TextField label={t("imp.page")} value={draft.page} maxLength={20} error={err("page")}
              onChange={(e) => set("page", e.target.value)} />
            <TextField label={t("imp.firstVisit")} hint={t("imp.firstVisitHint")} value={draft.firstVisit} maxLength={10}
              error={err("firstVisit")} onChange={(e) => set("firstVisit", e.target.value)} />
            <label className="flex min-h-11 items-center gap-2 self-end text-sm">
              <input type="checkbox" className="size-5" checked={draft.firstVisitApproximate}
                onChange={(e) => set("firstVisitApproximate", e.target.checked)} />
              {t("imp.firstVisitApproximate")}
            </label>
          </div>
          <TextAreaField label={t("imp.history")} hint={t("imp.historyHint")} rows={3} maxLength={2000} value={draft.history}
            error={err("history")} onChange={(e) => set("history", e.target.value)} />
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-semibold text-ink">{t("imp.diagnoses")}</legend>
            <p className="text-[13px] text-muted">{t("imp.diagnosesHint")}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {KEY_DIAGNOSES.map((d) => (
                <label key={d} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" className="size-5" checked={draft.diagnoses.includes(d)}
                    onChange={(e) => set("diagnoses", e.target.checked ? [...draft.diagnoses, d] : draft.diagnoses.filter((x) => x !== d))} />
                  {t(`chronic.programme.${d}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <TextAreaField label={t("imp.conditions")} hint={t("imp.conditionsHint")} rows={2} maxLength={500} value={draft.conditions}
            error={err("conditions")} onChange={(e) => set("conditions", e.target.value)} data-testid="imp-conditions" />
          <PagePhotoPicker photos={photos} onChange={setPhotos} label={t("imp.photos")} />
          <div className="flex flex-wrap justify-end gap-2">
            {onCancel && <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>}
            <Button disabled={busy || countryCode === null} onClick={() => void check()} data-testid="imp-save">
              {busy ? t("common.loading") : t("imp.save")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
