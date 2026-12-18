import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { patientName } from "@/features/patients/format";
import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { billPath, decideAdjustment, listPendingAdjustments, type PendingAdjustment } from "./billing-api";
import { describe, useMoney } from "./format";
import { AreaTexts } from "@/components/AreaTexts";

interface PendingWaiver {
  id: string; visitId: string; reason: string; requestedAt: string; requestedByName: string; approverName: string;
  canDecide: boolean; ticket: string | null; facilityName: string; dueMinor: number; currency: string;
  patient: { id: string; familyName: string; givenNames: string };
}

async function listPendingWaivers(organizationId: string): Promise<PendingWaiver[]> {
  const { data, error } = await getSupabase().rpc("list_pending_waivers", { p_organization_id: organizationId });
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map((w) => {
    const p = (w.patient ?? {}) as Record<string, unknown>;
    return { id: String(w.id), visitId: String(w.visit_id), reason: String(w.reason ?? ""), requestedAt: String(w.requested_at),
      requestedByName: String(w.requested_by_name ?? ""), approverName: String(w.approver_name ?? ""), canDecide: w.can_decide === true,
      ticket: w.ticket === null || w.ticket === undefined ? null : String(w.ticket), facilityName: String(w.facility_name ?? ""),
      dueMinor: Number(w.due_minor ?? 0), currency: String(w.currency ?? ""),
      patient: { id: String(p.id), familyName: String(p.family_name ?? ""), givenNames: String(p.given_names ?? "") } };
  });
}

async function decideWaiver(organizationId: string, waiverId: string, approve: boolean, note: string, idempotencyKey: string) {
  const { error } = await getSupabase().rpc("decide_visit_waiver", { p_organization_id: organizationId, p_waiver_id: waiverId,
    p_approve: approve, p_note: note.trim() || null, p_idempotency_key: idempotencyKey });
  if (error) throw error;
}

/**
 * Queue fixes (03.08-queue-fixes.md): visit waivers asked at the desk, each naming its approver. Approving keeps the bill
 * lines with a 0 total and makes a 0 receipt marked "Waived"; rejecting issues the bill to pay.
 */
function WaiverApprovals({ organizationId }: { organizationId: string }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const [rows, setRows] = useState<PendingWaiver[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      setRows(await listPendingWaivers(organizationId));
    } catch (caught) {
      // Only people who approve discounts see waivers.
      const code = errorMessageKey(caught);
      if (code === "error.PERMISSION_DENIED") setRows([]);
      else setError(code);
    }
  }, [organizationId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  async function decide(row: PendingWaiver, approve: boolean) {
    setBusy(row.id);
    setError(null);
    setNotice(null);
    try {
      await decideWaiver(organizationId, row.id, approve, notes[row.id] ?? "", newIdempotencyKey());
      setNotice(approve ? "waivers.approved" : "waivers.rejected");
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    await refresh();
    setBusy(null);
  }

  if (rows && rows.length === 0 && !error && !notice) return null;
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="waiver-approvals">
      <div>
        <h2 className="text-xl font-bold">{t("waivers.title")}</h2>
        <p className="text-muted">{t("waivers.intro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      {!rows && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-col gap-3 border-t border-line-soft py-4 first:border-t-0" data-testid="waiver">
              <div>
                <p className="text-[15px] font-bold">
                  {t("waivers.line", { amount: money(row.dueMinor, row.currency as CurrencyCode), ticket: row.ticket ?? "" })}
                </p>
                <p className="text-sm">
                  <Link to={`/patients/${row.patient.id}`} className="font-semibold hover:underline">{patientName(row.patient)}</Link>
                  {" · "}{row.facilityName}
                </p>
                <p className="text-sm text-muted">
                  {t("waivers.askedBy", { name: row.requestedByName, date: dateTime.format(new Date(row.requestedAt)), approver: row.approverName })}
                </p>
                <p className="mt-1 text-[15px]">{t("adjust.reasonShown", { reason: row.reason })}</p>
              </div>
              {row.canDecide ? (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-56 flex-1">
                    <TextField label={t("approvals.note")} value={notes[row.id] ?? ""} maxLength={300}
                      onChange={(e) => setNotes({ ...notes, [row.id]: e.target.value })} />
                  </div>
                  <Button variant="danger" disabled={busy !== null} onClick={() => void decide(row, false)} data-testid="waiver-reject">
                    {t("approvals.reject")}</Button>
                  <Button disabled={busy !== null} onClick={() => void decide(row, true)} data-testid="waiver-approve">
                    {t("approvals.approve")}</Button>
                </div>
              ) : (
                <p className="text-sm text-muted">{t("approvals.notYours")}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** 04.10 / 04.11: requests waiting for a second person. Only someone other than the person who asked can decide. */
export function ApprovalsList({ organizationId }: { organizationId: string }) {
  return (
    <div className="flex flex-col gap-4">
      <AreaTexts areas="queue" quiet><WaiverApprovals organizationId={organizationId} /></AreaTexts>
      <AdjustmentApprovals organizationId={organizationId} />
    </div>
  );
}

function AdjustmentApprovals({ organizationId }: { organizationId: string }) {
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

  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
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
                      <Link to={billPath(row)}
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
