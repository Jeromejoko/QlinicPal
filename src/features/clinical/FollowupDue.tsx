import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { NoMatch } from "@/components/ui/Search";
import { patientAge, patientName } from "@/features/patients/format";
import { listRegisterDiagnoses, type WaitingDiagnosis } from "@/features/patients/register-api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { listChronicDue, type ChronicDue } from "./api";
import { programmeName, useDates } from "./chronic-format";

/**
 * 05.15 inside Patients (UAT-30): who is overdue or due soon for their chronic follow-up, with a phone number to call
 * them back. Nurses and doctors only (the server checks). `keep` narrows the list (the search text and the Sex filter).
 */
export function FollowupDueList({ organizationId, siteId, within, keep }: {
  organizationId: string; siteId: string; within: number; keep: (row: ChronicDue) => boolean;
}) {
  const { t } = useI18n();
  const d = useDates();
  const opsReady = useI18nArea("ops");
  const requestKey = `${siteId}:${within}`;
  const [rows, setRows] = useState<{ key: string; list: ChronicDue[] } | null>(null);
  const [error, setError] = useState<{ key: string; message: TranslationKey } | null>(null);
  const [waiting, setWaiting] = useState<WaitingDiagnosis[] | null>(null);

  // 02.12: diagnoses copied from the paper register that no follow-up has started for yet.
  useEffect(() => {
    let live = true;
    listRegisterDiagnoses(organizationId).then((list) => { if (live) setWaiting(list); }, () => undefined);
    return () => { live = false; };
  }, [organizationId]);

  useEffect(() => {
    if (!siteId) return;
    let live = true;
    listChronicDue(organizationId, siteId, within).then(
      (list) => { if (live) setRows({ key: requestKey, list }); },
      (caught: unknown) => { if (live) setError({ key: requestKey, message: errorMessageKey(caught) }); });
    return () => { live = false; };
  }, [organizationId, siteId, within, requestKey]);

  const all = rows?.key === requestKey ? rows.list : null;
  const list = all?.filter(keep) ?? null;
  const failed = error?.key === requestKey ? error.message : null;

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold text-muted" aria-live="polite">
        {list ? t(list.length === 1 ? "patients.countOne" : "patients.count", { count: list.length }) : t("common.loading")}
      </h2>
      {failed && <Alert>{t(failed)}</Alert>}
      {list && list.length === 0 && (all!.length === 0
        ? <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("chronicDue.none")}</p>
        : <NoMatch>{t("patients.noMatch")}</NoMatch>)}
      {list && list.length > 0 && (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-[15px]" data-testid="chronic-due">
            <thead className="border-b border-line text-sm text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">{t("chronicDue.patient")}</th>
                <th className="px-4 py-2 font-medium">{t("chronic.programme")}</th>
                <th className="px-4 py-2 font-medium">{t("chronicDue.due")}</th>
                <th className="px-4 py-2 font-medium">{t("chronicDue.lastVisit")}</th>
                <th className="px-4 py-2 font-medium">{t("chronicDue.phone")}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className="border-t border-line-soft">
                  <td className="px-4 py-2">
                    <Link to={`/patients/${r.patientId}`} className="font-semibold text-brand-hover underline">{patientName(r)}</Link>
                    <div className="text-sm text-muted">{r.patientNumber} · {patientAge(t, r)}</div>
                  </td>
                  <td className="px-4 py-2">{programmeName(t, r)}</td>
                  <td className="px-4 py-2">
                    <span className="flex flex-wrap items-center gap-2" data-testid="due-on">
                      {r.nextDueOn && d.day(r.nextDueOn)}
                      {r.overdue && <Badge tone="danger">{t("chronic.overdue")}</Badge>}
                    </span>
                  </td>
                  <td className="px-4 py-2">{r.lastVisitOn ? d.day(r.lastVisitOn) : t("chronic.noVisitYet")}</td>
                  <td className="px-4 py-2">
                    {r.phonePrimary ? <a href={`tel:${r.phonePrimary}`} className="tabular-nums underline">{formatPhone(r.phonePrimary)}</a>
                      : <span className="text-muted">{t("chronicDue.noPhone")}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {opsReady && waiting && waiting.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="register-to-confirm">
          <div>
            <h2 className="text-xl font-bold">{t("imp.waitingTitle")}</h2>
            <p className="text-muted">{t("imp.waitingIntro")}</p>
          </div>
          <Card className="p-0">
            <ul className="flex flex-col">
              {waiting.map((w) => (
                <li key={`${w.patientId}-${w.programme}`} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2 first:border-t-0">
                  <span>
                    <Link to={`/patients/${w.patientId}`} className="font-semibold text-brand-hover underline">{patientName(w)}</Link>
                    <span className="ml-2 font-mono text-sm text-muted">{w.patientNumber}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    {t(`chronic.programme.${w.programme}`)}
                    <Badge tone="warning">{t("imp.toConfirm")}</Badge>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}
