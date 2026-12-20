import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { formatPhone } from "@/lib/phone";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { confirmImportBatch, decideImportRow, discardImportBatch, getImportBatch, undoImportBatch, type BatchDetail, type BatchRow,
  type RowDecision } from "./api";
import { loadImportSetup, recordValues, saveFile, type ImportSetup } from "./files";
import { canImportBulk } from "./access";
import { batchStatus, personName, rowCodeKey, STATE_TONE, useDateTime } from "./rows";
import { errorReportCsv } from "./template";

const PhotoBatch = lazy(() => import("./PhotoBatch"));

/** 02.12 phase 2: one import batch. A spreadsheet's lines, or register photos and their rows; then Import and Undo. */
export function BatchPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const { batchId } = useParams();
  const organizationId = clinic?.organizationId;
  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [setup, setSetup] = useState<ImportSetup | null>(null);

  const load = useCallback(() => {
    if (!organizationId || !batchId) return;
    getImportBatch(organizationId, batchId).then(setBatch, (caught: unknown) =>
      setError((caught as { message?: unknown } | null)?.message === "BATCH_DISCARDED" ? "impb.discard.gone" : errorMessageKey(caught)));
  }, [organizationId, batchId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (organizationId) loadImportSetup(organizationId).then(setSetup, () => setSetup(null));
  }, [organizationId]);
  const timeZone = setup?.sites.find((s) => s.id === batch?.facility_id)?.timezone;

  if (clinic && !canImportBulk(clinic.permissions)) return <Navigate to="/patients" replace />;
  return (
    <div className="flex flex-col gap-6">
      <Link to="/settings/import" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:text-brand-hover">
        ← {t("impb.title")}
      </Link>
      {error && <Alert>{t(error)}</Alert>}
      {batch && organizationId && (
        <>
          <BatchSummary batch={batch} />
          {batch.kind === "spreadsheet"
            ? <SpreadsheetBatch organizationId={organizationId} batch={batch} onChange={load} />
            : (
              <Suspense fallback={<p role="status" className="text-muted">{t("common.loading")}</p>}>
                <PhotoBatch organizationId={organizationId} batch={batch} onChange={load} countryCode={setup?.countryCode ?? null} />
              </Suspense>
            )}
          <UndoCard organizationId={organizationId} batch={batch} onChange={load} timeZone={timeZone} />
          <DiscardCard organizationId={organizationId} batch={batch} />
        </>
      )}
    </div>
  );
}

