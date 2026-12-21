import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { cancelLabItem, type LabOrder, type LabOrderItem } from "./orders-api";
import { FlagBadge } from "./FlagBadge";

const CANCELLED_BILLING: Partial<Record<LabOrderItem["billing"], { key: TranslationKey; tone: "success" | "neutral" | "warning" }>> = {
  credited: { key: "labOrder.billing.credited", tone: "neutral" },
  refund_due: { key: "labOrder.billing.refundDue", tone: "warning" },
  refund_asked: { key: "labOrder.billing.refundAsked", tone: "warning" },
  refunded: { key: "labOrder.billing.refunded", tone: "neutral" },
};

/** What the cashier side says about a test: paid or not, no price, or what happened to a cancelled test's charge (TD-103).
 * A test cancelled before TD-103 may still be on its issued bill: the cashier corrects it by hand. */
function billingBadge(item: LabOrderItem): { key: TranslationKey; tone: "success" | "neutral" | "danger" | "warning" } | null {
  if (item.status === "cancelled") {
    if (CANCELLED_BILLING[item.billing]) return CANCELLED_BILLING[item.billing]!;
    return item.billing === "to_pay" || item.billing === "paid" ? { key: "labOrder.billing.correct", tone: "danger" } : null;
  }
  if (item.billing === "paid") return { key: "labOrder.billing.paid", tone: "success" };
  if (item.billing === "no_price") return { key: "labOrder.billing.noPrice", tone: "neutral" };
  if (item.billing === "draft" || item.billing === "to_pay") return { key: "labOrder.billing.notPaid", tone: "danger" };
  return null;
}

/** 06.03 / 06.05: an order with its tests, their status and payment. Cancelling a test not yet sampled needs a reason. */
export function LabOrderCard({ organizationId, order, timezone, canCancel, onChange, href, children }: {
  organizationId: string; order: LabOrder; /** The site's timezone: times show as the clinic's clock reads. */ timezone: string;
  /** The lab's page for this order (06.06-06.08), when the reader may open it. */ href?: string; canCancel: (o: LabOrder) => boolean; onChange: (o: LabOrder) => void;
  children?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: timezone })
    .format(new Date(order.createdAt));
  return (
    <div className="flex flex-col gap-2" data-testid="lab-order">
      <div className="flex flex-wrap items-center gap-2">
        {href
          ? <Link to={href} className="font-mono font-semibold text-brand-hover underline">{order.orderNumber}</Link>
          : <span className="font-mono font-semibold">{order.orderNumber}</span>}
        {order.urgent && <Badge tone="danger">{t("labOrder.urgent")}</Badge>}
        <span className="text-sm text-muted">
          {t(`labOrder.source.${order.source}`)}{order.prescriber && <> · {order.prescriber}</>} · {when}
        </span>
      </div>
      {children}
      {order.clinicalInfo && <p className="text-sm"><span className="text-muted">{t("labOrder.clinicalInfo")} : </span>{order.clinicalInfo}</p>}
      <ul className="flex flex-col">
        {order.items.map((i) => (
          <ItemRow key={`${i.id}-${i.rowVersion}`} organizationId={organizationId} item={i}
            canCancel={i.status === "requested" && canCancel(order)} onChange={onChange} />
        ))}
      </ul>
    </div>
  );
}

function ItemRow({ organizationId, item, canCancel, onChange }: {
  organizationId: string; item: LabOrderItem; canCancel: boolean; onChange: (o: LabOrder) => void;
}) {
  const { t } = useI18n();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const billing = billingBadge(item);
  const cancelled = item.status === "cancelled";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) { setError("labOrder.reasonRequired"); return; }
    setBusy(true);
    setError(null);
    try {
      onChange(await cancelLabItem(organizationId, item, reason, newIdempotencyKey()));
    } catch (caught) {
      const key = errorMessageKey(caught);
      setError(key === "error.REASON_REQUIRED" ? "labOrder.reasonRequired" : key);
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 border-t border-line-soft py-2 first:border-t-0" data-testid="lab-item">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={cancelled ? "text-muted line-through" : ""}>
          <span className="font-semibold">{item.testName}</span>
          {item.note && <span className="text-muted"> · {item.note}</span>}
          {item.specimenNumber && <span className="font-mono text-sm text-muted"> · {item.specimenNumber}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <Badge tone={cancelled ? "neutral" : "brand"}>{t(`labOrder.status.${item.status}`)}</Badge>
          <FlagBadge flag={item.resultFlag} />
          {billing && <Badge tone={billing.tone}>{t(billing.key)}</Badge>}
          {canCancel && !cancelling && (
            <Button variant="secondary" size="sm" aria-label={t("labOrder.cancelOne", { test: item.testName })}
              onClick={() => setCancelling(true)}>{t("labOrder.cancel")}</Button>
          )}
        </span>
      </div>
      {cancelled && item.cancelReason && (
        <p className="text-sm text-muted">{t("labOrder.cancelledBecause", {
          reason: item.cancelReason === "amended" ? t("labOrder.amended") : item.cancelReason })}</p>
      )}
      {cancelling && (
        <form onSubmit={(e) => void submit(e)} aria-label={t("labOrder.cancelOne", { test: item.testName })}
          className="flex flex-wrap items-end gap-2 rounded-lg bg-canvas p-3">
          {error && <p className="w-full text-[13px] text-danger" role="alert">{t(error)}</p>}
          <div className="min-w-60 flex-1">
            <TextField label={t("labOrder.cancelReason")} value={reason} maxLength={200} required onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button variant="secondary" size="sm" onClick={() => setCancelling(false)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" size="sm" disabled={busy}>{t("labOrder.confirmCancel")}</Button>
        </form>
      )}
    </li>
  );
}
