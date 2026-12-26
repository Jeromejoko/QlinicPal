import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canOverseeCash, listCashSessions, type CashSession } from "./cash-api";
import { FinanceTabs } from "./FinanceTabs";
import { usePeriod } from "./helpers";
import { PeriodForm } from "./Period";
import { STATUS_TONE, useWhen } from "./helpers";
import { DifferenceBadge } from "./SessionFigures";

/** 07.07: every register of a period, to check them one by one. */
export function CashSessionsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canOverseeCash(clinic?.permissions);
  const period = usePeriod(allowed ? organizationId : undefined);
  const [sessions, setSessions] = useState<CashSession[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(event?: FormEvent) {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setSessions(await listCashSessions(organizationId, period.siteId || null, period.from, period.to));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!organizationId || !allowed) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first list loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later lists load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <p className="text-muted">{t("cash.sessionsIntro")}</p>
      <PeriodForm period={period} busy={busy} onSubmit={(e) => void load(e)} />
      {error && <Alert>{t(error)}</Alert>}
      {sessions && sessions.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("cash.noSessions")}</p>}
      {sessions && sessions.length > 0 && <SessionTable sessions={sessions} />}
    </div>
  );
}

export function SessionTable({ sessions }: { sessions: CashSession[] }) {
  const { t } = useI18n();
  const money = useMoney();
  const when = useWhen();
  return (
    <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
      <table className="w-full text-left text-[15px]" data-testid="cash-sessions">
        <thead>
          <tr className="border-b border-line text-sm text-muted">
            <th className="px-4 py-2 font-semibold">{t("cash.cashier")}</th>
            <th className="px-4 py-2 font-semibold">{t("cash.opened")}</th>
            <th className="px-4 py-2 font-semibold">{t("cash.status")}</th>
            <th className="px-4 py-2 text-right font-semibold">{t("cash.expected")}</th>
            <th className="px-4 py-2 text-right font-semibold">{t("cash.counted")}</th>
            <th className="px-4 py-2 font-semibold">{t("cash.difference")}</th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id} className="border-b border-line-soft">
              <th scope="row" className="px-4 py-2 font-semibold">
                <Link to={`/finance/sessions/${s.id}`} className="text-brand-hover underline">{s.cashierName}</Link>
                <span className="block text-sm font-normal text-muted">{s.siteName}</span>
              </th>
              <td className="px-4 py-2">{when(s.openedAt, s.timezone)}</td>
              <td className="px-4 py-2"><Badge tone={STATUS_TONE[s.status]}>{t(`cash.status.${s.status}`)}</Badge></td>
              <td className="px-4 py-2 text-right tabular-nums">{s.expectedMinor === null ? "—" : money(s.expectedMinor, s.currency)}</td>
              <td className="px-4 py-2 text-right tabular-nums">{s.countedMinor === null ? "—" : money(s.countedMinor, s.currency)}</td>
              <td className="px-4 py-2"><DifferenceBadge session={s} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
