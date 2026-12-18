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
const FinishDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.FinishDialog })));
export const PaymentDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.PaymentDialog })));
export const VitalsDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.VitalsDialog })));
const SendAnywayDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.SendAnywayDialog })));

/**
 * Reception queue (docs/feature-specs/reception-queue.md): the main button every board card and every Today row share
 * ("Send to doctor", "Finish visit": queue-board-buttons.md) and the payment tag. Payment never holds the doctor (queue-arrival-controls.md): an unpaid
 * patient is seen with a red "Unpaid" tag.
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

/**
 * The main button: "Send to doctor" or "Finish visit". Hidden from a person who may not take it. Without vital signs,
 * "Send to doctor" asks "Send anyway?" first (never a block).
 */
export function NextButton({ entry, organizationId, siteId, timeZone, has, onChanged, size = "sm" }: FlowProps & { size?: Size }) {
  const { t } = useI18n();
  const action = primaryAction(entry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [dialog, setDialog] = useState<null | "finish" | "ask" | "vitals">(null);
  if (!action || !mayTake(action, entry, has)) return null;

  function press() {
    setError(null);
    if (action === "endVisit") return setDialog("finish");
    if (!entry.hasVitals) return setDialog("ask");
    void send();
  }
  async function send() {
    setDialog(null);
    setBusy(true);
    try {
      await startVisit(organizationId, entry, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (isConflict(code)) onChanged(true);
      else setError(code);
    }
    setBusy(false);
  }

  const done = (conflict: boolean) => { setDialog(null); onChanged(conflict); };
  return (
    <>
      <Button size={size} disabled={busy} onClick={press} data-testid="flow-next"
        aria-label={`${t(ACTION_LABEL[action])} · ${entry.patientName}`}>
        {t(ACTION_LABEL[action])}
      </Button>
      {error && <span role="alert" className="basis-full text-[13px] text-danger">{t(error)}</span>}
      <Suspense fallback={null}>
        {dialog === "ask" && (
          <SendAnywayDialog entry={entry} canDoVitals={has("triage.record")} onSend={() => void send()}
            onVitals={() => setDialog("vitals")} onClose={() => setDialog(null)} />
        )}
        {dialog === "vitals" && (
          <VitalsDialog entry={entry} organizationId={organizationId} onClose={() => setDialog(null)} onChanged={() => done(false)} />
        )}
        {dialog === "finish" && (
          <FinishDialog entry={entry} organizationId={organizationId} siteId={siteId} timeZone={timeZone} onClose={() => setDialog(null)}
            onChanged={done} />
        )}
      </Suspense>
    </>
  );
}
