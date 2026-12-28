import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { patientName } from "@/features/patients/format";
import { FlagBadge } from "@/features/lab/FlagBadge";
import { needsDoctor } from "@/features/lab/lab-helpers";
import { listLabWorklist, type Worklist, type WorklistOrder } from "@/features/lab/orders-api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { useRefresh } from "@/lib/use-refresh";
import { sendLabToPayment, stepBack } from "./api";
import { StageBoard, TicketCard } from "./Board";
import { BADGE_TONE, gateBadge, LAB_STAGES, labMainAction, labStageOf, labStepsBack, oneOf, GATE_OUTCOMES, urgentFirst,
  type LabMain, type LabStage } from "./stages";

const GateDialog = lazy(() => import("./GateDialog").then((m) => ({ default: m.GateDialog })));
const ReasonDialog = lazy(() => import("./ReasonDialog").then((m) => ({ default: m.ReasonDialog })));

const REFRESH_MS = 5_000;
const MAIN_LABEL: Record<LabMain, TranslationKey> = {
  send: "lab.board.send", payment: "stage.paymentAction", sample: "lab.board.sample", result: "lab.board.result",
  check: "lab.board.check", give: "lab.board.give",
};

/**
 * The Laboratory board (03.08d), on /lab and on the Queue page's Laboratory tab: Requested → Payment → Take sample →
 * Enter result → Check result → Give result → Done, one main button per card and no drag. Taking the sample, entering,
 * checking and giving results happen on the request's page as before (doctor confirmation of abnormal results,
 * critical alerts, result versions, sample labels and reagents are unchanged). Urgent requests come first.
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
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId) return;
    const request = ++latest.current;
    try {
      const w = await listLabWorklist(organizationId, siteId);
      if (request === latest.current) { setList(w); setError(null); }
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
  const by = (s: LabStage) => urgentFirst(list.orders.filter((o) => labStageOf(o.boardStage) === s), (o) => o.urgent, (o) => o.createdAt);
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
              <LabCard key={o.id} order={o} stage={null} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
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
            <LabCard key={o.id} order={o} stage={s} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
              currency={currency} has={has} onChanged={changed} />
          )),
          footer: s === "done"
            ? <Link to="/lab/history" className="text-sm font-semibold text-brand hover:underline" data-testid="lab-done-history">
                {t("lab.board.history")}</Link> : undefined,
        };
      })} />
    </div>
  );
}

function LabCard({ order, stage, organizationId, siteId, timeZone, currency, has, onChanged }: {
  order: WorklistOrder; stage: LabStage | null; organizationId: string; siteId: string; timeZone: string; currency: string;
  has: (p: string) => boolean; onChanged: (text?: string, warn?: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<"gate" | "back" | null>(null);
  const [busy, setBusy] = useState(false);
  const name = patientName(order);
  const live = order.items.filter((i) => i.status !== "cancelled");
  const worst = live.some((i) => i.resultFlag === "critical") ? "critical" : live.some((i) => i.resultFlag === "abnormal") ? "abnormal" : null;
  const forDoctor = live.some((i) => i.status === "resulted" && needsDoctor(i.resultFlag));
  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone })
    .format(new Date(order.createdAt));
  const badge = gateBadge(oneOf(GATE_OUTCOMES, order.gateOutcome), order.waiver);
  const main = stage && labMainAction(stage, order.waiver, has);
  const open = () => { void navigate(`/lab/orders/${order.id}`); };

  async function send() {
    setBusy(true);
    try {
      await sendLabToPayment(organizationId, order, newIdempotencyKey());
      onChanged(t("lab.board.sentToPayment", { name }));
    } catch (caught) {
      onChanged(t(errorMessageKey(caught)), true);
    }
    setBusy(false);
  }
  const onMain = () => {
    if (main === "send") void send();
    else if (main === "payment") setDialog("gate");
    else open();
  };
  const menu = [
    { key: "open", label: t("lab.board.open"), onClick: open },
    ...(stage && labStepsBack(stage) && (has("lab.specimen.manage") || has("lab.result.enter") || has("visit.checkin") || has("payment.record"))
      ? [{ key: "back", label: t("stage.back"), onClick: () => setDialog("back") }] : []),
  ];

  return (
    <>
      <TicketCard testId="lab-order" code={order.serviceLabel ?? order.orderNumber} name={name}
        nameTo={has("patient.read") ? `/patients/${order.patientId}` : null} urgent={order.urgent} done={stage === "done"} busy={busy}
        lines={[[order.orderNumber, when].join(" · "), live.map((i) => i.testName).join(", ")]}
        badges={<>
          {order.urgent && <Badge tone="danger" data-testid="badge-urgent">{t("labOrder.urgent")}</Badge>}
          {worst && <FlagBadge flag={worst} />}
          {forDoctor && <Badge tone="warning">{t("labx.waitingDoctor")}</Badge>}
          {badge && <Badge tone={BADGE_TONE[badge]} data-testid="gate-badge">{t(`gate.badge.${badge}`)}</Badge>}
        </>}
        menu={<MoreMenu label={t("queue.more", { name })} title={t("queue.moreShort")} items={menu} />}
        action={!stage ? (
          <Button size="sm" className="w-full" variant="secondary" onClick={open} data-testid="card-open">{t("lab.board.open")}</Button>
        ) : main && (
          <Button size="sm" className="w-full" disabled={busy} onClick={onMain} data-testid="card-main"
            aria-label={`${t(MAIN_LABEL[main])} · ${name}`}>{t(MAIN_LABEL[main])}</Button>
        )} />
      <Suspense fallback={null}>
        {dialog === "gate" && (
          <GateDialog name={name} target={{ visitId: order.visitId, labOrderId: order.id }} organizationId={organizationId} siteId={siteId}
            timeZone={timeZone} dueMinor={order.dueMinor} currency={order.bill?.currency ?? currency} has={has}
            onClose={() => setDialog(null)}
            onDecided={(r) => { setDialog(null); onChanged(r.requested ? t("gate.freeAsked", { name }) : t("gate.decided", { name })); }} />
        )}
        {dialog === "back" && (
          <ReasonDialog title={t("stage.backTitle", { name })} help={t("stage.backHelp")} confirm={t("stage.back")}
            onClose={() => setDialog(null)}
            onSubmit={async (reason) => {
              await stepBack(organizationId, { labOrderId: order.id, rowVersion: order.rowVersion }, reason, newIdempotencyKey());
              setDialog(null);
              onChanged(t("stage.wentBack", { name }));
            }} />
        )}
      </Suspense>
    </>
  );
}
