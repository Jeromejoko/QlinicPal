import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { canReadClinical, type VisitSummary } from "@/features/clinical/api";
import { textLink } from "@/features/clinical/parts";
import { drName } from "@/lib/doctor";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listPatientVisits, reopenVisit, type FollowUpStatus, type PastVisit } from "./closure";

const FOLLOW_UP_TONE: Record<FollowUpStatus, "brand" | "neutral" | "success" | "danger"> = {
  to_book: "danger", booked: "brand", done: "success", closed: "neutral",
};

/**
 * 02.11: the patient's visits, newest first (screen standard, phase 4): the date, the type and the doctor. Nurses and doctors
 * also read one line, from the signed note and the checked results (`summaries`); the others see nothing medical. Pressing a
 * visit opens the rest of it. Texts of the "ops" area, loaded by the page.
 */
export function VisitHistory({ organizationId, patientId, summaries }: {
  organizationId: string; patientId: string; summaries?: Record<string, VisitSummary>;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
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

  const line = (v: PastVisit) => {
    const c = summaries?.[v.id];
    if (!c) return "";
    const dot = (x: string) => `${x.replace(/[.\s]+$/, "")}.`;
    return [
      c.diagnoses.length > 0 ? dot(c.diagnoses.join(", ")) : c.complaint ? dot(c.complaint) : null,
      c.tests.length > 0 ? dot(c.tests.map((x) => t("rec.line.result", { name: x.name,
        result: t(x.flag === "normal" || x.flag === "abnormal" || x.flag === "critical" ? `rec.line.${x.flag}` : "rec.line.ready") })).join(", ")) : null,
      c.given ? t("rec.line.given") : c.medicines === 0 ? t("rec.line.noMedicine")
        : c.medicines ? t(c.medicines === 1 ? "rec.line.oneMedicine" : "rec.line.medicines", { n: c.medicines }) : null,
    ].filter(Boolean).join(" ");
  };
  const isToday = (v: PastVisit) => v.ticketDate === new Intl.DateTimeFormat("en-CA", { timeZone: v.timezone }).format(new Date());

  return (
    <section aria-labelledby="visits-title" className="flex min-w-0 flex-col" data-testid="visit-history">
      <h2 id="visits-title" className="border-b border-line pb-3 text-lg font-bold">{t("pastVisits.title")}</h2>
      {error && <p className="py-3 text-danger">{t(error)}</p>}
      {reopened && (
        <p role="status" className="py-3 text-[15px]">
          {t("pastVisits.reopened")} <Link to="/today" className="font-semibold underline">{t("visit.openQueue")}</Link>
        </p>
      )}
      {!rows && !error && <p className="py-3 text-muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="py-3 text-muted">{t("pastVisits.none")}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((v) => {
            const s = status(v);
            const who = v.assignedName ?? (v.outcome === "left_open" ? null : v.closedByName);
            const summary = line(v);
            const c = summaries?.[v.id];
            const orders = [...new Set((c?.tests ?? []).map((x) => x.orderId))].map((orderId) => ({ orderId,
              name: (c?.tests ?? []).filter((x) => x.orderId === orderId).map((x) => x.name).join(", ") }));
            return (
              <li key={v.id} className="border-b border-line" data-testid="past-visit">
                <button type="button" aria-expanded={open === v.id} aria-controls={`visit-${v.id}`} onClick={() => setOpen(open === v.id ? null : v.id)}
                  className="flex min-h-11 w-full flex-col gap-x-6 gap-y-1 py-3 text-left hover:bg-line-soft/50 sm:flex-row">
                  <span className="w-28 shrink-0 text-sm text-muted sm:pt-0.5">{isToday(v) ? t("rec.today") : show(v.ticketDate)}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-semibold">{[t(`visitType.${v.visitType}`), v.assignedName ? drName(t, v.assignedName) : who].filter(Boolean).join(", ")}</span>
                    {v.status === "cancelled" ? <span className="text-sm text-muted">{t("pastVisits.cancelled")}</span>
                      : summary && <span className="text-sm text-muted" data-testid="visit-line">{summary}</span>}
                  </span>
                  <ChevronDown aria-hidden className={`hidden size-4 shrink-0 self-center text-muted sm:block ${open === v.id ? "rotate-180" : ""}`} />
                </button>
                {open === v.id && (
                  <div id={`visit-${v.id}`} className="flex flex-col gap-2 pt-1 pb-4 sm:pl-34" data-testid="visit-more">
                    <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <span>{t("queue.ticket", { n: v.ticketNumber })} · {v.facilityName}
                        {v.closedByName && v.closedByName !== who && ` · ${v.closedByName}`}
                        {v.fromAppointment && ` · ${t("pastVisits.booked")}`}</span>
                    </p>
                    {v.followUps.filter((f) => f.closeReason !== "visit_reopened").map((f) => (
                      <p key={f.id} className="flex flex-wrap items-center gap-2 text-sm" data-testid="past-follow-up">
                        <span>{t("pastVisits.followUp", { date: show(f.dueOn) })}{f.clinicianName && ` · ${f.clinicianName}`}</span>
                        <Badge tone={FOLLOW_UP_TONE[f.status]}>{t(`fuStatus.${f.status}`)}</Badge>
                      </p>
                    ))}
                    <div className="flex flex-wrap items-center gap-x-5">
                      {canNotes && v.status !== "cancelled" && (
                        <Link to={`/visits/${v.id}/notes`} className={`${textLink} text-sm`}>{t("pastVisits.notes")}</Link>
                      )}
                      {orders.map((x) => (
                        <Link key={x.orderId} to={`/lab/orders/${x.orderId}/report`} className={`${textLink} text-sm`}>{t("rec.visit.result", { name: x.name })}</Link>
                      ))}
                      {canNotes && c?.noteId && !!c.medicines && (
                        <Link to={`/visits/${v.id}/notes/${c.noteId}/prescription`} className={`${textLink} text-sm`}>{t("rec.visit.prescription")}</Link>
                      )}
                      {v.canReopen && (
                        <Button variant="quiet" size="sm" disabled={busy} onClick={() => void reopen(v)}>{t("pastVisits.reopen")}</Button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
