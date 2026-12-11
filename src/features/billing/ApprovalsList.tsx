import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { decideAdjustment, listPendingAdjustments, type PendingAdjustment } from "./billing-api";
import { describe, useMoney } from "./format";

/** 04.10 / 04.11: requests waiting for a second person. Only someone other than the person who asked can decide. */
export function ApprovalsList({ organizationId }: { organizationId: string }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const [rows, setRows] = useState<PendingAdjustment[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      setRows(await listPendingAdjustments(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  async function decide(row: PendingAdjustment, approve: boolean) {
    setBusy(row.adjustment.id);
    setError(null);
    setNotice(null);
    try {
      await decideAdjustment(organizationId, row.adjustment.id, approve, notes[row.adjustment.id] ?? "", newIdempotencyKey());
      setNotice(approve ? "approvals.approved" : "approvals.rejected");
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    await refresh();
    setBusy(null);
  }

  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-xl font-bold">{t("approvals.title")}</h2>
        <p className="text-muted">{t("approvals.intro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      {!rows && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="text-muted">{t("approvals.empty")}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((row) => {
            const a = row.adjustment;
            return (
              <li key={a.id} className="flex flex-col gap-3 border-t border-line-soft py-4 first:border-t-0" data-testid="approval">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[15px] font-bold">{describe(t, money, a, row)}</p>
                    <p className="text-sm">
                      <Link to={row.visitId ? `/finance/invoices/visits/${row.visitId}` : `/finance/invoices/counter/${row.invoiceId}`}
                        className="font-semibold hover:underline">
                        {row.patient ? patientName(row.patient) : row.buyerName ? `${t("counter.sale")} · ${row.buyerName}` : t("counter.sale")}
                      </Link>
                      {" · "}<span className="font-mono">{row.invoiceNumber ?? t("visitBilling.draftTitle")}</span>
                      {" · "}{row.facilityName}
                    </p>
                    <p className="text-sm text-muted">
                      {t("approvals.askedBy", { name: a.requestedByName ?? "?", date: dateTime.format(new Date(a.requestedAt)) })}
                    </p>
                    <p className="mt-1 text-[15px]">{t("adjust.reasonShown", { reason: a.reason })}</p>
                  </div>
                </div>
                {row.canDecide ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-56 flex-1">
                      <TextField label={t("approvals.note")} value={notes[a.id] ?? ""} maxLength={300}
                        onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })} />
                    </div>
                    <Button variant="danger" disabled={busy !== null} onClick={() => void decide(row, false)}>{t("approvals.reject")}</Button>
                    <Button disabled={busy !== null} onClick={() => void decide(row, true)}>{t("approvals.approve")}</Button>
                  </div>
                ) : (
                  <p className="text-sm text-muted">{t("approvals.notYours")}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
