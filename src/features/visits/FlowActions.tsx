import { lazy, Suspense, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { Size } from "@/components/ui/styles";
import { useMoney } from "@/features/billing/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { startVisit } from "./board";
import { mayTake, primaryAction, type FlowEntry, type PrimaryAction } from "./flow";
import type { PayTag } from "./journey";

// The popups are downloaded the first time one opens.
const GateDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.GateDialog })));
const FinishDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.FinishDialog })));
export const PaymentDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.PaymentDialog })));
export const VitalsDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.VitalsDialog })));

/**
 * Reception queue (docs/feature-specs/reception-queue.md): the main button every board card and every Today row share
 * ("Start", "End visit"), the payment tag, and the payment check before the doctor with its quick fixes.
 */

const ACTION_LABEL: Record<PrimaryAction, TranslationKey> = { start: "flow.start", endVisit: "flow.endVisit" };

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

/** The main button: "Start" (the payment is checked first) or "End visit". Hidden from a person who may not take it. */
export function NextButton({ entry, organizationId, siteId, timeZone, has, onChanged, size = "sm" }: FlowProps & { size?: Size }) {
  const { t } = useI18n();
  const action = primaryAction(entry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [dialog, setDialog] = useState<null | "gate" | "finish">(null);
  if (!action || !mayTake(action, entry, has)) return null;

  async function go() {
    setError(null);
    if (action === "endVisit") return setDialog("finish");
    if (entry.paymentRequired) return setDialog("gate");
    setBusy(true);
    try {
      await startVisit(organizationId, entry, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.PAYMENT_REQUIRED") setDialog("gate");
      else if (isConflict(code)) onChanged(true);
      else setError(code);
    }
    setBusy(false);
  }

  const done = (conflict: boolean) => { setDialog(null); onChanged(conflict); };
  return (
    <>
      <Button size={size} disabled={busy} onClick={() => void go()} data-testid="flow-next"
        aria-label={`${t(ACTION_LABEL[action])} · ${entry.patientName}`}>
        {t(ACTION_LABEL[action])}
      </Button>
      {error && <span role="alert" className="basis-full text-[13px] text-danger">{t(error)}</span>}
      <Suspense fallback={null}>
        {dialog === "gate" && (
          <GateDialog entry={entry} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
            onClose={() => setDialog(null)} onChanged={done} />
        )}
        {dialog === "finish" && (
          <FinishDialog entry={entry} organizationId={organizationId} timeZone={timeZone} onClose={() => setDialog(null)} onChanged={done} />
        )}
      </Suspense>
    </>
  );
}
