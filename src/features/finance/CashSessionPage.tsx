import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextAreaField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { getCashSession, reconcileCashSession, type SessionDetail } from "./cash-api";
import { STATUS_TONE, useWhen } from "./helpers";
import { SessionFigures } from "./SessionFigures";

/** 07.07: one register: its figures, receipts and refunds, and the owner's check. */
export function CashSessionPage() {
  const { sessionId = "" } = useParams();
  const navigate = useNavigate();
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const money = useMoney();
  const when = useWhen();
  const [session, setSession] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId) return;
    getCashSession(organizationId, sessionId).then(setSession, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, sessionId]);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!session || !organizationId) return <p className="text-muted">{t("common.loading")}</p>;
  const tz = session.timezone;

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={t("cash.sessionTitle", { name: session.cashierName })}
        back={(
          <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline" onClick={() => void navigate(-1)}>
            ← {t("labReport.back")}
          </button>
        )}
        badges={<Badge tone={STATUS_TONE[session.status]}>{t(`cash.status.${session.status}`)}</Badge>} />
      <p className="text-muted">
        {session.siteName} · {t("cash.openedAt", { date: when(session.openedAt, tz) })}
        {session.closedAt && ` · ${t("cash.closedAt", { date: when(session.closedAt, tz) })}`}
      </p>
      <Card className="flex flex-col gap-3 p-5">
        {session.status === "open" && <p className="text-sm text-muted">{t("cash.stillOpen")}</p>}
        <SessionFigures session={session} />
        {session.openNote && <p className="text-sm">{t("cash.openNote")} : {session.openNote}</p>}
        {session.closeNote && <p className="text-sm">{t("cash.closeNote")} : {session.closeNote}</p>}
        {session.reconciledAt && (
          <p className="text-sm text-success">
            {t("cash.checkedBy", { name: session.reconciledByName ?? "—", date: when(session.reconciledAt, tz) })}
            {session.reconcileNote && ` · ${session.reconcileNote}`}
          </p>
        )}
      </Card>
      {session.canReconcile && <ReconcileForm organizationId={organizationId} session={session} onDone={setSession} />}
      {session.status === "closed" && !session.canReconcile && session.mine && <p className="text-muted">{t("cash.notYours")}</p>}
      {session.receiptList && (
        <section className="flex flex-col gap-2" aria-label={t("cash.receipts")}>
          <h2 className="font-bold">{t("cash.receipts")}</h2>
          {session.receiptList.length === 0 ? <p className="text-muted">{t("cash.noReceipts")}</p> : (
            <div className="overflow-x-auto">
            <table className="w-full text-left text-[15px]" data-testid="cash-receipts">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="py-1.5 pr-4 font-semibold">{t("cash.receipt")}</th>
                  <th className="py-1.5 pr-4 font-semibold">{t("cash.time")}</th>
                  <th className="py-1.5 pr-4 text-right font-semibold">{t("cash.total")}</th>
                  <th className="py-1.5 text-right font-semibold">{t("paymentMethod.cash")}</th>
                </tr>
              </thead>
              <tbody>
                {session.receiptList.map((r) => (
                  <tr key={r.id} className="border-b border-line-soft">
                    <td className="py-1.5 pr-4 font-mono text-sm">
                      {r.receiptNumber}
                      {r.reversed && <> {" "}<Badge tone="neutral">{t(r.reversedAfterClose ? "cash.reversedAfter" : "cash.reversed")}</Badge></>}
                    </td>
                    <td className="py-1.5 pr-4">{when(r.receivedAt, tz)}</td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">{money(r.totalMinor, session.currency)}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.cashMinor ? money(r.cashMinor, session.currency) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </section>
      )}
      {session.refundList && session.refundList.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={t("cash.refunds")}>
          <h2 className="font-bold">{t("cash.refunds")}</h2>
          <ul className="flex flex-col gap-1">
            {session.refundList.map((r) => (
              <li key={r.id}>{when(r.refundedAt, tz)} · {r.invoiceNumber ?? "—"} · {money(r.amountMinor, session.currency)}</li>
            ))}
          </ul>
        </section>
      )}
      {session.expenseList && session.expenseList.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={t("cash.expenses")}>
          <h2 className="font-bold">{t("cash.expenses")}</h2>
          <ul className="flex flex-col gap-1">
            {session.expenseList.map((e) => (
              <li key={e.id}>
                {when(e.paidAt, tz)} · <span className="font-mono text-sm">{e.expenseNumber}</span> · {e.categoryName}
                {" · "}{money(e.amountMinor, session.currency)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {session.supplierPaymentList && session.supplierPaymentList.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={t("cash.supplierPayments")}>
          <h2 className="font-bold">{t("cash.supplierPayments")}</h2>
          <ul className="flex flex-col gap-1">
            {session.supplierPaymentList.map((e) => (
              <li key={e.id}>
                {when(e.paidAt, tz)} · <span className="font-mono text-sm">{e.billNumber}</span> · {e.supplierName}
                {" · "}{money(e.amountMinor, session.currency)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ReconcileForm({ organizationId, session, onDone }: {
  organizationId: string; session: SessionDetail; onDone: (s: SessionDetail) => void;
}) {
  const { t } = useI18n();
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem] = useState(newIdempotencyKey);
  const differs = (session.differenceMinor ?? 0) !== 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (differs && note.trim().length < 3) return setError("cash.reconcileNoteRequired");
    setBusy(true);
    setError(null);
    try {
      onDone(await reconcileCashSession(organizationId, session, note, idem));
    } catch (caught) {
      const code = errorMessageKey(caught);
      setError(code === "error.REASON_REQUIRED" ? "cash.reconcileNoteRequired" : code === "error.INVALID_TRANSITION" ? "cash.alreadyDone" : code);
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" aria-label={t("cash.reconcileTitle")}>
        <h2 className="font-bold">{t("cash.reconcileTitle")}</h2>
        <p className="text-muted">{t(differs ? "cash.reconcileDifference" : "cash.reconcileBalanced")}</p>
        <TextAreaField label={t("cash.reconcileNote")} value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("cash.reconcile")}</Button></div>
      </form>
    </Card>
  );
}
