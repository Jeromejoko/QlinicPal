import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { canManageGovReports } from "./access";
import { useMonthName } from "./format";
import { endedMonths, getReporting, listReports, prepareReport, type Reporting, type ReportSummary } from "./api";

/** 11.12: Reports → Government reports. Prepare a site's month on a form; the reports already prepared. */
export function GovReportsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const monthName = useMonthName();
  const organizationId = clinic?.organizationId;
  const [reporting, setReporting] = useState<Reporting | null>(null);
  const [reports, setReports] = useState<ReportSummary[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [formId, setFormId] = useState("");
  const [period, setPeriod] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!organizationId) return;
    Promise.all([getReporting(organizationId), listReports(organizationId)]).then(([r, list]) => {
      setReporting(r);
      setReports(list);
      setSiteId((s) => s || r.sites[0]?.id || "");
      setFormId((f) => f || r.forms.find((x) => !x.archived)?.id || "");
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId]);

  const site = reporting?.sites.find((s) => s.id === siteId);
  const timezone = site?.timezone;
  const months = useMemo(() => (timezone ? endedMonths(timezone) : []), [timezone]);
  const chosen = months.includes(period) ? period : (months[0] ?? "");

  if (clinic && !canManageGovReports(clinic.permissions)) return <Navigate to="/reports" replace />;
  const forms = reporting?.forms.filter((f) => !f.archived) ?? [];

  async function prepare() {
    if (!organizationId || !siteId || !formId || !chosen) return;
    setBusy(true);
    setError(null);
    try {
      const report = await prepareReport(organizationId, siteId, formId, chosen, newIdempotencyKey());
      navigate(`/reports/government/${report.id}`);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("dhis2.reports.title")} back={<Link to="/reports" className="text-brand-hover underline">← {t("nav.reports")}</Link>}>
        <p className="w-full max-w-3xl text-muted">{t("dhis2.reports.intro")}</p>
      </PageHeader>
      {reporting && forms.length === 0 && (
        <Alert tone="info">
          {t("dhis2.reports.noForm")}{" "}
          <Link to="/settings/government" className="underline">{t("dhis2.reports.setup")}</Link>
        </Alert>
      )}
      {reporting && forms.length > 0 && (
        <Card className="flex max-w-4xl flex-col gap-3 p-5">
          <form className="grid items-end gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void prepare(); }} data-testid="prepare">
            <SelectField label={t("dhis2.reports.site")} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {reporting.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
            </SelectField>
            <SelectField label={t("dhis2.reports.form")} value={formId} onChange={(e) => setFormId(e.target.value)}>
              {forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </SelectField>
            <SelectField label={t("dhis2.reports.month")} value={chosen} onChange={(e) => setPeriod(e.target.value)}>
              {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </SelectField>
            <Button type="submit" disabled={busy || !siteId || !formId || !chosen}>{t("dhis2.reports.prepare")}</Button>
          </form>
          <Link to="/settings/government" className="text-sm text-brand-hover underline">{t("dhis2.reports.setup")}</Link>
        </Card>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {reports && (reports.length === 0 ? <p className="text-muted">{t("dhis2.reports.none")}</p> : (
        <ul className="flex max-w-4xl flex-col divide-y divide-line" data-testid="report-list">
          {reports.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <span className="font-semibold">{monthName(r.period)}</span> · {r.site_name} · {r.form_name}{" "}
                <Badge tone={r.status === "approved" ? "success" : "warning"}>{t(`dhis2.status.${r.status}`)}</Badge>
                <p className="text-sm text-muted">{t("dhis2.reports.version", { n: r.current_version })}</p>
              </div>
              <Link to={`/reports/government/${r.id}`} className="text-brand-hover underline">{t("dhis2.reports.open")}</Link>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
