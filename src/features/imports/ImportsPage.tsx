import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { canImportBulk } from "./access";
import { createImportBatch, listImportBatches, setImportAi, stageImportRows, type Batch, type ImportOverview } from "./api";
import { downloadTemplate, loadImportSetup, readSpreadsheetFile, SPREADSHEET_ACCEPT, type ImportSetup } from "./files";
import { batchStatus, useDateTime } from "./rows";
import { CHUNK, readTemplate } from "./template";


/** 02.12 phase 2: Settings → Import patients. A spreadsheet or photos of the register, each as a batch. */
export function ImportsPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const discarded = useLocation().state as { discarded?: boolean; filesLeft?: boolean } | null;
  const organizationId = clinic?.organizationId;
  const [overview, setOverview] = useState<ImportOverview | null>(null);
  const [setup, setSetup] = useState<ImportSetup | null>(null);
  const [facilityId, setFacilityId] = useState("");
  const [loadError, setLoadError] = useState<TranslationKey | null>(null);
  const [fileError, setFileError] = useState<TranslationKey | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    if (!organizationId) return;
    Promise.all([listImportBatches(organizationId), loadImportSetup(organizationId)]).then(([o, s]) => {
      setOverview(o);
      setSetup(s);
      setFacilityId((current) => current || s.sites[0]?.id || "");
    }, (caught: unknown) => setLoadError(errorMessageKey(caught)));
  }, [organizationId]);
  useEffect(load, [load]);

  if (clinic && !canImportBulk(clinic.permissions)) return <Navigate to="/patients" replace />;
  const site = setup?.sites.find((s) => s.id === facilityId);

  async function chooseSpreadsheet(file: File | undefined) {
    if (!file || !organizationId || !setup || !facilityId) return;
    setFileError(null);
    setBusy(true);
    try {
      let cells;
      try {
        cells = await readSpreadsheetFile(file);
      } catch {
        setFileError("impb.file.unreadable");
        return;
      }
      const read = readTemplate(cells, setup.countryCode);
      if ("error" in read) {
        setFileError(`impb.file.${read.error}`);
        return;
      }
      const batch = await createImportBatch(organizationId, facilityId, "spreadsheet", file.name, newIdempotencyKey());
      setProgress({ done: 0, total: read.lines.length });
      for (let i = 0; i < read.lines.length; i += CHUNK) {
        const chunk = read.lines.slice(i, i + CHUNK).map((l) => ({ line: l.line, record: l.record }));
        await stageImportRows(organizationId, batch.id, chunk, newIdempotencyKey());
        setProgress({ done: Math.min(i + CHUNK, read.lines.length), total: read.lines.length });
      }
      navigate(`/settings/import/${batch.id}`);
    } catch (caught) {
      setFileError(errorMessageKey(caught));
      load();
    } finally {
      setBusy(false);
      setProgress(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function startPhotos() {
    if (!organizationId || !facilityId) return;
    setBusy(true);
    try {
      const batch = await createImportBatch(organizationId, facilityId, "photos", null, newIdempotencyKey());
      navigate(`/settings/import/${batch.id}`);
    } catch (caught) {
      setFileError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const templateNames = { file: t("impb.template.file"), sheet: t("impb.template.sheet"), help: t("impb.template.help") };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      <div>
        <h2 className="text-xl font-bold">{t("impb.title")}</h2>
        <p className="mt-1 max-w-3xl text-muted">{t("impb.intro")}</p>
      </div>
      {loadError && <Alert>{t(loadError)}</Alert>}
      {discarded?.discarded && (
        <Alert tone="info"><span data-testid="discarded">{t(discarded.filesLeft ? "impb.discard.doneFilesLeft" : "impb.discard.done")}</span></Alert>
      )}
      {setup && setup.sites.length > 1 && (
        <div className="max-w-sm">
          <SelectField label={t("register.site")} value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
            {setup.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
          </SelectField>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col gap-3 p-5">
          <h3 className="text-lg font-bold">{t("impb.sheet.title")}</h3>
          <p className="text-sm text-muted">{t("impb.sheet.intro")}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" data-testid="template-xlsx"
              onClick={() => void downloadTemplate("xlsx", locale, templateNames).catch(() => setFileError("common.error"))}>
              {t("impb.template.xlsx")}
            </Button>
            <Button size="sm" variant="secondary" data-testid="template-csv"
              onClick={() => void downloadTemplate("csv", locale, templateNames)}>
              {t("impb.template.csv")}
            </Button>
          </div>
          <label className="flex flex-col gap-1.5 text-sm font-semibold">
            {t("impb.sheet.choose")}
            <input ref={fileInput} type="file" accept={SPREADSHEET_ACCEPT} disabled={busy || !setup} data-testid="spreadsheet-file"
              className="text-sm font-normal" onChange={(e) => void chooseSpreadsheet(e.target.files?.[0])} />
          </label>
          {progress && <p role="status" className="text-sm">{t("impb.sheet.progress", { done: progress.done, total: progress.total })}</p>}
          {fileError && <Alert>{t(fileError)}</Alert>}
        </Card>

        <Card className="flex flex-col gap-3 p-5">
          <h3 className="text-lg font-bold">{t("impb.photos.title")}</h3>
          <p className="text-sm text-muted">{t("impb.photos.intro")}</p>
          <Alert tone="info"><strong>{t("impb.mustCheck")}</strong> {t("impb.mustCheckWhy")}</Alert>
          {overview && !overview.can_review && <p className="text-sm text-muted" data-testid="photos-need-access">{t("impb.photos.needAccess")}</p>}
          {overview && (
            <p className="text-sm" data-testid="ai-state">
              {overview.ai_enabled ? t("impb.ai.on") : t("impb.ai.off")}
            </p>
          )}
          <div>
            <Button onClick={() => void startPhotos()} disabled={busy || !overview?.can_review || !facilityId} data-testid="start-photos">
              {t("impb.photos.start")}
            </Button>
          </div>
        </Card>
      </div>

      {overview?.can_set_ai && organizationId && <AiSetting organizationId={organizationId} overview={overview} onSaved={load}
        timeZone={site?.timezone} />}

      {overview && <BatchList batches={overview.batches} timeZone={site?.timezone} />}
    </div>
  );
}

/** The owner turns AI reading on or off for the clinic (ADR 0009), and sets when a field is highlighted. */
function AiSetting({ organizationId, overview, onSaved, timeZone }: { organizationId: string; overview: ImportOverview;
  onSaved: () => void; timeZone: string | undefined }) {
  const { t } = useI18n();
  const when = useDateTime(timeZone);
  const [threshold, setThreshold] = useState(String(Math.round(overview.threshold * 100)));
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await setImportAi(organizationId, enabled, Number(threshold) / 100, newIdempotencyKey());
      onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="flex max-w-3xl flex-col gap-3 p-5" data-testid="ai-setting">
      <h3 className="text-lg font-bold">{t("impb.ai.title")}</h3>
      <p className="text-sm text-muted">{t("impb.ai.intro")}</p>
      {overview.ai_enabled && overview.ai_enabled_at && (
        <p className="text-sm">{t("impb.ai.enabledBy", { by: overview.ai_enabled_by ?? "", date: when(overview.ai_enabled_at) })}</p>
      )}
      <div className="max-w-xs">
        <SelectField label={t("impb.ai.threshold")} hint={t("impb.ai.thresholdHint")} value={threshold}
          onChange={(e) => setThreshold(e.target.value)}>
          {[50, 60, 70, 75, 80, 85, 90, 95].map((v) => <option key={v} value={v}>{v} %</option>)}
        </SelectField>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap gap-2">
        {overview.ai_enabled ? (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save(true)}>{t("impb.ai.saveThreshold")}</Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void save(false)} data-testid="ai-turn-off">{t("impb.ai.turnOff")}</Button>
          </>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => void save(true)} data-testid="ai-turn-on">{t("impb.ai.turnOn")}</Button>
        )}
      </div>
    </Card>
  );
}

function BatchList({ batches, timeZone }: { batches: Batch[]; timeZone: string | undefined }) {
  const { t } = useI18n();
  const when = useDateTime(timeZone);
  if (batches.length === 0) return <p className="text-muted">{t("impb.list.none")}</p>;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-lg font-bold">{t("impb.list.title")}</h3>
      <ul className="flex flex-col divide-y divide-line rounded-card border-2 border-ink bg-surface" data-testid="batch-list">
        {batches.map((b) => {
          const status = batchStatus(b);
          return (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <Link to={`/settings/import/${b.id}`} className="font-semibold text-brand hover:text-brand-hover">
                  {b.kind === "spreadsheet" ? (b.file_name ?? t("impb.kind.spreadsheet")) : t("impb.kind.photos")}
                </Link>
                <p className="text-sm text-muted">{when(b.created_at)} · {b.created_by}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {b.kind === "photos" && <span>{t("impb.count.pages", { count: b.page_counts.total })}</span>}
                <span>{t("impb.count.imported", { imported: b.counts.imported, rows: b.counts.rows })}</span>
                <Badge tone={status.tone}>{t(status.key)}</Badge>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
