import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { errorMessageKey } from "@/lib/errors";
import { canReadClinical } from "@/features/clinical/api";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listPatientVisits, reopenVisit, type FollowUpStatus, type PastVisit } from "./closure";

const FOLLOW_UP_TONE: Record<FollowUpStatus, "brand" | "neutral" | "success" | "danger"> = {
  to_book: "danger", booked: "brand", done: "success", closed: "neutral",
};

/** 02.11: the patient's visits, newest first. No clinical content. */
export function VisitHistory({ organizationId, patientId }: { organizationId: string; patientId: string }) {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const canNotes = canReadClinical(clinic?.permissions);
  const [rows, setRows] = useState<PastVisit[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [reopened, setReopened] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setRows(await listPatientVisits(organizationId, patientId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, patientId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  async function reopen(v: PastVisit) {
    setBusy(true);
    setError(null);
    try {
      await reopenVisit(organizationId, v, newIdempotencyKey());
      setReopened(true);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    await refresh();
    setBusy(false);
  }

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const day = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: "UTC" });
  const show = (d: string) => day.format(new Date(`${d}T00:00:00Z`));
  const status = (v: PastVisit): { label: string; tone: "brand" | "neutral" | "success" | "danger" } => {
    if (v.status === "clinically_closed") {
      return v.outcome ? { label: t(`outcome.${v.outcome}`), tone: v.outcome === "left_open" ? "danger" : "success" }
        : { label: t("pastVisits.ended"), tone: "success" };
    }
    if (v.status === "cancelled") return { label: t("pastVisits.cancelled"), tone: "neutral" };
    return { label: t("pastVisits.active"), tone: "brand" };
  };

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="visit-history">
      <h2 className="text-lg font-bold">{t("pastVisits.title")}</h2>
      {error && <p className="text-danger">{t(error)}</p>}
      {reopened && (
        <p role="status" className="text-[15px]">
          {t("pastVisits.reopened")} <Link to="/visits" className="font-semibold underline">{t("visit.openQueue")}</Link>
        </p>
      )}
      {!rows && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="text-muted">{t("pastVisits.none")}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((v) => {
            const s = status(v);
            const who = v.closedByName ?? v.assignedName;
            return (
              <li key={v.id} className="flex flex-col gap-1 border-t border-line-soft py-3 first:border-t-0" data-testid="past-visit">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="font-semibold">{show(v.ticketDate)}</span>
                    <span className="text-muted">
                      {" · "}{t("queue.ticket", { n: v.ticketNumber })} · {t(`visitType.${v.visitType}`)} · {v.facilityName}
                      {who && ` · ${who}`}
                      {v.fromAppointment && ` · ${t("pastVisits.booked")}`}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={s.tone}>{s.label}</Badge>
                    {canNotes && v.status !== "cancelled" && (
                      <Link to={`/visits/${v.id}/notes`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("pastVisits.notes")}</Link>
                    )}
                    {v.canReopen && (
                      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void reopen(v)}>{t("pastVisits.reopen")}</Button>
                    )}
                  </span>
                </div>
                {v.followUps.filter((f) => f.closeReason !== "visit_reopened").map((f) => (
                  <p key={f.id} className="flex flex-wrap items-center gap-2 text-sm" data-testid="past-follow-up">
                    <span>{t("pastVisits.followUp", { date: show(f.dueOn) })}{f.clinicianName && ` · ${f.clinicianName}`}</span>
                    <Badge tone={FOLLOW_UP_TONE[f.status]}>{t(`fuStatus.${f.status}`)}</Badge>
                  </p>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
