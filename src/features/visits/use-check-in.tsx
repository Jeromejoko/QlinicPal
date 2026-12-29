import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { CheckInSheetSlot } from "@/features/board/CheckInSheetSlot";
import type { UnpaidReason } from "@/features/board/stages";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { checkInVisit, owedOf, type ArrivalChoice, type ArrivalTarget, type Arrived } from "./check-in";

const NoPriceDialog = lazy(() => import("./CheckInDialogs").then((m) => ({ default: m.NoPriceDialog })));
const GateDialog = lazy(() => import("@/features/board/GateDialog").then((m) => ({ default: m.GateDialog })));

/** Who is checked in, and what the sheet says about them. */
export interface Arriving {
  target: ArrivalTarget; name: string; visitType: string; urgent?: boolean;
  /** The reason selected first when it is not paid; Urgent for an urgent patient. */
  reason?: UnpaidReason | null;
}

/**
 * The one check-in of Today (ADR 0019), from a ticket, the Check in window and the patient's own page. Paid or nothing to pay: done
 * in one tap. Money owed: "Payment not received" (take payment, continue unpaid with a reason, or cancel). No price: what to do.
 * `dialogs` is to be rendered by the caller. `onArrived` hears every check-in; `onClosed`, that the person gave up.
 */
export function useCheckIn({ organizationId, siteId, timeZone, has, onArrived, onFailed, onClosed }: {
  organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  onArrived: (r: Arrived, a: Arriving, paid: boolean) => void | Promise<void>;
  onFailed: (caught: unknown, a: Arriving) => void; onClosed?: () => void;
}): { checkIn: (a: Arriving) => void;
  /** Free, or billed to invoice: chosen, then checked in. */
  settle: (a: Arriving, dueMinor: number, currency: string) => void;
  busy: boolean; dialogs: ReactNode } {
  const { t } = useI18n();
  const [asked, setAsked] = useState<{ how: "sheet" | "settle"; a: Arriving; dueMinor: number; currency: string } | { how: "no-price"; a: Arriving } | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at once, unlike state: a second tap does nothing while the first is on its way.
  const running = useRef(false);
  // The same tap has the same key until it is answered: sent again after a lost answer, the server does it once.
  const keys = useRef(new Map<string, string>());

  const send = async (a: Arriving, c: ArrivalChoice, key: string) => {
    const r = await checkInVisit(organizationId, siteId, a.target, !!a.urgent, c, t("stage.urgent"), key);
    setAsked(null);
    await onArrived(r, a, !!c.payment);
    return r;
  };
  const checkIn = (a: Arriving) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setAsked(null);
    const tap = JSON.stringify([siteId, a.target, !!a.urgent]);
    const key = keys.current.get(tap) ?? newIdempotencyKey();
    keys.current.set(tap, key);
    void send(a, {}, key).then(() => keys.current.delete(tap), (caught: unknown) => {
      const owed = owedOf(caught);
      const code: TranslationKey = errorMessageKey(caught);
      if (owed) setAsked({ how: "sheet", a, ...owed });
      else if (code === "error.NO_SERVICE_PRICE") setAsked({ how: "no-price", a });
      else onFailed(caught, a);
    }).finally(() => {
      running.current = false;
      setBusy(false);
    });
  };
  const close = () => { setAsked(null); onClosed?.(); };

  const dialogs = !asked ? null : asked.how === "no-price" ? (
    <Suspense fallback={null}>
      <NoPriceDialog name={asked.a.name} visitType={asked.a.visitType} has={has} busy={busy} onClose={close}
        onEmergency={() => checkIn({ ...asked.a, urgent: true })} />
    </Suspense>
  ) : asked.how === "settle" ? (
    <Suspense fallback={null}>
      <GateDialog name={asked.a.name} target={null} only={["free", "invoiced"]} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
        dueMinor={asked.dueMinor} currency={asked.currency} has={has} onClose={close} onDecided={() => undefined}
        decide={async (c, key) => {
          const r = await send(asked.a, c.outcome === "free" ? { free: { note: c.reason ?? "", approverId: c.approverId ?? null } }
            : { invoiced: { payerKind: c.payerKind ?? null, payerName: c.payerName ?? null, dueOn: c.dueOn ?? null } }, key);
          return { outcome: null, requested: r.freeAsked ? "free" : null, stage: r.stage, receiptIds: r.receiptIds };
        }} />
    </Suspense>
  ) : (
    <CheckInSheetSlot name={asked.a.name} what={{ label: t("checkin.type"), text: t(`visitType.${asked.a.visitType}` as TranslationKey) }}
      dueMinor={asked.dueMinor} currency={asked.currency} organizationId={organizationId} siteId={siteId} mayPay={has("payment.record")}
      freeAsked={false} reason={asked.a.urgent ? "urgent" : asked.a.reason ?? null} onClose={close}
      submit={async (c, key) => { await send(asked.a, c, key); }} />
  );
  return { checkIn, settle: (a, dueMinor, currency) => setAsked({ how: "settle", a, dueMinor, currency }), busy, dialogs };
}
