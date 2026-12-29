import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { titleCaseName } from "@/features/patients/format";
import { needsDoctor } from "@/features/lab/lab-helpers";
import { listLabWorklist, type Worklist, type WorklistOrder } from "@/features/lab/orders-api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { useRefresh } from "@/lib/use-refresh";
import { useWait } from "@/features/today/format";
import { siteDate, siteToday } from "@/features/appointments/api";
import { openLabGate } from "./api";
import { isOlderUnpaid } from "./calm-list";
import { StageBoard, TicketCard, type TicketLabel, type TicketSignal } from "./Board";
import { gateBadge, LAB_STAGES, labMainAction, labStageOf, oneOf, GATE_OUTCOMES, isCritical, labFirst,
  waitingMinutes, type LabMain, type LabStage } from "./stages";

const GateDialog = lazy(() => import("./GateDialog").then((m) => ({ default: m.GateDialog })));

const REFRESH_MS = 5_000;
const MAIN_LABEL: Record<LabMain, TranslationKey> = {
  payment: "stage.paymentAction", sample: "lab.board.sample", result: "lab.board.result",
  check: "lab.board.check", open: "lab.board.openResult", give: "lab.board.give",
};

/**
 * The Laboratory board (docs/feature-specs/screen-standard-phase-2.md, ADR 0012): To pay → Take sample → Enter result →
 * Check result → Ready, one button per ticket. Taking the sample, entering, checking and giving results happen on the
 * request's page as before (doctor confirmation of abnormal results, critical alerts, result versions, sample labels
 * and reagents are unchanged). A finished request is in History. Critical results come first, then urgent requests (ADR 0017).
 * A request of an earlier day still to pay is in Backlog only.
 */
export function LabBoard({ organizationId, siteId, timeZone, currency, has, say, waiting }: {
  organizationId: string; siteId: string; timeZone: string; currency: string; has: (p: string) => boolean;
  say: (text: string, tone?: "ok" | "warn") => void;
  /** Lab-only visits still waiting for a request (shown above the board). */
  waiting?: (list: Worklist, refresh: () => void) => ReactNode;
}) {
  const { t } = useI18n();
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

  if (error) return <Alert>{t(error)}</Alert>;
  if (!list) return <p className="text-muted">{t("common.loading")}</p>;
  const today = siteToday(timeZone);
  const onBoard = list.orders.filter((o) => !isOlderUnpaid(o.boardStage, siteDate(o.createdAt, timeZone), today));
  const by = (s: LabStage) => labFirst(onBoard.filter((o) => labStageOf(o.boardStage) === s));
  // No stage from the server (the app is newer than the database): listed apart, to open, never on a guessed stage.
  const unknown = list.orders.filter((o) => labStageOf(o.boardStage) === null);
  const changed = (text?: string, warn = false) => { if (text) say(text, warn ? "warn" : "ok"); void refresh(); };

  return (
    <div className="flex flex-col gap-5">
      {waiting?.(list, again)}
      {unknown.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="lab-updating">
          <Alert>{t("lab.board.updating")}</Alert>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {unknown.map((o) => (
              <LabTicket key={o.id} order={o} stage={null} now={now} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
                currency={currency} has={has} onChanged={changed} />
            ))}
          </div>
        </section>
      )}
      <StageBoard label={t("lab.board.title")} testId="lab-board" stages={LAB_STAGES.map((s) => {
        const cards = by(s);
        return {
          key: s, title: t(`lab.stage.${s}`), count: cards.length, empty: t(`lab.stageEmpty.${s}`),
          cards: cards.map((o) => (
            <LabTicket key={o.id} order={o} stage={s} now={now} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
              currency={currency} has={has} onChanged={changed} />
          )),
        };
      })} />
    </div>
  );
}

/** One request: its button, and everything else on its page (/lab/orders/<id>). */
function LabTicket({ order, stage, now, organizationId, siteId, timeZone, currency, has, onChanged }: {
  order: WorklistOrder; stage: LabStage | null; now: number; organizationId: string; siteId: string; timeZone: string; currency: string;
  has: (p: string) => boolean; onChanged: (text?: string, warn?: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const wait = useWait();
  const [gate, setGate] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = titleCaseName(order);
  const to = `/lab/orders/${order.id}`;
  const live = order.items.filter((i) => i.status !== "cancelled");
  const abnormal = live.filter((i) => i.resultFlag === "abnormal");
  const others = live.filter((i) => i.resultFlag !== "abnormal").map((i) => i.testName).join(", ");
  const forDoctor = live.some((i) => i.status === "resulted" && needsDoctor(i.resultFlag));
  const waited = waitingMinutes(order.createdAt, now);
  // How long ago it was asked for; the day, once that is more than a day ago.
  const when = waited < 24 * 60 ? wait(waited)
    : new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { day: "numeric", month: "short", timeZone }).format(new Date(order.createdAt));
  const badge = gateBadge(oneOf(GATE_OUTCOMES, order.gateOutcome), order.waiver);
  const main = stage && labMainAction(stage, order.waiver, has, order.forDoctor);
  const label = !stage ? t("lab.board.open") : main ? t(MAIN_LABEL[main]) : null;

  async function pay() {
    setBusy(true);
    try {
      if (await openLabGate(organizationId, order, newIdempotencyKey())) setGate(true);
      else onChanged();
    } catch (caught) {
      onChanged(t(errorMessageKey(caught)), true);
    }
    setBusy(false);
  }
  const signals: TicketSignal[] = [
    ...(isCritical(order) ? [{ key: "critical", text: t("labResult.flag.critical"), testId: "lab-flag" } as const] : []),
    ...(order.urgent ? [{ key: "urgent", text: t("labOrder.urgent"), testId: "badge-urgent" } as const] : []),
  ];
  const labels: TicketLabel[] = [
    ...(forDoctor ? [{ key: "doctor", text: t("lab.board.forDoctor"), tone: "plain", testId: "for-doctor" } as const] : []),
    ...(badge ? [{ key: "gate", text: t(`gate.badge.${badge}`), tone: "plain", testId: "gate-badge" } as const] : []),
  ];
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
    <>
      <TicketCard testId="lab-order" code={order.serviceLabel ?? order.orderNumber} side={when} name={name} to={to} busy={busy}
        detail={detail} signals={signals} labels={labels}
        waiting={stage === "payment" ? t("stage.waitingPayment") : null}
        action={label ? { label, ariaLabel: `${label} · ${name}`, testId: stage ? "card-main" : "card-open",
          onClick: () => { if (main === "payment") void pay(); else void navigate(to); } } : null} />
      <Suspense fallback={null}>
        {gate && (
          <GateDialog name={name} target={{ visitId: order.visitId, labOrderId: order.id }} organizationId={organizationId} siteId={siteId}
            timeZone={timeZone} dueMinor={order.dueMinor} currency={order.bill?.currency ?? currency} has={has}
            onClose={() => { setGate(false); onChanged(); }}
            onDecided={(r) => { setGate(false); onChanged(r.requested ? t("gate.freeAsked", { name }) : t("gate.decided", { name })); }} />
        )}
      </Suspense>
    </>
  );
}
