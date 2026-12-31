import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { siteDate, siteToday } from "@/features/appointments/api";
import { owedMinor } from "@/features/lab/check-in";
import { listLabWorklist, type Worklist, type WorklistOrder } from "@/features/lab/orders-api";
import { useLabSteps, type Say } from "@/features/lab/use-lab-steps";
import { titleCaseName } from "@/features/patients/format";
import { useWait } from "@/features/today/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { Filters, StageBoard, TicketCard, type TicketLabel, type TicketSignal } from "./Board";
import { isOlderRequest } from "./calm-list";
import { isCritical, LAB_LISTS, labFirst, labMainAction, labStageOf, waitingMinutes, type LabMain, type LabStage } from "./stages";

const REFRESH_MS = 5_000;
const MAIN_LABEL: Record<Exclude<LabMain, "check_in">, TranslationKey> = {
  sample: "lab.board.sample", result: "lab.board.result", check: "lab.board.check", open: "lab.board.open",
};

const IN_LAB = ["all", ...LAB_LISTS.in_lab] as const;

/**
 * The Laboratory (docs/feature-specs/06.05-lab-check-in.md, ADR 0018): Requested, In lab, Ready. One button per ticket: Check in,
 * Sample taken (both done here, with Undo), Enter result, Check result and Open (on the request's page). Payment is a word on the
 * ticket, checked once, at check-in. Critical results come first, then urgent requests (ADR 0017). A finished request is in
 * History; one of an earlier day not checked in is in Backlog only.
 */
export function LabBoard({ organizationId, siteId, timeZone, currency, has, say, waiting }: {
  organizationId: string; siteId: string; timeZone: string; currency: string; has: (p: string) => boolean; say: Say;
  /** Lab-only visits still waiting for a request (shown above the board). */
  waiting?: (list: Worklist, refresh: () => void) => ReactNode;
}) {
  const { t } = useI18n();
  const column = useSearchParams()[0].get("column");
  const [list, setList] = useState<Worklist | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId) return;
    const request = ++latest.current;
    try {
      const w = await listLabWorklist(organizationId, siteId);
      if (request === latest.current) { setList(w); setNow(Date.now()); setError(null); }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);
  const read = useCallback(() => void refresh(), [refresh]);
  useRefresh(read, REFRESH_MS, !!siteId);
  // A change made above the board (a request entered) reads the board again.
  const [asked, setAsked] = useState(0);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
  useEffect(() => { if (asked > 0) void refresh(); }, [asked, refresh]);
  const again = useCallback(() => setAsked((n) => n + 1), []);

  const [inLab, setInLab] = useState<(typeof IN_LAB)[number]>("all");
  const [requested, setRequested] = useState<"all" | "unpaid">("all");
  const steps = useLabSteps({ organizationId, siteId, currency, has, say, onChanged: read });

  if (error) return <Alert>{t(error)}</Alert>;
  if (!list) return <p className="text-muted">{t("common.loading")}</p>;
  const today = siteToday(timeZone);
  const onBoard = list.orders.filter((o) => !isOlderRequest(o.boardStage, siteDate(o.createdAt, timeZone), today));
  const by = (s: LabStage) => labFirst(onBoard.filter((o) => labStageOf(o.boardStage) === s));
  // No stage from the server (the app is newer than the database): listed apart, to open, never on a guessed stage.
  const unknown = list.orders.filter((o) => labStageOf(o.boardStage) === null);
  const ticket = (o: WorklistOrder) => <LabTicket key={o.id} order={o} now={now} timeZone={timeZone} has={has} steps={steps} />;
  const unpaid = by("requested").filter((o) => owedMinor(o) > 0);
  const work = labFirst(LAB_LISTS.in_lab.flatMap(by));
  const lists = {
    requested: { all: by("requested"), shown: requested === "unpaid" ? unpaid : by("requested"),
      empty: t(requested === "unpaid" ? "lab.listEmpty.unpaid" : "lab.listEmpty.requested") },
    in_lab: { all: work, shown: inLab === "all" ? work : by(inLab), empty: t(inLab === "all" ? "lab.listEmpty.in_lab" : `lab.stageEmpty.${inLab}`) },
    ready: { all: by("give_result"), shown: by("give_result"), empty: t("lab.stageEmpty.give_result") },
  };

  return (
    <div className="flex flex-col gap-5">
      {waiting?.(list, again)}
      {unknown.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="lab-updating">
          <Alert>{t("lab.board.updating")}</Alert>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{unknown.map(ticket)}</div>
        </section>
      )}
      <StageBoard label={t("lab.board.title")} testId="lab-board" initial={column} stages={(["requested", "in_lab", "ready"] as const).map((key) => ({
        key, title: t(`lab.list.${key}`), count: lists[key].all.length,
        tools: key === "requested" ? (
          <Filters testId="filter-requested" label={t("lab.filter.payment")} value={requested} onChange={setRequested}
            options={[{ key: "all", label: t("lab.filter.all"), count: lists.requested.all.length },
              { key: "unpaid", label: t("checkIn.unpaid"), count: unpaid.length }]} />
        ) : key === "in_lab" ? (
          <Filters testId="filter-in-lab" label={t("lab.filter.step")} value={inLab} onChange={setInLab}
            options={IN_LAB.map((k) => (k === "all" ? { key: k, label: t("lab.filter.all"), count: work.length }
              : { key: k, label: t(`lab.stage.${k}`), count: by(k).length }))} />
        ) : undefined,
        empty: lists[key].shown.length === 0 ? lists[key].empty : null, cards: lists[key].shown.map(ticket),
      }))} />
      {steps.sheet}
    </div>
  );
}

