import { useCallback, useState } from "react";
import { Link } from "react-router";
import { loadDashboard, loadTodayCounts, type DashboardSummary, type TodayCounts } from "@/features/dashboard/api";
import { listLabToConfirm } from "@/features/lab/orders-api";
import { useI18n } from "@/lib/i18n/context";
import { useRefresh } from "@/lib/use-refresh";
import { needsAction } from "./needs";

const REFRESH_MS = 30_000;

/** "Needs action": one small line of links with counts; nothing when nothing waits. */
export function NeedsLine({ organizationId, siteId, confirmsLab }: { organizationId: string; siteId: string; confirmsLab: boolean }) {
  const { t } = useI18n();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [counts, setCounts] = useState<TodayCounts | null>(null);
  const [labToConfirm, setLabToConfirm] = useState(0);
  const read = useCallback(() => {
    loadDashboard(organizationId, siteId).then(setSummary, () => undefined);
    loadTodayCounts(organizationId, siteId).then(setCounts, () => undefined);
    // UAT-46: lab results that wait for a doctor.
    if (confirmsLab) listLabToConfirm(organizationId, siteId).then((o) => setLabToConfirm(o.length), () => undefined);
  }, [organizationId, siteId, confirmsLab]);
  useRefresh(read, REFRESH_MS);
  const needs = needsAction(counts, summary, labToConfirm);
  if (needs.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-4 text-sm text-muted" data-testid="today-needs">
      <span className="font-semibold">{t("today.needs")}</span>
      {needs.map((n) => {
        const text = <>{t(n.label)} <span className="font-semibold text-danger">{n.count}</span></>;
        const look = "inline-flex min-h-11 items-center gap-1.5 text-ink";
        return n.to
          ? <Link key={n.key} to={n.to} data-testid={`need-${n.key}`} className={`${look} underline-offset-2 hover:underline`}>{text}</Link>
          : <span key={n.key} data-testid={`need-${n.key}`} className={look}>{text}</span>;
      })}
    </p>
  );
}
