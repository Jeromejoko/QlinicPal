import { useState, type ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { checkImportDraft, IMPORT_SEXES, KEY_DIAGNOSES, type ImportDraft, type ImportField } from "@/features/patients/register-import";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import { isTranslationKey, type TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { addImportPage, addPageRow, confirmImportBatch, MAX_PAGES, newPendingPage, openImportPage, PHOTO_ACCEPT, stopImportPage,
  PHOTO_MAX_BYTES, PHOTO_TYPES, readImportPage, reviewImportRow, type BatchDetail, type BatchRow, type ImportPage,
  type PendingPage } from "./api";
import { DuplicateChoice } from "./BatchPage";
import { draftFromRecord, flaggedFields, personName, rowCodeKey, STATE_TONE } from "./rows";

/**
 * 02.12 phase 2: register photos. Upload pages (book and page each), have each read by the AI reader when the clinic
 * turned it on, or type its rows; then a person checks EVERY row beside the page photo. Only checked rows are imported.
 */
export default function PhotoBatch({ organizationId, batch, onChange, countryCode }: { organizationId: string; batch: BatchDetail;
  onChange: () => void; countryCode: string | null }) {
  const { t } = useI18n();
  const [pageId, setPageId] = useState<string | null>(null);
  const [result, setResult] = useState<number | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const open = !batch.undone_at;
  const page = batch.pages.find((p) => p.id === pageId) ?? null;
  const ready = batch.rows.filter((r) => r.state === "ready" && r.reviewed).length;

  if (!batch.with_rows) return <Alert tone="info">{t("impb.photos.needAccess")}</Alert>;

  async function importChecked() {
    setBusy(true);
    setError(null);
    try {
      const r = await confirmImportBatch(organizationId, batch.id, null, newIdempotencyKey());
      setResult(r.imported);
      onChange();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {open && <UploadPages organizationId={organizationId} batch={batch} onChange={onChange} />}
      <PageList organizationId={organizationId} batch={batch} selected={pageId} onSelect={setPageId} onChange={onChange} />
      {page && countryCode && (
        <ReviewPage key={page.id} organizationId={organizationId} page={page} batch={batch} onChange={onChange}
          countryCode={countryCode} />
      )}
      {open && (
        <Card className="flex flex-col gap-3 p-5">
          <p className="text-sm">
            {t("impb.photos.importIntro", { ready, toReview: batch.counts.to_review })}
          </p>
          <div>
            <Button onClick={() => void importChecked()} disabled={busy || ready === 0} data-testid="import-checked">
              {t("impb.photos.import", { count: ready })}
            </Button>
          </div>
          {result !== null && <Alert tone="info"><span data-testid="import-result">{t("impb.result", { imported: result })}</span></Alert>}
          {error && <Alert>{t(error)}</Alert>}
        </Card>
      )}
    </div>
  );
}

/** Choose page photos, give each its book and page, send them. The notice comes first (02.12 phase 2, rule 3). */
function UploadPages({ organizationId, batch, onChange }: { organizationId: string; batch: BatchDetail; onChange: () => void }) {
  const { t } = useI18n();
  const [book, setBook] = useState("");
  const [pending, setPending] = useState<PendingPage[]>([]);
  const [rejected, setRejected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const room = MAX_PAGES - batch.pages.length;

  function choose(files: FileList | null) {
    const list = files ? Array.from(files) : [];
    const ok = list.filter((f) => PHOTO_TYPES[f.type] && f.size > 0 && f.size <= PHOTO_MAX_BYTES).slice(0, Math.max(room - pending.length, 0));
    setRejected(list.length - ok.length);
    setPending((current) => [...current, ...ok.map((f) => newPendingPage(f, book))]);
  }

  async function send() {
    setBusy(true);
    setError(null);
    const left: PendingPage[] = [];
    for (const p of pending) {
      try {
        await addImportPage(organizationId, batch.id, p);
      } catch (caught) {
        left.push({ ...p, failed: true });
        setError(errorMessageKey(caught));
      }
    }
    setPending(left);
    setBusy(false);
    onChange();
  }

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="upload-pages">
      <h2 className="text-lg font-bold">{t("impb.photos.add")}</h2>
      <Alert tone="info"><strong data-testid="must-check">{t("impb.mustCheck")}</strong> {t("impb.mustCheckWhy")}</Alert>
      <div className="grid max-w-2xl gap-3 sm:grid-cols-2">
        <TextField label={t("imp.book")} hint={t("impb.photos.bookHint")} value={book} maxLength={60}
          onChange={(e) => setBook(e.target.value)} />
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          {t("impb.photos.choose")}
          <input type="file" multiple accept={PHOTO_ACCEPT} disabled={busy || room <= 0} data-testid="page-files"
            className="text-sm font-normal" onChange={(e) => { choose(e.target.files); e.target.value = ""; }} />
          <span className="text-[13px] font-normal text-muted">{t("impb.photos.chooseHint", { max: MAX_PAGES })}</span>
        </label>
      </div>
      {rejected > 0 && <Alert>{t("impb.photos.rejected", { count: rejected })}</Alert>}
      {pending.length > 0 && (
        <ul className="flex flex-col gap-2">
          {pending.map((p, i) => (
            <li key={p.pageId} className="flex flex-wrap items-end gap-2">
              <span className="min-w-40 flex-1 truncate text-sm">{p.file.name}{p.failed && <> · <span className="text-danger">{t("imp.photo.failed")}</span></>}</span>
              <div className="w-36"><TextField label={t("imp.book")} value={p.book} maxLength={60}
                onChange={(e) => setPending((all) => all.map((x, j) => (j === i ? { ...x, book: e.target.value } : x)))} /></div>
              <div className="w-24"><TextField label={t("imp.page")} value={p.page} maxLength={20} data-testid={`page-number-${i}`}
                onChange={(e) => setPending((all) => all.map((x, j) => (j === i ? { ...x, page: e.target.value } : x)))} /></div>
              <Button size="sm" variant="secondary" onClick={() => setPending((all) => all.filter((_, j) => j !== i))}>{t("imp.photo.remove")}</Button>
            </li>
          ))}
        </ul>
      )}
      {error && <Alert>{t(error)}</Alert>}
      <div>
        <Button disabled={busy || pending.length === 0} onClick={() => void send()} data-testid="send-pages">
          {t("impb.photos.send", { count: pending.length })}
        </Button>
      </div>
    </Card>
  );
}

const pageLabel = (t: ReturnType<typeof useI18n>["t"], p: ImportPage) =>
  p.register_book && p.register_page ? t("imp.pageLabel", { book: p.register_book, page: p.register_page })
    : p.register_book ? t("imp.pageLabelBook", { book: p.register_book })
      : p.register_page ? t("imp.pageLabelPage", { page: p.register_page }) : t("impb.photos.pageN", { n: p.position });

function readErrorKey(code: string | null): TranslationKey {
  const key = `impb.read.${code}`;
  return code && isTranslationKey(key) ? key : "impb.read.other";
}

function PageList({ organizationId, batch, selected, onSelect, onChange }: { organizationId: string; batch: BatchDetail;
  selected: string | null; onSelect: (id: string) => void; onChange: () => void }) {
  const { t } = useI18n();
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<{ page: string; key: TranslationKey } | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  if (batch.pages.length === 0) return <p className="text-muted">{t("impb.photos.none")}</p>;

  // TD-245: a reading that never came back (the server function stopped) is freed for another try.
  async function stop(page: ImportPage) {
    setStopping(page.id);
    setError(null);
    try {
      await stopImportPage(organizationId, page.id, newIdempotencyKey());
    } catch (caught) {
      setError({ page: page.id, key: errorMessageKey(caught) });
    } finally {
      setStopping(null);
      onChange();
    }
  }

  async function read(page: ImportPage) {
    setReading(page.id);
    setError(null);
    try {
      const r = await readImportPage(organizationId, page.id);
      if (r.status === "failed") setError({ page: page.id, key: readErrorKey(r.error_code ?? null) });
      onChange();
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : "";
      setError({ page: page.id, key: isTranslationKey(`impb.read.${code}`) ? `impb.read.${code}` as TranslationKey : errorMessageKey(caught) });
      onChange();
    } finally {
      setReading(null);
    }
  }

  return (
    <ul className="flex flex-col divide-y divide-line rounded-card border-2 border-ink bg-surface" data-testid="page-list">
      {batch.pages.map((p) => {
        const rows = batch.rows.filter((r) => r.page_id === p.id);
        const toCheck = rows.filter((r) => !r.reviewed && !["imported", "rejected", "skipped"].includes(r.state)).length;
        return (
          <li key={p.id} className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 ${selected === p.id ? "bg-brand-soft" : ""}`}
            data-testid={`page-${p.position}`}>
            <div>
              <p className="font-semibold">{pageLabel(t, p)}</p>
              <p className="text-sm text-muted">
                {t(`impb.page.${p.status}`)} · {t("impb.photos.rows", { count: rows.length })}
                {toCheck > 0 && <> · <span className="text-warning">{t("impb.photos.toCheck", { count: toCheck })}</span></>}
              </p>
              {error?.page === p.id && <p className="text-sm text-danger" role="alert">{t(error.key)}</p>}
              {p.status === "failed" && p.error_code && error?.page !== p.id && <p className="text-sm text-danger">{t(readErrorKey(p.error_code))}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {batch.ai_enabled && !batch.undone_at && (p.status === "uploaded" || p.status === "failed") && (
                <Button size="sm" variant="secondary" disabled={reading !== null} onClick={() => void read(p)} data-testid={`read-${p.position}`}>
                  {reading === p.id ? t("impb.photos.reading") : t("impb.photos.read")}
                </Button>
              )}
              {p.status === "reading" && reading !== p.id && batch.with_rows && !batch.undone_at && (
                <Button size="sm" variant="secondary" disabled={stopping !== null} onClick={() => void stop(p)} data-testid={`stop-${p.position}`}>
                  {t("impb.photos.stop")}
                </Button>
              )}
              <Button size="sm" variant={selected === p.id ? "primary" : "secondary"} onClick={() => onSelect(p.id)}
                data-testid={`review-${p.position}`}>{t("impb.photos.review")}</Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The page photo beside its rows. Opening the photo is logged; the link lasts 5 minutes. */
function ReviewPage({ organizationId, page, batch, onChange, countryCode }: { organizationId: string; page: ImportPage;
  batch: BatchDetail; onChange: () => void; countryCode: string }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [adding, setAdding] = useState(false);
  const rows = batch.rows.filter((r) => r.page_id === page.id);

  async function show() {
    setError(null);
    try {
      setUrl(await openImportPage(organizationId, page.id));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }

  return (
    <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="review">
      <div className="lg:sticky lg:top-4 lg:self-start">
        <Card className="flex flex-col gap-2 p-3">
          <p className="font-semibold">{pageLabel(t, page)}</p>
          {url ? (
            <a href={url} target="_blank" rel="noreferrer">
              <img src={url} alt={pageLabel(t, page)} className="max-h-[75vh] w-full rounded object-contain" data-testid="page-image" />
            </a>
          ) : (
            <div>
              <p className="mb-2 text-sm text-muted">{t("impb.review.photoLogged")}</p>
              <Button size="sm" variant="secondary" onClick={() => void show()} data-testid="show-page">{t("impb.review.showPhoto")}</Button>
            </div>
          )}
          {error && <Alert>{t(error)}</Alert>}
        </Card>
      </div>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t("impb.review.intro", { percent: Math.round(batch.threshold * 100) })}</p>
        {rows.length === 0 && <p className="text-muted">{t("impb.review.noRows")}</p>}
        {rows.map((row) => (
          <RowReview key={`${row.id}:${row.row_version}`} organizationId={organizationId} row={row} threshold={batch.threshold}
            countryCode={countryCode} onChange={onChange} locked={!!batch.undone_at} />
        ))}
        {!batch.undone_at && (adding
          ? <RowReview organizationId={organizationId} pageId={page.id} threshold={batch.threshold} countryCode={countryCode}
              onChange={() => { setAdding(false); onChange(); }} onCancel={() => setAdding(false)} locked={false} />
          : <div><Button size="sm" variant="secondary" onClick={() => setAdding(true)} data-testid="add-row">{t("impb.review.addRow")}</Button></div>)}
      </div>
    </section>
  );
}

function Flag({ flag, children }: { flag?: { illegible: boolean; confidence: number | null }; children: ReactNode }) {
  const { t } = useI18n();
  if (!flag) return <>{children}</>;
  return (
    <div className="rounded-[12px] bg-warning-soft p-1.5 ring-2 ring-warning" data-testid="flagged">
      {children}
      <p className="mt-1 text-[13px] font-semibold text-warning">
        {flag.illegible ? t("impb.review.illegible")
          : flag.confidence === null ? t("impb.review.unsure") : t("impb.review.unsurePct", { percent: Math.round(flag.confidence * 100) })}
      </p>
    </div>
  );
}

/** One row to check: confirm as read, correct then confirm, or reject. A new row (no `row`) is typed and saved as checked. */
function RowReview({ organizationId, row, pageId, threshold, countryCode, onChange, onCancel, locked }: { organizationId: string;
  row?: BatchRow; pageId?: string; threshold: number; countryCode: string; onChange: () => void; onCancel?: () => void; locked: boolean }) {
  const { t } = useI18n();
  // The form remounts when the row changes (it is keyed by row version), so the draft starts from the row once.
  const [draft, setDraft] = useState<ImportDraft>(() => draftFromRecord(row?.record));
  const [dirty, setDirty] = useState(!row);
  const [problems, setProblems] = useState<Partial<Record<ImportField, string>>>({});
  const [rejectReason, setRejectReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const flags = row ? flaggedFields(row, threshold) : {};
  const editable = !locked && (!row || !["imported", "skipped"].includes(row.state));

  const set = <K extends keyof ImportDraft>(key: K, value: ImportDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setDirty(true);
  };
  const problem = (f: ImportField) => (problems[f] ? t(`imp.err.${problems[f]}` as TranslationKey) : null);

  async function confirm() {
    setError(null);
    let record: Record<string, unknown> | null = null;
    if (dirty || !row) {
      const checked = checkImportDraft(draft, countryCode);
      if (checked.problems) {
        setProblems(checked.problems);
        return;
      }
      record = { ...checked.record };
    }
    setProblems({});
    setBusy(true);
    try {
      if (row) await reviewImportRow(organizationId, row, { kind: "confirm", record }, newIdempotencyKey());
      else await addPageRow(organizationId, pageId!, record!, newIdempotencyKey());
      onChange();
    } catch (caught) {
      const message = caught instanceof Error || (typeof caught === "object" && caught !== null) ? String((caught as { message?: unknown }).message ?? "") : "";
      const code = /^[A-Z_]+$/.test(message) ? message : null;
      setError(code && isTranslationKey(`imp.code.${code}`) ? `imp.code.${code}` as TranslationKey : errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    if (!row) return;
    setBusy(true);
    setError(null);
    try {
      await reviewImportRow(organizationId, row, { kind: "reject", reason: rejectReason.trim() || null }, newIdempotencyKey());
      onChange();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-4" data-testid={row ? `check-${row.line}` : "new-row"} data-state={row?.state}>
      {row && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{t("impb.review.row", { n: row.line })} · {personName(row)}</span>
          <Badge tone={STATE_TONE[row.state]}>{t(`impb.state.${row.state}`)}</Badge>
          {row.reviewed
            ? <Badge tone="success">{t(`impb.review.${row.review_result ?? "as_read"}`)}{row.reviewed_by ? ` · ${row.reviewed_by}` : ""}</Badge>
            : !["imported", "rejected"].includes(row.state) && <Badge tone="warning" data-testid="not-checked">{t("impb.review.notChecked")}</Badge>}
          {row.state === "error" && <span className="text-sm text-danger">{t(rowCodeKey(row.error_code))}</span>}
          {row.state === "imported" && row.patient_number && <span className="text-sm">{row.patient_number}</span>}
        </div>
      )}
      <fieldset disabled={!editable || busy} className="grid gap-3 sm:grid-cols-2">
        <Flag flag={flags.familyName}><TextField label={t("imp.familyName")} value={draft.familyName} error={problem("familyName")}
          onChange={(e) => set("familyName", e.target.value)} /></Flag>
        <Flag flag={flags.givenNames}><TextField label={t("imp.givenNames")} value={draft.givenNames} error={problem("givenNames")}
          onChange={(e) => set("givenNames", e.target.value)} /></Flag>
        <Flag flag={flags.sex}>
          <SelectField label={t("imp.sex")} value={draft.sex} aria-invalid={problems.sex ? true : undefined}
            onChange={(e) => set("sex", e.target.value as ImportDraft["sex"])}>
            <option value="">{t("imp.sexChoose")}</option>
            {IMPORT_SEXES.map((s) => <option key={s} value={s}>{t(`patients.sex.${s}`)}</option>)}
          </SelectField>
          {problem("sex") && <p className="mt-1 text-[13px] font-semibold text-danger">{problem("sex")}</p>}
        </Flag>
        <Flag flag={flags.born}><TextField label={t("imp.born")} hint={t("imp.bornHint")} value={draft.born} error={problem("born")}
          onChange={(e) => set("born", e.target.value)} /></Flag>
        <Flag flag={flags.phone}><TextField label={t("imp.phone")} value={draft.phone} error={problem("phone")} inputMode="tel"
          onChange={(e) => set("phone", e.target.value)} /></Flag>
        <Flag flag={flags.number}><TextField label={t("imp.number")} value={draft.number} error={problem("number")}
          onChange={(e) => set("number", e.target.value)} /></Flag>
        <Flag flag={flags.book}><TextField label={t("imp.book")} value={draft.book} error={problem("book")}
          onChange={(e) => set("book", e.target.value)} /></Flag>
        <Flag flag={flags.page}><TextField label={t("imp.page")} value={draft.page} error={problem("page")}
          onChange={(e) => set("page", e.target.value)} /></Flag>
        <Flag flag={flags.firstVisit}><TextField label={t("imp.firstVisit")} hint={t("imp.firstVisitHint")} value={draft.firstVisit}
          error={problem("firstVisit")} onChange={(e) => set("firstVisit", e.target.value)} /></Flag>
        <div className="sm:col-span-2">
          <Flag flag={flags.history}><TextAreaField label={t("imp.history")} value={draft.history} error={problem("history")} rows={2}
            onChange={(e) => set("history", e.target.value)} /></Flag>
        </div>
        <div className="sm:col-span-2">
          <Flag flag={flags.diagnoses}>
            <fieldset className="flex flex-wrap gap-3">
              <legend className="mb-1 text-sm font-semibold">{t("imp.diagnoses")}</legend>
              {KEY_DIAGNOSES.map((d) => (
                <label key={d} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft.diagnoses.includes(d)}
                    onChange={(e) => set("diagnoses", e.target.checked ? [...draft.diagnoses, d] : draft.diagnoses.filter((x) => x !== d))} />
                  {t(`chronic.programme.${d}`)}
                </label>
              ))}
            </fieldset>
          </Flag>
        </div>
        <div className="sm:col-span-2">
          <Flag flag={flags.conditions}><TextAreaField label={t("imp.conditions")} hint={t("imp.conditionsHint")} value={draft.conditions}
            error={problem("conditions")} rows={2} onChange={(e) => set("conditions", e.target.value)} data-testid="row-conditions" /></Flag>
        </div>
      </fieldset>
      {error && <Alert>{t(error)}</Alert>}
      {editable && (
        <div className="flex flex-wrap items-end gap-2">
          <Button size="sm" disabled={busy} onClick={() => void confirm()} data-testid="confirm-row">
            {!row ? t("impb.review.saveTyped") : dirty ? t("impb.review.confirmCorrected") : t("impb.review.confirm")}
          </Button>
          {row && row.state !== "rejected" && (rejecting ? (
            <>
              <div className="w-64"><TextField label={t("impb.review.rejectReason")} value={rejectReason} maxLength={300}
                onChange={(e) => setRejectReason(e.target.value)} /></div>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void reject()} data-testid="reject-row">{t("impb.review.reject")}</Button>
            </>
          ) : <Button size="sm" variant="secondary" onClick={() => setRejecting(true)} data-testid="start-reject">{t("impb.review.reject")}</Button>)}
          {!row && onCancel && <Button size="sm" variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>}
        </div>
      )}
      {row && row.reviewed && row.state === "duplicate" && !locked && (
        <DuplicateChoice organizationId={organizationId} row={row} onChange={onChange} />
      )}
    </Card>
  );
}
