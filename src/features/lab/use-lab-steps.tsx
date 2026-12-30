import { useRef, useState, type ReactNode } from "react";
import type { CheckInChoice } from "@/features/board/check-in-choice";
import { CheckInSheetSlot } from "@/features/board/CheckInSheetSlot";
import { titleCaseName } from "@/features/patients/format";
import type { Toast } from "@/features/today/use-today";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import { newIdempotencyKey } from "@/lib/supabase";
import { checkInLabOrder, firstReason, mayTakeLabPayment, owedMinor, payLabOrder, undoLabStep } from "./check-in";
import { collectLabSamples, getLabOrder, type LabOrder, type LabPatient } from "./orders-api";

export type LabCard = LabOrder & LabPatient;
/** Says what happened, with Undo when it can be taken back. */
export type Say = (text: string, tone?: Toast["tone"], undo?: () => void) => void;

/**
 * The steps done in one tap from a card, a Backlog row or the request's page (ADR 0018): Check in, Sample taken, Take payment.
 * `sheet` is to be rendered by the caller; `onChanged` reads its list again; `onReceipts` gets the receipts of a payment.
 */
export function useLabSteps({ organizationId, siteId, currency, has, say, onChanged, onReceipts }: {
  organizationId: string; siteId: string; currency: string; has: (p: string) => boolean; say: Say; onChanged: () => void;
  onReceipts?: (ids: string[]) => void;
}): { checkIn: (o: LabCard) => void; pay: (o: LabCard) => void; sampleTaken: (o: LabCard) => void;
  /** Samples taken some other way (some of the tests, on the page): says so, with Undo. */
  sampled: (o: LabCard) => void; busy: string | null; sheet: ReactNode } {
  const { t } = useI18n();
  const [asked, setAsked] = useState<{ order: LabCard; onlyPay: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Set at once, unlike state: a second tap does nothing while the first is on its way.
  const running = useRef(false);
  // The same tap on the same version always has the same key: the server does it once, even after a lost answer.
  const keys = useRef(new Map<string, string>());
  const keyOf = (action: string, o: LabOrder) => {
    const k = `${action}:${o.id}:${o.rowVersion}`;
    if (!keys.current.has(k)) keys.current.set(k, newIdempotencyKey());
    return keys.current.get(k)!;
  };

  const run = async (id: string, task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(id);
    try {
      await task();
    } catch (caught) {
      say(t(errorMessageKey(caught)), "warn");
      onChanged();
    }
    running.current = false;
    setBusy(null);
  };
  const undo = (order: { id: string; rowVersion: number }, step: "check_in" | "sample", name: string) => () => void run(order.id, async () => {
    await undoLabStep(organizationId, order, step, newIdempotencyKey());
    say(t(step === "check_in" ? "checkIn.undone" : "checkIn.sampleUndone", { name }));
    onChanged();
  });

  /** From the sheet too: an error there stays in the sheet. */
  const send = async (order: LabCard, c: CheckInChoice, key: string) => {
    const name = titleCaseName(order);
    const r = await checkInLabOrder(organizationId, order, c, c.reason ? t(`checkIn.reason.${c.reason}`) : "", key);
    setAsked(null);
    if (r.receiptIds.length > 0) onReceipts?.(r.receiptIds);
    say(t(c.payment ? "checkIn.paidAndDone" : "checkIn.done", { name }), "ok", r.canUndo ? undo(r, "check_in", name) : undefined);
    onChanged();
  };

  const checkIn = (order: LabCard) => {
    if (running.current) return;
    if (owedMinor(order) > 0) return setAsked({ order, onlyPay: false });
    void run(order.id, async () => {
      try {
        await send(order, {}, keyOf("check_in", order));
      } catch (caught) {
        // The bill grew since the list was read: ask, with the amount of now.
        if (!String((caught as { message?: unknown } | null)?.message).includes("PAYMENT_NOT_RECEIVED")) throw caught;
        setAsked({ order: { ...order, ...await getLabOrder(organizationId, order.id) }, onlyPay: false });
      }
    });
  };
  const pay = (order: LabCard) => setAsked({ order, onlyPay: true });
  const sampled = (o: LabCard) => {
    const name = titleCaseName(o);
    // No undo on a database older than this app.
    say(t("checkIn.sampleTaken", { name }), "ok", o.unpaidMinor !== null ? undo(o, "sample", name) : undefined);
  };
  const sampleTaken = (order: LabCard) => void run(order.id, async () => {
    const waiting = order.items.filter((i) => i.status === "requested").map((i) => i.id);
    sampled(await collectLabSamples(organizationId, order.id, waiting, keyOf("sample", order)));
    onChanged();
  });

  const a = asked?.order;
  const sheet = a ? (
    <CheckInSheetSlot name={titleCaseName(a)} what={{ label: t("checkIn.test"), text: a.items.filter((i) => i.status !== "cancelled").map((i) => i.testName).join(", ") }}
      dueMinor={owedMinor(a)} currency={a.bill?.currency ?? currency} organizationId={organizationId} siteId={a.facilityId ?? siteId}
      mayPay={mayTakeLabPayment(has)} freeAsked={a.waiver === "pending"} reason={firstReason(a)} onlyPay={asked.onlyPay}
      onClose={() => { setAsked(null); onChanged(); }}
      submit={async (c, key) => {
        if (!asked.onlyPay) return send(a, c, key);
        const r = await payLabOrder(organizationId, a, c.payment!, key);
        setAsked(null);
        onReceipts?.(r.receiptIds);
        say(t("gate.decided", { name: titleCaseName(a) }));
        onChanged();
      }} />
  ) : null;
  return { checkIn, pay, sampleTaken, sampled, busy, sheet };
}
