import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { buttonClass } from "@/components/ui/styles";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { LAB_STEPS, labStepOf } from "./lab-helpers";
import { cancelLabOrder, recordLabDelivery, type LabOrderDetail } from "./orders-api";

/**
 * UAT-40: the same steps as the worklist (Requested, Take sample, Enter result, Check result, Ready),
 * then "Given to patient" once handed over (UAT-43).
 */
export function Lifecycle({ order }: { order: LabOrderDetail }) {
  const { t } = useI18n();
  const step = labStepOf(order);
  if (step === "cancelled") return <Badge tone="danger">{t("labx.stage.cancelled")}</Badge>;
  const given = order.deliveredAt !== null;
  const at = LAB_STEPS.indexOf(step);
  const pill = (done: boolean, current: boolean) => done
    ? "rounded-full bg-success-soft px-2.5 py-1 font-semibold text-success"
    : current ? "rounded-full border border-ink px-2.5 py-1 font-semibold text-ink" : "rounded-full border border-line px-2.5 py-1 text-muted";
  return (
    <ol aria-label={t("labx.lifecycle")} className="flex flex-wrap gap-x-1 gap-y-2 text-sm" data-testid="lab-lifecycle">
      {LAB_STEPS.map((s, n) => {
        const done = given || n < at;
        const current = !given && n === at;
        return (
          <li key={s} className="flex items-center gap-1">
            {n > 0 && <span aria-hidden className="text-muted">→</span>}
            <span className={pill(done, current)} aria-current={current ? "step" : undefined}>{done && <span aria-hidden>✓ </span>}{t(`labx.stage.${s}`)}</span>
          </li>
        );
      })}
      {given && (
        <li className="flex items-center gap-1">
          <span aria-hidden className="text-muted">→</span>
          <span className={pill(true, false)} aria-current="step"><span aria-hidden>✓ </span>{t("labx.given")}</span>
        </li>
      )}
    </ol>
  );
}

/** Cancel the whole request before any sample, with a confirmation and a reason. Opened from the ⋯ menu (UAT-42). */
export function CancelPanel({ organizationId, order, onCancelled, onClose }: {
  organizationId: string; order: LabOrderDetail; onCancelled: (o: LabOrderDetail) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [key] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (reason.trim().length < 3) { setError("labx.cancelReasonRequired"); return; }
    setBusy(true);
    setError(null);
    try {
      onCancelled(await cancelLabOrder(organizationId, order, reason.trim(), key));
    } catch (caught) {
      const k = errorMessageKey(caught);
      setError(k === "error.REASON_REQUIRED" ? "labx.cancelReasonRequired" : k);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("labx.cancelTitle", { number: order.orderNumber })}
      className="flex flex-col gap-3 rounded-[14px] border border-danger bg-surface p-4">
      <h2 className="text-lg font-bold">{t("labx.cancelTitle", { number: order.orderNumber })}</h2>
      <p className="text-sm text-muted">{t("labx.cancelHint")}</p>
      <TextField label={t("labx.cancelReason")} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={onClose}>{t("labx.keep")}</Button>
        <Button type="submit" variant="danger" size="sm" disabled={busy}>{t("labx.confirmCancel")}</Button>
      </div>
    </form>
  );
}

/**
 * Give the results (UAT-43, UAT-49): print the report, then "Given to patient", which moves the request to History.
 * No SMS or WhatsApp until sending really works (TD-217): nothing is shown as sent unless it was. Every print and
 * handover is listed with who and when (UAT-56).
 */
export function DeliverPanel({ organizationId, order, when, onDelivered }: {
  organizationId: string; order: LabOrderDetail; when: (iso: string) => string; onDelivered: (o: LabOrderDetail) => void;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const canGive = clinic?.permissions.has("lab.specimen.manage") ?? false;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const given = order.deliveredAt !== null;

  async function give() {
    setBusy(true);
    setError(null);
    try {
      onDelivered(await recordLabDelivery(organizationId, order.id, "given", newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  // One main button: "Given to patient" for the lab while it is not handed over; otherwise printing is the main one.
  const giveIsMain = canGive && !given;
  return (
    <section aria-labelledby="deliver-title" className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-4">
      <h2 id="deliver-title" className="text-lg font-bold">{t("labx.deliverTitle")}</h2>
      {!given && <p className="text-sm text-muted">{t("labx.deliverHint")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Link to={`/lab/orders/${order.id}/report`} className={buttonClass(giveIsMain ? "secondary" : "primary", "md")}>
          {t("labx.print")}
        </Link>
        {giveIsMain && <Button disabled={busy} onClick={() => void give()} data-testid="lab-given">{t("labx.markGiven")}</Button>}
      </div>
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      {order.deliveries.length > 0 && (
        <ul className="flex flex-col text-sm" aria-label={t("labx.delivered")} data-testid="lab-deliveries">
          {order.deliveries.map((d, n) => (
            <li key={n} className="border-t border-line-soft py-1.5 first:border-t-0">
              {t("labx.deliveredBy", { what: t(`labx.delivery.${d.method}`), name: d.deliveredByName, date: when(d.deliveredAt) })}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