/** One request: its button, and everything else on its page (/lab/orders/<id>). Labels only when something needs attention. */
function LabTicket({ order, now, timeZone, has, steps }: {
  order: WorklistOrder; now: number; timeZone: string; has: (p: string) => boolean; steps: ReturnType<typeof useLabSteps>;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const wait = useWait();
  const stage = labStageOf(order.boardStage);
  const name = titleCaseName(order);
  const to = `/lab/orders/${order.id}`;
  const live = order.items.filter((i) => i.status !== "cancelled");
  const abnormal = live.filter((i) => i.resultFlag === "abnormal");
  const others = live.filter((i) => i.resultFlag !== "abnormal").map((i) => i.testName).join(", ");
  const waited = waitingMinutes(order.createdAt, now);
  // How long ago it was asked for; the day, once that is more than a day ago.
  const when = waited < 24 * 60 ? wait(waited)
    : new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { day: "numeric", month: "short", timeZone }).format(new Date(order.createdAt));
  const main = (stage && labMainAction(stage, has)) ?? "open";
  const label = main === "check_in" ? t(order.inClinic ? "checkIn.sendToSample" : "checkIn.action") : t(MAIN_LABEL[main]);
  const signals: TicketSignal[] = [
    ...(isCritical(order) ? [{ key: "critical", text: t("labResult.flag.critical"), testId: "lab-flag" } as const] : []),
    ...(order.urgent ? [{ key: "urgent", text: t("labOrder.urgent"), testId: "badge-urgent" } as const] : []),
  ];
  const labels: TicketLabel[] = owedMinor(order) > 0 ? [{ key: "unpaid", text: t("checkIn.unpaid"), tone: "due", testId: "badge-unpaid" }] : [];
  // An abnormal test is named with its word, on a line of its own that wraps: never cut off. The others share one line.
  const detail = abnormal.length === 0 ? others : (
    <>
      {abnormal.map((i) => (
        <span key={i.id} className="break-words">{i.testName}{" "}
          <strong className="font-bold text-ink" data-testid="lab-abnormal">{t("labResult.flag.abnormal")}</strong></span>
      ))}
      {others && <span className="truncate" title={others}>{others}</span>}
    </>
  );

  return (
    <TicketCard testId="lab-order" code={order.serviceLabel ?? order.orderNumber} side={when} name={name} to={to} busy={steps.busy === order.id}
      detail={detail} signals={signals} labels={labels}
      action={{ label, ariaLabel: `${label} · ${name}`, testId: stage ? "card-main" : "card-open",
        onClick: () => { if (main === "check_in") steps.checkIn(order); else if (main === "sample") steps.sampleTaken(order); else void navigate(to); } }} />
  );
}