function BatchSummary({ batch }: { batch: BatchDetail }) {
  const { t } = useI18n();
  const status = batchStatus(batch);
  const c = batch.counts;
  const items: [TranslationKey, number][] = batch.kind === "photos"
    ? [["impb.sum.pages", batch.page_counts.total], ["impb.sum.pagesRead", batch.page_counts.read], ["impb.sum.extracted", c.rows],
      ["impb.sum.reviewed", c.reviewed], ["impb.sum.imported", c.imported], ["impb.sum.rejected", c.rejected]]
    : [["impb.sum.lines", c.rows], ["impb.sum.ready", c.ready], ["impb.sum.duplicate", c.duplicate], ["impb.sum.error", c.error],
      ["impb.sum.skipped", c.skipped], ["impb.sum.imported", c.imported]];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">
          {batch.kind === "spreadsheet" ? (batch.file_name ?? t("impb.kind.spreadsheet")) : t("impb.kind.photos")}
        </h1>
        <Badge tone={status.tone} data-testid="batch-status">{t(status.key)}</Badge>
      </div>
      <dl className="flex flex-wrap gap-2" data-testid="batch-counts">
        {items.map(([key, n]) => (
          <div key={key} className="rounded-[10px] border border-line bg-surface px-3 py-2">
            <dt className="text-[13px] text-muted">{t(key)}</dt>
            <dd className="text-lg font-bold">{n}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type Filter = "all" | "problems" | "ready" | "imported";

function SpreadsheetBatch({ organizationId, batch, onChange }: { organizationId: string; batch: BatchDetail; onChange: () => void }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<Filter>(batch.counts.error + batch.counts.duplicate > 0 ? "problems" : "all");
  const [open, setOpen] = useState<string | null>(null);
  const [result, setResult] = useState<{ imported: number; duplicate: number; error: number } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const done = !!batch.undone_at;
  const rows = batch.rows.filter((r) => filter === "all" || (filter === "problems" ? ["error", "duplicate"].includes(r.state)
    : r.state === filter));
  const rejected = batch.rows.filter((r) => ["error", "duplicate", "skipped"].includes(r.state));

  async function importReady() {
    setBusy(true);
    setError(null);
    try {
      const r = await confirmImportBatch(organizationId, batch.id, null, newIdempotencyKey());
      setResult(r);
      onChange();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  function report() {
    const reason = (r: BatchRow) => r.state === "duplicate" ? t("impb.state.duplicate") : r.state === "skipped" ? t("impb.state.skipped")
      : t(rowCodeKey(r.error_code));
    saveFile(errorReportCsv(rejected.map((r) => ({ line: r.line, values: recordValues(r.record), reason: reason(r) })), locale,
      { line: t("impb.col.line"), reason: t("impb.col.reason") }), `${t("impb.report.file")}.csv`);
  }

  return (
    <section className="flex flex-col gap-4">
      {!done && !batch.first_imported_at && <Alert tone="info">{t("impb.sheet.checkFirst")}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        {!done && (
          <Button onClick={() => void importReady()} disabled={busy || batch.counts.ready === 0} data-testid="import-ready">
            {t("impb.sheet.import", { count: batch.counts.ready })}
          </Button>
        )}
        <Button variant="secondary" onClick={report} disabled={rejected.length === 0} data-testid="error-report">
          {t("impb.report.download", { count: rejected.length })}
        </Button>
      </div>
      {result && (
        <Alert tone="info">
          <span data-testid="import-result">{t("impb.result", { imported: result.imported })}</span>
          {result.duplicate > 0 && <> {t("impb.resultDuplicate", { count: result.duplicate })}</>}
          {result.error > 0 && <> {t("impb.resultError", { count: result.error })}</>}
        </Alert>
      )}
      {error && <Alert>{t(error)}</Alert>}
      <div role="tablist" className="flex flex-wrap gap-1">
        {(["all", "problems", "ready", "imported"] as const).map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "primary" : "secondary"} role="tab" aria-selected={filter === f}
            onClick={() => setFilter(f)}>{t(`impb.filter.${f}`)}</Button>
        ))}
      </div>
      <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
        <table className="w-full text-left text-sm" data-testid="preview">
          <thead className="border-b border-line text-muted">
            <tr>
              <th className="px-3 py-2">{t("impb.col.line")}</th>
              <th className="px-3 py-2">{t("impb.col.name")}</th>
              <th className="px-3 py-2">{t("impb.col.born")}</th>
              <th className="px-3 py-2">{t("imp.phone")}</th>
              <th className="px-3 py-2">{t("imp.number")}</th>
              <th className="px-3 py-2">{t("impb.col.state")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <RowLines key={row.id} row={row} open={open === row.id} onToggle={() => setOpen(open === row.id ? null : row.id)}
                panel={done ? null : <DuplicateChoice organizationId={organizationId} row={row} onChange={onChange} />} />
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-4 text-muted">{t("impb.filter.none")}</p>}
      </div>
    </section>
  );
}

/** A preview line, and under it what can be done about it (when open). */
function RowLines({ row, open, onToggle, panel }: { row: BatchRow; open: boolean; onToggle: () => void; panel: ReactNode }) {
  const { t } = useI18n();
  const v = recordValues(row.record);
  const actionable = panel !== null && ["duplicate", "error", "ready", "skipped"].includes(row.state);
  return (
    <>
      <tr className="border-b border-line align-top" data-testid={`row-${row.line}`} data-state={row.state}>
        <td className="px-3 py-2 tabular-nums">{row.line}</td>
        <td className="px-3 py-2 font-semibold">{personName(row)}</td>
        <td className="px-3 py-2">{v.born}</td>
        <td className="px-3 py-2">{formatPhone(v.phone) || v.phone}</td>
        <td className="px-3 py-2">{v.legacy_register_number}</td>
        <td className="px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATE_TONE[row.state]}>{t(`impb.state.${row.state}`)}</Badge>
            {row.state === "error" && <span className="text-danger">{t(rowCodeKey(row.error_code))}</span>}
            {row.state === "imported" && row.patient_id && (
              <Link to={`/patients/${row.patient_id}`} className="font-semibold text-brand">{row.patient_number}</Link>
            )}
            {row.undo_result && <Badge tone="neutral">{t(`impb.undo.${row.undo_result}`)}</Badge>}
            {actionable && (
              <Button size="sm" variant="secondary" onClick={onToggle} aria-expanded={open} data-testid={`open-${row.line}`}>
                {row.state === "duplicate" ? t("impb.choose") : t("impb.more")}
              </Button>
            )}
          </div>
        </td>
      </tr>
      {open && actionable && <tr className="border-b border-line bg-canvas"><td colSpan={6} className="px-3 py-3">{panel}</td></tr>}
    </>
  );
}

/**
 * What to do with a line: for a likely duplicate, use one of the existing records or create a new one with a reason; any
 * line can be skipped (not imported), and a skipped one included again.
 */
export function DuplicateChoice({ organizationId, row, onChange }: { organizationId: string; row: BatchRow; onChange: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState(row.decision_reason ?? "");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  async function decide(decision: RowDecision) {
    setBusy(true);
    setError(null);
    try {
      await decideImportRow(organizationId, row, decision, newIdempotencyKey());
      onChange();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }
  if (row.state === "skipped") {
    return <Button size="sm" variant="secondary" disabled={busy} onClick={() => void decide({ kind: "include" })}>{t("impb.include")}</Button>;
  }
  const duplicate = row.state === "duplicate" || (row.matches?.length ?? 0) + (row.in_file?.length ?? 0) > 0;
  return (
    <div className="flex flex-col gap-3" data-testid="row-choice">
      {duplicate && (row.matches?.length ?? 0) > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">{t("imp.match.intro", { count: row.matches!.length })}</p>
          <ul className="flex flex-col gap-2">
            {row.matches!.map((m) => (
              <li key={m.patient_id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-surface px-3 py-2">
                <span className="text-sm">
                  <strong>{m.family_name} {m.given_names}</strong> · {m.patient_number}
                  {m.phone && <> · {formatPhone(m.phone)}</>}
                  {m.legacy_register_number && <> · {t("imp.match.number", { number: m.legacy_register_number })}</>}
                  {" · "}{m.reasons.map((r) => t(`imp.reason.${r}`)).join(", ")}
                </span>
                <Button size="sm" variant={row.decision_patient_id === m.patient_id ? "primary" : "secondary"} disabled={busy}
                  onClick={() => void decide({ kind: "use_existing", patientId: m.patient_id })}>{t("imp.match.use")}</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {duplicate && (row.in_file?.length ?? 0) > 0 && (
        <p className="text-sm" data-testid="in-file">
          {t("impb.inFile", { lines: row.in_file!.map((m) => m.line).join(", ") })}
        </p>
      )}
      {duplicate && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-64 flex-1">
            <TextField label={t("imp.match.reason")} hint={t("imp.match.reasonHint")} value={reason} maxLength={300}
              onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button size="sm" disabled={busy || reason.trim().length < 3} onClick={() => void decide({ kind: "create", reason: reason.trim() })}>
            {t("imp.match.createAnyway")}
          </Button>
        </div>
      )}
      {error && <Alert>{t(error)}</Alert>}
      <div>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void decide({ kind: "skip" })} data-testid="skip-row">
          {t("impb.skip")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Undo, within 24 hours of the first import: new records nobody has used since are removed (kept, hidden); records used
 * since are kept and listed; lines added to an existing record are taken off it.
 */
function UndoCard({ organizationId, batch, onChange, timeZone }: { organizationId: string; batch: BatchDetail; onChange: () => void;
  timeZone: string | undefined }) {
  const { t } = useI18n();
  const when = useDateTime(timeZone);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Read once when the card opens; the server refuses a late undo anyway (UNDO_EXPIRED).
  const [openedAt] = useState(() => Date.now());
  const kept = batch.rows.filter((r) => r.undo_result === "kept");
  if (batch.undone_at) {
    return (
      <Card className="flex flex-col gap-2 p-5" data-testid="undone">
        <h2 className="text-lg font-bold">{t("impb.undo.doneTitle")}</h2>
        <p className="text-sm">{t("impb.undo.doneCounts", { removed: batch.counts.removed, kept: batch.counts.kept,
          unlinked: batch.counts.unlinked })}</p>
        {kept.length > 0 && (
          <>
            <p className="text-sm">{t("impb.undo.keptIntro")}</p>
            <ul className="list-disc pl-5 text-sm">
              {kept.map((r) => <li key={r.id}><Link className="text-brand" to={`/patients/${r.patient_id}`}>{r.patient_number}</Link> · {personName(r)}</li>)}
            </ul>
          </>
        )}
      </Card>
    );
  }
  if (!batch.first_imported_at || !batch.undo_until || openedAt > Date.parse(batch.undo_until)) return null;
  async function undo() {
    setBusy(true);
    setError(null);
    try {
      await undoImportBatch(organizationId, batch.id, reason.trim(), newIdempotencyKey());
      onChange();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="flex max-w-3xl flex-col gap-3 p-5" data-testid="undo-card">
      <h2 className="text-lg font-bold">{t("impb.undo.title")}</h2>
      <p className="text-sm text-muted">{t("impb.undo.intro", { until: when(batch.undo_until) })}</p>
      <TextField label={t("impb.undo.reason")} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)}
        data-testid="undo-reason" />
      {error && <Alert>{t(error)}</Alert>}
      <div>
        <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void undo()} data-testid="undo">
          {t("impb.undo.button")}
        </Button>
      </div>
    </Card>
  );
}

/** TD-244: a batch nothing was imported from can be thrown away (a stopped upload, the wrong file). */
function DiscardCard({ organizationId, batch }: { organizationId: string; batch: BatchDetail }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Photos are the reviewers' work: only they may throw them away (the server checks too).
  if (batch.first_imported_at || batch.undone_at || (batch.kind === "photos" && !batch.with_rows)) return null;
  async function discard() {
    setBusy(true);
    setError(null);
    try {
      const r = await discardImportBatch(organizationId, batch.id, newIdempotencyKey());
      navigate("/settings/import", { state: { discarded: true, filesLeft: r.filesLeft } });
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }
  return (
    <Card className="flex max-w-3xl flex-col gap-3 p-5" data-testid="discard-card">
      <h2 className="text-lg font-bold">{t("impb.discard.title")}</h2>
      <p className="text-sm text-muted">{t(batch.kind === "photos" ? "impb.discard.introPhotos" : "impb.discard.intro")}</p>
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap gap-2">
        {asking ? (
          <>
            <Button variant="danger" disabled={busy} onClick={() => void discard()} data-testid="discard-confirm">
              {t("impb.discard.confirm")}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setAsking(false)}>{t("common.cancel")}</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => setAsking(true)} data-testid="discard">{t("impb.discard.button")}</Button>
        )}
      </div>
    </Card>
  );
}
