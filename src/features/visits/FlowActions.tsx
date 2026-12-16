import { lazy, Suspense, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { Size } from "@/components/ui/styles";
import { useMoney } from "@/features/billing/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  advanceVisit, canStepBack, gateClear, gateMissing, mayTake, primaryAction, runsGate, stepBackVisit, type FlowEntry, type GateMissing,
  type PrimaryAction,
} from "./flow";
import type { PayTag } from "./journey";

// The popups are downloaded the first time one opens.
const GateDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.GateDialog })));
const CloseUnpaidDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.CloseUnpaidDialog })));
const FinishDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.FinishDialog })));
export const PaymentDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.PaymentDialog })));
export const VitalsDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.VitalsDialog })));

/**
 * Queue flow (docs/feature-specs/queue-flow.md): the buttons every queue card and every Today row share, the payment
 * tag, and the "before the doctor" check with its quick fixes (take payment, bill to invoice, record vital signs).
 */

const ACTION_LABEL: Record<PrimaryAction, TranslationKey> = {
  toDoctor: "flow.toDoctor", callIn: "flow.callIn", finish: "flow.finish", closeVisit: "flow.closeVisit",
};

/** The one payment tag: "To pay · 5 000 FCFA", "Paid" or "Invoiced". Nothing while the clinic does not bill here. */
export function PayTagBadge({ tag, dueMinor, currency }: { tag: PayTag | null; dueMinor: number; currency: string }) {
  const { t } = useI18n();
  const money = useMoney();
  if (!tag) return null;
  const tone = tag === "paid" ? "success" : tag === "invoiced" ? "brand" : "danger";
  return (
    <Badge tone={tone} data-testid="pay-tag">
      {tag === "to_pay" ? t("payTag.to_pay", { amount: money(dueMinor, currency as CurrencyCode) }) : t(`payTag.${tag}`)}
    </Badge>
  );
}

interface FlowProps {
  entry: FlowEntry; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  /** After any change; `conflict` when a colleague changed the patient first (the list is read again). */
  onChanged: (conflict: boolean) => void;
}

const isConflict = (code: TranslationKey) => code === "error.CONFLICT" || code === "error.INVALID_TRANSITION";

/** The main button: "Next: Doctor", "Call in", "Finish" or "Close visit", with the check before the doctor. */
export function NextButton({ entry, organizationId, siteId, timeZone, has, onChanged, size = "sm" }: FlowProps & { size?: Size }) {
  const { t } = useI18n();
  const action = primaryAction(entry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [dialog, setDialog] = useState<null | { kind: "gate"; missing: GateMissing } | { kind: "finish" } | { kind: "close" }>(null);
  if (!action) return null;
  const allowed = mayTake(action, entry, has);

  async function go() {
    if (!action) return;
    setError(null);
    if (action === "finish") return setDialog({ kind: "finish" });
    if (action === "closeVisit" && entry.payTag === "to_pay") return setDialog({ kind: "close" });
    if (runsGate(action)) {
      const missing = gateMissing(entry);
      if (!gateClear(missing)) return setDialog({ kind: "gate", missing });
    }
    setBusy(true);
    try {
      await advanceVisit(organizationId, entry, false, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.PAYMENT_REQUIRED" || code === "error.VITALS_MISSING") {
        setDialog({ kind: "gate", missing: { payment: code === "error.PAYMENT_REQUIRED", vitals: code === "error.VITALS_MISSING" || !entry.hasVitals } });
      } else if (isConflict(code)) onChanged(true);
      else setError(code);
    }
    setBusy(false);
  }

  const done = (conflict: boolean) => { setDialog(null); onChanged(conflict); };
  return (
    <>
      <Button size={size} disabled={busy || !allowed} title={allowed ? undefined : t("flow.notAllowed")} onClick={() => void go()}
        data-testid="flow-next" aria-label={`${t(ACTION_LABEL[action])} · ${entry.patientName}`}>
        {t(ACTION_LABEL[action])}
      </Button>
      {error && <span role="alert" className="basis-full text-[13px] text-danger">{t(error)}</span>}
      <Suspense fallback={null}>
        {dialog?.kind === "gate" && (
          <GateDialog entry={entry} initial={dialog.missing} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            has={has} onClose={() => setDialog(null)} onChanged={done} />
        )}
        {dialog?.kind === "finish" && (
          <FinishDialog entry={entry} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            onClose={() => setDialog(null)} onChanged={done} />
        )}
        {dialog?.kind === "close" && (
          <CloseUnpaidDialog entry={entry} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
            onClose={() => setDialog(null)} onChanged={done} />
        )}
      </Suspense>
    </>
  );
}

/** "←": back one column. Hidden in the first column. */
export function BackButton({ entry, organizationId, has, onChanged }: Omit<FlowProps, "siteId" | "timeZone">) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  if (!canStepBack(entry)) return null;
  const allowed = entry.journey === "after_doctor" ? has("visit.close_clinical") || has("triage.record") : has("queue.manage");
  async function back() {
    setBusy(true);
    setError(null);
    try {
      await stepBackVisit(organizationId, entry, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") onChanged(true);
      else setError(code);
    }
    setBusy(false);
  }
  return (
    <>
      <button type="button" disabled={busy || !allowed} onClick={() => void back()} data-testid="flow-back"
        aria-label={t("flow.backFor", { name: entry.patientName })} title={allowed ? t("flow.back") : t("flow.notAllowed")}
        className="flex size-11 shrink-0 items-center justify-center rounded-[10px] border-2 border-line text-ink hover:border-ink disabled:cursor-not-allowed disabled:opacity-50">
        <ArrowLeft aria-hidden className="size-5" />
      </button>
      {error && <span role="alert" className="basis-full text-[13px] text-danger">{t(error)}</span>}
    </>
  );
}

