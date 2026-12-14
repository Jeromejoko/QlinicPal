import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  addDays, gridStatus, hhmm, rescheduleAppointment, siteDate, siteMinutes, siteTime, toHhmm, type RangeAppointment,
} from "./api";
import { STATUS_CLASS, statusLabel, type GridColumn } from "./grid";

/**
 * Backlog task 16: the calendar as a grid, time down the left. Day: one column per doctor or nurse. Week: one column per
 * day for one person. Shaded outside working hours; a free slot books, a booked appointment can be dragged to a free slot
 * (after a confirmation). Phones keep the list (AppointmentsPage).
 */

const PX = 1.6; // pixels per minute: a 20-minute appointment is 32 px high

export function Legend() {
  const { t } = useI18n();
  return (
    <ul className="flex flex-wrap gap-2 text-[13px]" aria-label={t("cal.legend")} data-testid="calendar-legend">
      {(["booked", "checked_in", "done", "no_show", "cancelled"] as const).map((s) => (
        <li key={s} className={`rounded border px-2 py-0.5 ${STATUS_CLASS[s]}`}>{t(statusLabel(s))}</li>
      ))}
    </ul>
  );
}

interface Move { appointment: RangeAppointment; column: GridColumn; startsAt: string }

export function TimeGrid({ organizationId, timezone, columns, appointments, canManage, selected, onSelect, onBook, onMoved }: {
  organizationId: string; timezone: string; columns: GridColumn[]; appointments: RangeAppointment[]; canManage: boolean;
  selected: string | null; onSelect: (id: string) => void; onBook: (column: GridColumn, startsAt: string) => void;
  onMoved: () => void;
}) {
  const { t, locale } = useI18n();
  const [move, setMove] = useState<Move | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const placed = (c: GridColumn) => appointments.filter((a) => a.membershipId === c.membershipId && siteDate(a.startsAt, timezone) === c.date);

  // The hours shown: 07:00-19:00 at least, stretched to every working block and appointment.
  const starts = [7 * 60, ...columns.flatMap((c) => c.blocks.map((b) => hhmm(b.start))),
    ...appointments.map((a) => siteMinutes(a.startsAt, timezone))];
  const ends = [19 * 60, ...columns.flatMap((c) => c.blocks.map((b) => hhmm(b.end))),
    ...appointments.map((a) => siteMinutes(a.endsAt, timezone) || 24 * 60)];
  const from = Math.floor(Math.min(...starts) / 60) * 60;
  const to = Math.min(24 * 60, Math.ceil(Math.max(...ends) / 60) * 60);
  const hours = Array.from({ length: (to - from) / 60 }, (_, i) => from + i * 60);
  const top = (m: number) => (m - from) * PX;
  const day = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

  async function confirmMove() {
    if (!move) return;
    setBusy(true);
    setError(null);
    try {
      await rescheduleAppointment(organizationId, move.appointment, move.column.membershipId, move.startsAt, newIdempotencyKey());
      setMove(null);
      onMoved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const drop = (column: GridColumn, startsAt: string) => (event: DragEvent) => {
    event.preventDefault();
    const a = appointments.find((x) => x.id === event.dataTransfer.getData("text/plain"));
    if (a && a.startsAt !== startsAt) { setError(null); setMove({ appointment: a, column, startsAt }); }
  };

  return (
    <div className="flex flex-col gap-3">
      {move && (
        <MoveDialog title={t("cal.moveTitle")} onClose={() => setMove(null)}>
          <p>{t("cal.moveText", {
            patient: `${move.appointment.patient.familyName.toUpperCase()} ${move.appointment.patient.givenNames}`,
            from: `${day.format(new Date(`${siteDate(move.appointment.startsAt, timezone)}T00:00:00Z`))} ${siteTime(move.appointment.startsAt, timezone)}`,
            to: `${day.format(new Date(`${move.column.date}T00:00:00Z`))} ${siteTime(move.startsAt, timezone)}`,
            name: move.column.clinicianName })}</p>
          {error && <Alert>{t(error)}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void confirmMove()}>{t("cal.moveConfirm")}</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setMove(null)}>{t("cal.moveCancel")}</Button>
          </div>
        </MoveDialog>
      )}
      <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface" data-testid="calendar-grid">
        <div className="flex min-w-max">
          <div className="w-14 shrink-0 border-r border-line">
            <div className="h-12 border-b border-line" />
            <div className="relative" style={{ height: (to - from) * PX }}>
              {hours.map((h) => (
                <span key={h} className="absolute right-2 -translate-y-1/2 text-[12px] tabular-nums text-muted" style={{ top: top(h) }}>
                  {h > from && toHhmm(h)}
                </span>
              ))}
            </div>
          </div>
          {columns.map((c) => (
            <div key={c.key} className="w-40 shrink-0 border-r border-line last:border-r-0 lg:w-auto lg:min-w-32 lg:flex-1"
              role="group" aria-label={c.label} data-testid="grid-column">
              <div className="flex h-12 flex-col justify-center border-b border-line px-2">
                <span className="truncate font-bold first-letter:uppercase">{c.label}</span>
                {c.sub && <span className="truncate text-[12px] text-muted">{c.sub}</span>}
              </div>
              {/* Outside working hours is shaded; working blocks are white. */}
              <div className="relative bg-line-soft" style={{ height: (to - from) * PX }} title={t("cal.outside")}>
                {c.blocks.map((b) => (
                  <div key={b.start} className="absolute inset-x-0 bg-surface" style={{ top: top(hhmm(b.start)), height: (hhmm(b.end) - hhmm(b.start)) * PX }} />
                ))}
                {hours.map((h) => <div key={h} className="absolute inset-x-0 border-t border-line" style={{ top: top(h) }} />)}
                {canManage && c.free.map((f) => {
                  const m = siteMinutes(f, timezone);
                  return (
                    <button key={f} type="button" onClick={() => onBook(c, f)} onDragOver={(e) => e.preventDefault()} onDrop={drop(c, f)}
                      aria-label={t("calendar.bookAt", { time: siteTime(f, timezone), name: c.label })} data-testid="free-slot"
                      className="absolute inset-x-1 rounded border border-dashed border-transparent text-left text-[12px] text-transparent hover:border-brand hover:text-brand-hover focus-visible:border-brand focus-visible:text-brand-hover"
                      style={{ top: top(m) + 1, height: c.slotMinutes * PX - 2 }}>
                      <span className="px-1">{siteTime(f, timezone)} · {t("calendar.free")}</span>
                    </button>
                  );
                })}
                {placed(c).map((a) => {
                  const s = gridStatus(a);
                  const start = siteMinutes(a.startsAt, timezone);
                  const height = Math.max(22, ((siteMinutes(a.endsAt, timezone) || 24 * 60) - start) * PX - 2);
                  const movable = canManage && a.status === "booked";
                  const name = `${a.patient.familyName.toUpperCase()} ${a.patient.givenNames}`;
                  return (
                    <button key={a.id} type="button" draggable={movable} data-testid="grid-appointment"
                      onDragStart={(e) => { e.dataTransfer.setData("text/plain", a.id); e.dataTransfer.effectAllowed = "move"; }}
                      onClick={() => onSelect(a.id)} aria-pressed={selected === a.id}
                      aria-label={`${siteTime(a.startsAt, timezone)} ${name} · ${t(statusLabel(s))}`}
                      className={`absolute overflow-hidden rounded border-l-4 border px-1.5 text-left text-[12px] leading-tight ${STATUS_CLASS[s]} ${s === "cancelled" ? "right-1 w-1/3 opacity-80" : "inset-x-1"} ${selected === a.id ? "ring-2 ring-brand" : ""} ${movable ? "cursor-grab" : ""}`}
                      style={{ top: top(start) + 1, height }}>
                      <span className="block truncate"><span className="font-semibold tabular-nums">{siteTime(a.startsAt, timezone)}</span> · {t(statusLabel(s))}</span>
                      <span className="block truncate font-semibold">{name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Month: a 6-week grid of days with how many appointments each has; a day opens the day view. */
export function MonthGrid({ first, month, timezone, appointments, today, onOpen }: {
  first: string; month: string; timezone: string; appointments: RangeAppointment[]; today: string; onOpen: (date: string) => void;
}) {
  const { t, locale } = useI18n();
  const weekday = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "short", timeZone: "UTC" });
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const count = (date: string, cancelled: boolean) => appointments.filter((a) => siteDate(a.startsAt, timezone) === date
    && (a.status === "cancelled") === cancelled).length;
  return (
    <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface" data-testid="calendar-month">
      <div className="grid min-w-[640px] grid-cols-7">
        {days.slice(0, 7).map((d) => (
          <div key={d} className="border-b border-line px-2 py-1.5 text-[13px] font-semibold text-muted first-letter:uppercase">
            {weekday.format(new Date(`${d}T00:00:00Z`))}
          </div>
        ))}
        {days.map((d) => {
          const n = count(d, false);
          const x = count(d, true);
          const inMonth = d.slice(0, 7) === month;
          return (
            <button key={d} type="button" onClick={() => onOpen(d)} data-testid="month-day"
              aria-label={`${d}${n ? ` · ${t("cal.count", { count: n })}` : ""}`}
              className={`flex min-h-20 flex-col items-start gap-1 border-b border-r border-line-soft p-2 text-left hover:bg-brand-soft ${inMonth ? "" : "text-muted"} ${d === today ? "bg-brand-soft" : ""}`}>
              <span className="font-semibold tabular-nums">{Number(d.slice(8))}</span>
              {n > 0 && <span className="rounded bg-brand px-1.5 text-[12px] font-semibold text-surface">{t("cal.count", { count: n })}</span>}
              {x > 0 && <span className="text-[12px] text-muted">{t("cal.cancelledCount", { count: x })}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The move confirmation, as a modal so it shows wherever in the grid the appointment was dropped. */
function MoveDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="move-title"
      className="m-auto w-[min(92vw,28rem)] rounded-card border-2 border-ink bg-surface p-0 text-ink backdrop:bg-ink/40">
      <div className="flex flex-col gap-3 p-5">
        <h3 id="move-title" className="font-bold">{title}</h3>
        {children}
      </div>
    </dialog>
  );
}
