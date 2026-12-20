import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { useDateTime } from "@/features/imports/rows";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { canManageGovReports } from "./access";
import {
  approveReport, correctValue, getReport, getReporting, recordExport, recountReport, reviseReport, type HealthReport, type VersionLine,
} from "./api";
import { dataValueCsv, dataValueSet, figureOf, leftOut, periodCode } from "./dhis2";
import { useMonthName } from "./format";
import { ruleSummary } from "./rules";

function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 11.12: one monthly report: its figures, corrections, approval by the owner, the DHIS2 files and the printed form. */
export function GovReportPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const { reportId = "" } = useParams();
  const monthName = useMonthName();
  const organizationId = clinic?.organizationId;
  const [report, setReport] = useState<HealthReport | null>(null);
  const [canApprove, setCanApprove] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [reason, setReason] = useState("");
  const when = useDateTime(report?.site.timezone);

  const open = useCallback((version: number | null) => {
    if (!organizationId) return;
    getReport(organizationId, reportId, version).then((r) => { setReport(r); setError(null); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, reportId]);
  useEffect(() => {
    open(null);
    if (organizationId) getReporting(organizationId).then((r) => setCanApprove(r.can_approve), () => setCanApprove(false));
  }, [open, organizationId]);

  if (clinic && !canManageGovReports(clinic.permissions)) return <Navigate to="/reports" replace />;

  async function act(command: (r: HealthReport) => Promise<HealthReport>) {
    if (!report) return false;
    setBusy(true);
    setError(null);
    try {
      setReport(await command(report));
      return true;
    } catch (caught) {
      setError(errorMessageKey(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!report) return error ? <Alert>{t(error)}</Alert> : <p role="status" className="text-muted">{t("common.loading")}</p>;
  const v = report.version;
  const o = organizationId!;
  const current = v.version === report.current_version;
  const draft = v.status === "draft";
  const editable = current && draft;
  const missing = leftOut(v.lines);
  const unit = report.site.dhis2_org_unit;
  const month = monthName(report.period);
  const byHandEmpty = v.lines.filter((l) => figureOf(l) === null).length;
  const fileName = `${report.site.code}-${periodCode(report.period)}-v${v.version}`;

  async function download(format: "json" | "csv") {
    if (!report || !unit || !v.approved_at) return;
    setError(null);
    try {
      // Logged first: a file the clinic holds is always in the journal.
      await recordExport(o, report.id, v.version, format);
      const set = dataValueSet({ period: report.period, orgUnit: unit, dataSetUid: report.form.data_set_uid, approvedAt: v.approved_at,
        lines: v.lines });
      if (format === "json") saveFile(`${fileName}.json`, JSON.stringify(set, null, 2), "application/json");
      else saveFile(`${fileName}.csv`, dataValueCsv(set), "text/csv");
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }
  async function print() {
    if (!report) return;
    try {
      await recordExport(o, report.id, v.version, "print");
    } catch {
      // Printing must not wait on the journal; the screen is already open to this person.
    }
    window.print();
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-5 print:hidden">
        <Link to="/reports/government" className="text-brand-hover underline">{t("dhis2.report.back")}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-[26px] font-bold">{report.form.name}</h1>
            <p className="text-muted">{t("dhis2.report.siteLine", { site: report.site.name, month, version: v.version })}{" "}
              <Badge tone={draft ? "warning" : "success"} data-testid="report-status">{t(`dhis2.status.${v.status}`)}</Badge>
            </p>
          </div>
          {report.versions.length > 1 && (
            <div className="min-w-56">
              <SelectField label={t("dhis2.report.versions")} value={String(v.version)} onChange={(e) => open(Number(e.target.value))}>
                {report.versions.map((x) => (
                  <option key={x.version} value={x.version}>{t("dhis2.report.viewVersion", { n: x.version, status: t(`dhis2.status.${x.status}`) })}</option>
                ))}
              </SelectField>
            </div>
          )}
        </div>

        {v.approved_at && <p data-testid="approved-by">{t("dhis2.report.approvedBy", { name: v.approved_by ?? "", date: when(v.approved_at) })}</p>}
        {draft && <Alert tone="info">{t("dhis2.report.draftNote")}</Alert>}
        {v.reason && <p className="text-sm">{t("dhis2.report.reasonOf", { reason: v.reason })}</p>}
        <p className="text-sm text-muted">{t("dhis2.report.countedAt", { date: when(v.counted_at) })}</p>
        {report.form.is_example && <Alert tone="info">{t("dhis2.report.warnExample")}</Alert>}
        {(v.warnings.uncoded_diagnoses ?? 0) > 0 && <Alert tone="info">{t("dhis2.report.warnUncoded", { n: v.warnings.uncoded_diagnoses! })}</Alert>}
        {(v.warnings.no_birth_date ?? 0) > 0 && <Alert tone="info">{t("dhis2.report.warnNoBirth", { n: v.warnings.no_birth_date! })}</Alert>}
        {(v.warnings.imported_patients ?? 0) > 0 && (
          <Alert tone="info"><span data-testid="warn-imported">{t("dhis2.report.warnImported", { n: v.warnings.imported_patients! })}</span></Alert>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left" data-testid="report-lines">
            <thead>
              <tr className="border-b border-line-strong text-sm text-muted">
                <th className="py-2 pr-3 font-semibold">{t("dhis2.report.colLine")}</th>
                <th className="py-2 pr-3 text-right font-semibold">{t("dhis2.report.colComputed")}</th>
                <th className="py-2 pr-3 text-right font-semibold">{t("dhis2.report.colFigure")}</th>
                {editable && <th className="py-2"><span className="sr-only">{t("dhis2.report.correct")}</span></th>}
              </tr>
            </thead>
            <tbody>
              {v.lines.map((l) => (
                <LineRow key={l.id} line={l} editable={editable} editing={editing === l.id} busy={busy}
                  onEdit={() => setEditing(editing === l.id ? null : l.id)}
                  onSave={async (value, why) => {
                    if (await act((r) => correctValue(o, r, l.id, value, why, newIdempotencyKey()))) setEditing(null);
                  }} />
              ))}
            </tbody>
          </table>
        </div>

        {error && <Alert>{t(error)}</Alert>}

        {editable && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => void act((r) => recountReport(o, r, newIdempotencyKey()))}>
              {t("dhis2.report.recount")}
            </Button>
            {canApprove ? (
              <Button disabled={busy} data-testid="approve" onClick={() => {
                const extra = byHandEmpty ? `\n\n${t("dhis2.report.approveEmpty", { n: byHandEmpty })}` : "";
                if (window.confirm(t("dhis2.report.approveConfirm") + extra)) void act((r) => approveReport(o, r, newIdempotencyKey()));
              }}>
                {t("dhis2.report.approve")}
              </Button>
            ) : <p className="self-center text-sm text-muted" data-testid="owner-only">{t("dhis2.report.ownerOnly")}</p>}
          </div>
        )}

        {!draft && (
          <Card className="flex max-w-3xl flex-col gap-3 p-5" data-testid="files">
            {!unit && (
              <Alert tone="info">
                {t("dhis2.report.noOrgUnit")} <Link to="/settings/government" className="underline">{t("gov.tab")}</Link>
              </Alert>
            )}
            {missing.noId > 0 && <p className="text-sm">{t("dhis2.report.leftOutId", { n: missing.noId })}</p>}
            {missing.noFigure > 0 && <p className="text-sm">{t("dhis2.report.leftOutFigure", { n: missing.noFigure })}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={!unit} data-testid="download-json" onClick={() => void download("json")}>{t("dhis2.report.json")}</Button>
              <Button size="sm" variant="secondary" disabled={!unit} data-testid="download-csv" onClick={() => void download("csv")}>{t("dhis2.report.csv")}</Button>
              <Button size="sm" variant="secondary" onClick={() => void print()}>{t("dhis2.report.print")}</Button>
            </div>
            <p className="text-[13px] text-muted">{t("dhis2.report.importHint")}</p>
          </Card>
        )}
        {draft && (
          <div><Button size="sm" variant="secondary" onClick={() => void print()}>{t("dhis2.report.print")}</Button></div>
        )}

        {current && !draft && (
          revising ? (
            <form className="flex max-w-xl flex-col gap-2" onSubmit={async (e) => {
              e.preventDefault();
              if (await act((r) => reviseReport(o, r, reason, newIdempotencyKey()))) { setRevising(false); setReason(""); }
            }}>
              <TextField label={t("dhis2.report.reviseReason")} value={reason} minLength={3} maxLength={300} required
                onChange={(e) => setReason(e.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={busy}>{t("dhis2.report.reviseStart", { n: report.current_version + 1 })}</Button>
                <Button size="sm" variant="secondary" onClick={() => setRevising(false)}>{t("common.cancel")}</Button>
              </div>
            </form>
          ) : (
            <div><Button size="sm" variant="secondary" data-testid="revise" onClick={() => setRevising(true)}>{t("dhis2.report.revise")}</Button></div>
          )
        )}
      </div>

      {/* The paper form: counts only, the site, the month, who approved. */}
      <div className="hidden print:block" data-testid="print-form">
        <p className="text-xl font-bold">{clinic?.name}</p>
        <p className="text-lg font-semibold">{t("dhis2.report.printTitle")} · {report.form.name}</p>
        <p>{report.site.name} ({report.site.code}){unit ? ` · DHIS2 ${unit}` : ""} · {month} · {t("dhis2.reports.version", { n: v.version })}</p>
        {draft && <p className="mt-2 text-lg font-bold">{t("dhis2.report.printDraft")}</p>}
        <table className="mt-3 w-full border-collapse text-left text-sm">
          <tbody>
            {v.lines.map((l) => (
              <tr key={l.id} className="border-b border-line">
                <td className="py-1 pr-3">{l.name}</td>
                <td className="py-1 text-right font-semibold">{figureOf(l) ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {v.approved_at && <p className="mt-3">{t("dhis2.report.approvedBy", { name: v.approved_by ?? "", date: when(v.approved_at) })}</p>}
        <p className="mt-10 border-t border-ink pt-1 text-sm" style={{ width: "50%" }}>{t("dhis2.report.signature")}</p>
      </div>
    </div>
  );
}

function LineRow({ line, editable, editing, busy, onEdit, onSave }: {
  line: VersionLine; editable: boolean; editing: boolean; busy: boolean; onEdit: () => void;
  onSave: (value: number | null, reason: string | null) => Promise<void>;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(line.value === null ? "" : String(line.value));
  const [why, setWhy] = useState(line.reason ?? "");
  const figure = figureOf(line);
  const corrected = line.value !== null && line.value !== undefined;
  return (
    <>
      <tr className="border-b border-line align-top" data-testid="report-line">
        <td className="py-2 pr-3">
          <span className="font-medium">{line.name}</span>
          <p className="text-[13px] text-muted">{ruleSummary(line.rule, t)}</p>
          {corrected && line.reason && (
            <p className="text-[13px] text-warning">{t("dhis2.report.correctedBy", { name: line.corrected_by ?? "", reason: line.reason })}</p>
          )}
        </td>
        <td className="py-2 pr-3 text-right tabular-nums">{line.rule ? line.computed : <span className="text-muted">{t("dhis2.report.byHand")}</span>}</td>
        <td className={`py-2 pr-3 text-right font-semibold tabular-nums ${corrected ? "text-warning" : ""}`} data-testid="figure">{figure ?? "—"}</td>
        {editable && (
          <td className="py-2 text-right">
            <Button size="sm" variant="secondary" disabled={busy} onClick={onEdit}>{t("dhis2.report.correct")}</Button>
          </td>
        )}
      </tr>
      {editing && (
        <tr className="border-b border-line">
          <td colSpan={4} className="py-3">
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
              e.preventDefault();
              const n = Number(value);
              void onSave(value.trim() === "" ? null : (Number.isInteger(n) ? n : -1), why);
            }} data-testid="correct-form">
              <div className="w-32">
                <TextField label={t("dhis2.report.figure")} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} />
              </div>
              <div className="min-w-64 flex-1">
                <TextField label={t("dhis2.report.reason")} value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} />
              </div>
              <Button type="submit" size="sm" disabled={busy || value.trim() === ""}>{t("dhis2.report.saveCorrection")}</Button>
              {corrected && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void onSave(null, null)}>{t("dhis2.report.useComputed")}</Button>
              )}
            </form>
          </td>
        </tr>
      )}
    </>
  );
}
