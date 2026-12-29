import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { buttonClass } from "@/components/ui/styles";
import { siteDate, siteToday } from "@/features/appointments/api";
import { listLabWorklist, type WorklistOrder } from "@/features/lab/orders-api";
import { titleCaseName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { dayText, FIRST_ROWS, groupRows, isOlderUnpaid, LAB_BACKLOG_GROUPS, labBacklogGroup } from "./calm-list";
import { AlertText, CalmRow, RowGroup } from "./CalmList";
import { urgentFirst } from "./stages";

/**
 * Laboratory → Backlog: requests of earlier days still to pay. Read from the same list as the board and split by the same rule
 * (`isOlderUnpaid`), so that a request is always on exactly one of the two. "Open" leads to its page, where it is paid.
 */
export function LabBacklog({ organizationId, siteId, timeZone }: { organizationId: string; siteId: string; timeZone: string }) {
  const { t, locale } = useI18n();
  const [orders, setOrders] = useState<WorklistOrder[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const latest = useRef(0);
  const read = useCallback(async () => {
    const request = ++latest.current;
    try {
      const w = await listLabWorklist(organizationId, siteId);
      if (request === latest.current) { setOrders(w.orders); setError(null); }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
  useEffect(() => { void read(); }, [read]);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!orders) return <p className="text-muted">{t("common.loading")}</p>;
  const today = siteToday(timeZone);
  const dayOf = (o: WorklistOrder) => siteDate(o.createdAt, timeZone);
  const older = urgentFirst(orders.filter((o) => isOlderUnpaid(o.boardStage, dayOf(o), today)), (o) => o.urgent, (o) => o.createdAt);
  const groups = groupRows(older, LAB_BACKLOG_GROUPS, (o) => labBacklogGroup(dayOf(o), today));

  return (
    <section className="flex flex-col gap-4" data-testid="backlog-lab" aria-labelledby="backlog-lab-title">
      <h2 id="backlog-lab-title" className="-mb-2 text-lg font-bold">{t("backlog.title.lab")}</h2>
      <p className="text-sm text-muted">{t("backlog.help.lab")}</p>
      {older.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t("backlog.empty")}</p>}
      {older.length > 0 && (
        <div className="border-t border-line">
          {groups.map(({ group, rows }) => {
            const urgent = rows.filter((o) => o.urgent).length;
            return (
              // Every urgent request is shown at once; the closed group says how many it has.
              <RowGroup key={group} testId={`backlog-group-${group}`} title={t(`backlog.lab.${group}`)} rows={rows}
                open={group === "over_week" || groups.length === 1} first={Math.max(FIRST_ROWS, urgent)}
                note={urgent > 0 && <AlertText testId="group-urgent">{t("backlog.urgentCount", { n: urgent })}</AlertText>}
                row={(o) => {
                  const name = titleCaseName(o);
                  return (
                    <CalmRow key={o.id} testId="backlog-item" code={o.serviceLabel ?? o.orderNumber} name={<span title={name}>{name}</span>}
                      alert={o.urgent && <AlertText testId="badge-urgent">{t("labOrder.urgent")}</AlertText>}
                      detail={o.items.filter((i) => i.status !== "cancelled").map((i) => i.testName).join(", ")}
                      when={dayText(dayOf(o), today, locale)}
                      action={<Link to={`/lab/orders/${o.id}`} data-testid="backlog-open" aria-label={`${t("backlog.open")} · ${name}`}
                        className={buttonClass("soft", "sm")}>{t("backlog.open")}</Link>} />
                  );
                }} />
            );
          })}
        </div>
      )}
    </section>
  );
}
