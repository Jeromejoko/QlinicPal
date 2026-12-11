import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { buttonClass } from "@/components/ui/styles";
import { bookUrl } from "@/features/appointments/api";
import { SelectField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { financeStatement, accountsPayable, accountsReceivable, type Payables, type Receivables, type Statement } from "@/features/finance/payables-api";
import { loadSites, type Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { SetupChecklist } from "./SetupChecklist";
import { APPROVAL_KINDS, loadDashboard, type ApprovalKind, type DashboardSummary } from "./api";

/** A date as YYYY-MM-DD in a timezone. */
const dayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

type Tile = { label: string; value: string; to: string; alert?: boolean };
type Finance = { today: Statement; month: Statement; receivables: Receivables; payables: Payables };

const APPROVAL_LINKS: Record<ApprovalKind, string> = {
  billing: "/finance/invoices?view=approvals", expenses: "/finance/expenses", supplier_bills: "/finance/suppliers",
  stock_adjustments: "/stock/adjustments", stock_counts: "/stock/counts", cash_sessions: "/finance/sessions",
};

/** 09.01-09.05: where people land. Each section shows only if the server returns it; every figure links to its records. */
export function DashboardPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const money = useMoney();
  const organizationId = clinic?.organizationId;
  const canFinance = clinic?.permissions.has("finance.reports.read") ?? false;
  const canBook = clinic?.permissions.has("appointment.manage") ?? false;
  const canSetUp = clinic?.permissions.has("clinic.settings.manage") ?? false;
  // Laboratory is the worklist only (UX restructure PR 3): owners without it read lab counts in Reports.
  const labCounts = clinic?.permissions.has("lab.worklist.read") ? "/lab" : "/reports";
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [finance, setFinance] = useState<Finance | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (organizationId) loadSites(organizationId).then(setSites, () => setSites([]));
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId) return;
    let live = true;
    const site = siteId || null;
    loadDashboard(organizationId, site).then((r) => { if (live) { setData(r); setError(null); } },
      (caught: unknown) => live && setError(errorMessageKey(caught)));
    if (canFinance) {
      // "Today" in the chosen site's timezone (the first site when all are shown).
      const zone = sites.find((s) => s.id === siteId)?.timezone ?? sites[0]?.timezone;
      if (!zone) return () => { live = false; };
      const today = dayIn(zone);
      Promise.all([financeStatement(organizationId, site, today, today),
        financeStatement(organizationId, site, `${today.slice(0, 8)}01`, today),
        accountsReceivable(organizationId, site), accountsPayable(organizationId, site)])
        .then(([d, m, r, p]) => { if (live) setFinance({ today: d, month: m, receivables: r, payables: p }); },
          (caught: unknown) => live && setError(errorMessageKey(caught)));
    }
    return () => { live = false; };
  }, [organizationId, siteId, canFinance, sites]);

  const count = (v: number) => String(v);
  const approvals = data ? APPROVAL_KINDS.filter((k) => data.approvals[k] !== undefined) : [];
  const nothing = data && !data.reception && !data.clinical && !data.lab && !data.management && approvals.length === 0 && !canFinance;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold">{t("nav.dashboard")}</h1>
          <p className="text-muted">{t("dash.intro")}</p>
        </div>
        {canBook && <Link to={bookUrl()} className={buttonClass()}>{t("book.button")}</Link>}
        {sites.length > 1 && (
          <div className="w-60">
            <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              <option value="">{t("dash.allSites")}</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
      </div>
      {canSetUp && organizationId && <SetupChecklist organizationId={organizationId} />}
      {error && <Alert>{t(error)}</Alert>}
      {nothing && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("dash.nothing")}</p>}

      {data && approvals.length > 0 && (
        <Section title={t("dash.approvals")} testId="dash-approvals" tiles={approvals.map((k) => ({
          label: t(`dash.approval.${k}`), value: count(data.approvals[k]!), to: APPROVAL_LINKS[k], alert: data.approvals[k]! > 0 }))} />
      )}

      {data?.reception && (
        <Section title={t("dash.reception")} testId="dash-reception" tiles={[
          { label: t("dash.waitingTriage"), value: count(data.reception.waitingTriage), to: "/visits" },
          { label: t("dash.waitingDoctor"), value: count(data.reception.waitingDoctor), to: "/visits" },
          { label: t("dash.urgentWaiting"), value: count(data.reception.urgentWaiting), to: "/visits", alert: data.reception.urgentWaiting > 0 },
          { label: t("dash.inCare"), value: count(data.reception.inCare), to: "/visits" },
          { label: t("dash.done"), value: count(data.reception.done), to: "/visits" },
          { label: t("dash.cancelledVisits"), value: count(data.reception.cancelled), to: "/visits" },
          { label: t("dash.apptToCome"), value: count(data.reception.appointments.toCome), to: "/appointments" },
          { label: t("dash.apptLate"), value: count(data.reception.appointments.late), to: "/appointments",
            alert: data.reception.appointments.late > 0 },
          { label: t("dash.apptArrived"), value: count(data.reception.appointments.arrived), to: "/appointments" },
          { label: t("dash.apptNoShow"), value: count(data.reception.appointments.noShow), to: "/appointments" },
          { label: t("dash.newPatients"), value: count(data.reception.newPatients), to: "/patients" },
        ]} />
      )}

      {data?.clinical && (
        <Section title={t("dash.clinical")} testId="dash-clinical" tiles={[
          { label: t("dash.myInCare"), value: count(data.clinical.myInCare), to: "/visits" },
          { label: t("dash.waitingDoctor"), value: count(data.clinical.waitingDoctor), to: "/visits" },
          { label: t("dash.myUnsignedNotes"), value: count(data.clinical.myUnsignedNotes), to: "/visits",
            alert: data.clinical.myUnsignedNotes > 0 },
          { label: t("dash.myLabOpen"), value: count(data.clinical.myLabOpen), to: "/visits" },
          { label: t("dash.myLabReady"), value: count(data.clinical.myLabReady), to: "/visits" },
        ]} />
      )}

      {data?.lab && (
        <Section title={t("dash.lab")} testId="dash-lab" tiles={[
          { label: t("dash.waitingSample"), value: count(data.lab.waitingSample), to: "/lab" },
          { label: t("dash.waitingResult"), value: count(data.lab.waitingResult), to: "/lab" },
          { label: t("dash.waitingValidation"), value: count(data.lab.waitingValidation), to: "/lab" },
          { label: t("dash.urgentOpen"), value: count(data.lab.urgentOpen), to: "/lab", alert: data.lab.urgentOpen > 0 },
          { label: t("dash.validatedToday"), value: count(data.lab.validatedToday), to: "/lab" },
          { label: t("dash.turnaround"), value: data.lab.turnaroundMinutes === null ? "—"
            : t("dash.minutes", { n: data.lab.turnaroundMinutes }), to: "/lab" },
        ]} />
      )}

      {data?.management && (
        <Section title={t("dash.management")} testId="dash-management" tiles={[
          { label: t("dash.visitsToday"), value: count(data.management.visitsToday), to: "/visits" },
          { label: t("dash.visitsMonth"), value: count(data.management.visitsMonth), to: "/visits" },
          { label: t("dash.patientsToday"), value: count(data.management.patientsToday), to: "/patients" },
          { label: t("dash.patientsMonth"), value: count(data.management.patientsMonth), to: "/patients" },
          { label: t("dash.labTestsToday"), value: count(data.management.labTestsToday), to: labCounts },
          { label: t("dash.labTestsMonth"), value: count(data.management.labTestsMonth), to: labCounts },
          { label: t("dash.appointmentsMonth"), value: count(data.management.appointmentsMonth), to: "/appointments" },
          { label: t("dash.noShowsMonth"), value: count(data.management.noShowsMonth), to: "/appointments" },
          ...(data.management.stock ? [
            { label: t("dash.lowStock"), value: count(data.management.stock.low), to: "/stock/alerts", alert: data.management.stock.low > 0 },
            { label: t("dash.expiring"), value: count(data.management.stock.expiring), to: "/stock/alerts",
              alert: data.management.stock.expiring > 0 },
          ] : []),
        ]} />
      )}

      {canFinance && finance && (
        <Section title={t("dash.finance")} testId="dash-finance" tiles={[
          { label: t("dash.receivedToday"), value: money(finance.today.receivedMinor, finance.today.currency), to: "/finance/reports" },
          { label: t("dash.netToday"), value: money(finance.today.netRevenueMinor, finance.today.currency), to: "/finance/reports" },
          { label: t("dash.receivedMonth"), value: money(finance.month.receivedMinor, finance.month.currency), to: "/finance/reports" },
          { label: t("dash.refundedMonth"), value: money(finance.month.refundedMinor, finance.month.currency), to: "/finance/reports" },
          { label: t("dash.netMonth"), value: money(finance.month.netRevenueMinor, finance.month.currency), to: "/finance/reports" },
          { label: t("dash.expensesMonth"), value: money(finance.month.expensesMinor, finance.month.currency), to: "/finance/reports" },
          { label: t("dash.owedToUs", { n: finance.receivables.count }),
            value: money(finance.receivables.totalMinor, finance.receivables.currency), to: "/finance/reports" },
          { label: t("dash.weOwe", { n: finance.payables.count }),
            value: money(finance.payables.totalMinor, finance.payables.currency), to: "/finance/reports" },
        ]} />
      )}
    </div>
  );
}

function Section({ title, tiles, testId }: { title: string; tiles: Tile[]; testId: string }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h2 className="text-lg font-bold">{title}</h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid={testId}>
        {tiles.map((tile) => (
          <li key={tile.label}>
            <Link to={tile.to} className="flex h-full flex-col rounded-card border-2 border-ink bg-surface p-4 hover:border-brand">
              <span className="text-sm text-muted">{tile.label}</span>
              <span className={`mt-auto pt-1 text-xl font-semibold ${tile.alert ? "text-danger" : ""}`}>{tile.value}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
