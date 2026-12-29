import { useCallback, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { AreaTexts } from "@/components/AreaTexts";
import { Alert } from "@/components/ui/Alert";
import { PageHeader } from "@/components/ui/PageHeader";
import { buttonClass, panelClass } from "@/components/ui/styles";
import { Labels, Signals } from "@/features/board/Board";
import { bookedKey } from "@/features/visits/board";
import { useI18n } from "@/lib/i18n/context";
import { dueKey, type OnChanged, type TicketView } from "./ticket-view";
import { DueTicket, ExpectedTicket, VisitTicket } from "./tickets";
import { ToastBar } from "./ToastBar";
import { useToday } from "./use-today";

const AREAS = ["ops", "queue"] as const;

/** A ticket's page (ADR 0012): its next step, and every action that is not on the ticket itself. */
export function TicketPage() {
  return <AreaTexts areas={AREAS}><Ticket /></AreaTexts>;
}

function Ticket() {
  const { t } = useI18n();
  const { ticketKey = "" } = useParams();
  const navigate = useNavigate();
  const { canSee, has, board, dueToday, error, toast, hold, clear, say, refresh, ctx, organizationId } = useToday();
  const changed = useCallback<OnChanged>((conflict, notice, stay = false, undo) => {
    if (conflict) { say(t("queue.changed"), "warn"); void refresh(); return; }
    if (stay) { if (notice) say(notice); void refresh(); return; }
    void navigate("/today", { state: notice ? { notice, undo } : null });
  }, [navigate, refresh, say, t]);

  if (organizationId && !canSee) return <Navigate to="/today" replace />;
  const show = (v: TicketView) => <TicketSheet view={v} patientLink={has("patient.read")} />;
  const visit = board && [...board.visits, ...board.done].find((v) => v.id === ticketKey);
  const booked = board?.booked.find((b) => bookedKey(b) === ticketKey);
  const due = dueToday.find((d) => dueKey(d) === ticketKey);

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <Link to="/today" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand hover:underline">← {t("nav.today")}</Link>
      {error && <Alert>{t(error)}</Alert>}
      {!board && !error && <p className="text-muted">{t("common.loading")}</p>}
      {visit ? <VisitTicket key={visit.id} card={visit} ctx={ctx} onChanged={changed}>{show}</VisitTicket>
        : booked ? <ExpectedTicket key={bookedKey(booked)} card={booked} ctx={ctx} onChanged={changed}>{show}</ExpectedTicket>
          : due ? <DueTicket key={dueKey(due)} item={due} ctx={ctx} onChanged={changed}>{show}</DueTicket>
            : board && <p className="text-muted" data-testid="ticket-gone">{t("today.ticketGone")}</p>}
      <ToastBar toast={toast} onHold={hold} onClear={clear} />
    </div>
  );
}

function TicketSheet({ view: v, patientLink }: { view: TicketView; patientLink: boolean }): ReactNode {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={<span data-testid="ticket-code">{v.code}</span>}
        badges={(v.labels.length > 0 || !!v.signals?.length) && <><Signals signals={v.signals ?? []} /><Labels labels={v.labels} /></>}
        action={v.main ? (
          <button type="button" disabled={v.busy} onClick={v.main.onClick} data-testid={v.main.testId} aria-label={v.main.ariaLabel}
            className={buttonClass("solid")}>{v.main.label}</button>
        ) : v.waiting && <span className="text-sm font-semibold text-muted" data-testid="card-waiting">{v.waiting}</span>} />
      <section className={`${panelClass} flex flex-col gap-1 p-5`} data-testid="ticket-sheet">
        <h2 className="text-lg font-bold" data-testid="card-name">{v.name}</h2>
        <p className="text-[15px]" data-testid="ticket-step">{[v.step, v.detail, v.side].filter(Boolean).join(" · ")}</p>
        {v.facts.map((f) => <p key={f} className="text-sm text-muted" data-testid="ticket-fact">{f}</p>)}
      </section>
      <ul className="flex flex-wrap gap-2" aria-label={t("queue.moreShort")} data-testid="ticket-actions">
        {patientLink && <li><Link to={`/patients/${v.patientId}`} data-testid="ticket-patient" className={buttonClass("quiet")}>{t("today.openPatient")}</Link></li>}
        {v.actions.map((a) => (
          <li key={a.key}>
            {a.to ? <Link to={a.to} data-testid={`ticket-${a.key}`} className={buttonClass("quiet")}>{a.label}</Link> : (
              <button type="button" disabled={v.busy} onClick={a.onClick} data-testid={`ticket-${a.key}`}
                className={`${buttonClass("quiet")} ${a.danger ? "text-danger" : ""}`}>{a.label}</button>
            )}
          </li>
        ))}
      </ul>
      {v.dialogs}
    </>
  );
}
