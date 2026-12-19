import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  addDays, gridStatus, hhmm, rescheduleAppointment, siteDate, siteMinutes, siteTime, toHhmm, type OpeningHours, type RangeAppointment,
  type WalkIn,
} from "./api";
import {
  closedOn, hourRange, layoutLanes, monthTotals, OTHER_COLOUR, OTHER_SWATCH, PERSON_COLOURS, PERSON_SWATCHES, personColour,
  STATUS_CLASS, statusLabel, walkInLook, type GridColumn,
} from "./grid";

/**
 * Backlog task 16: the calendar as a grid, time down the left. Day: one column per doctor or nurse. Week: one column per
 * day (one person, or everybody in their colours). Shaded outside working hours; a free slot books, a booked appointment
 * can be dragged to a free slot (after a confirmation). Appointments v2: walk-ins at their check-in time, the hours shown
 * follow the site's opening hours, closed days say so. Phones keep the list (AppointmentsPage).
 * 03.02 calendar redesign: no colour legend; each block says its status (text and tooltip), free slots show "+ Book" on
 * hover and focus, hairline borders.
 */

const PX = 1.6; // pixels per minute: a 20-minute appointment is 32 px high

/** Week with all doctors: whose colour is whose. The name is also written on every block. */
export function PeopleLegend({ people, order }: { people: { membershipId: string; name: string }[]; order: string[] }) {
  const { t } = useI18n();
  // The same order as the grid's colours, so a person keeps their colour whoever else is shown.
  const coloured = people.filter((p) => personColour(order, p.membershipId) !== null)
    .sort((a, b) => order.indexOf(a.membershipId) - order.indexOf(b.membershipId));
  const others = coloured.length < people.length;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]" aria-label={t("cal.peopleLegend")} data-testid="people-legend">
      {coloured.map((p) => (
        <li key={p.membershipId} className="flex items-center gap-1.5">
          <span aria-hidden="true" className={`size-3 rounded-sm ${PERSON_SWATCHES[personColour(order, p.membershipId)!]}`} />{p.name}
        </li>
      ))}
      {others && (
        <li className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-3 rounded-sm ${OTHER_SWATCH}`} />{t("cal.others")}</li>
      )}
    </ul>
  );
}

interface Move { appointment: RangeAppointment; column: GridColumn; startsAt: string }

interface Placed { key: string; start: number; end: number; appointment?: RangeAppointment; walkIn?: WalkIn }

export function TimeGrid({ organizationId, timezone, columns, appointments, walkIns, opening, canManage, colourOrder, selected,
  onSelect, onBook, onMoved }: {
  organizationId: string; timezone: string; columns: GridColumn[]; appointments: RangeAppointment[]; walkIns: WalkIn[];
  opening: OpeningHours; canManage: boolean;
  /** Week with all doctors: people in colour order; each block then shows its person's colour and name. */
  colourOrder?: string[];
  selected: string | null; onSelect: (id: string) => void; onBook: (column: GridColumn, startsAt: string) => void;
  onMoved: () => void;
}) {
  const { t, locale } = useI18n();
  const ops = useI18nArea("ops");
  const [move, setMove] = useState<Move | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const mine = (c: GridColumn, membershipId: string | null) => (c.match ?? "person") === "everyone" ? true
    : c.match === "unassigned" ? membershipId === null : membershipId === c.membershipId;
  const placed = (c: GridColumn): Placed[] => [
    ...appointments.filter((a) => mine(c, a.membershipId) && siteDate(a.startsAt, timezone) === c.date).map((a) => {
      const start = siteMinutes(a.startsAt, timezone);
      return { key: a.id, start, end: Math.max(start + 15, siteMinutes(a.endsAt, timezone) || 24 * 60), appointment: a };
    }),
    // A walk-in takes one appointment length (20 minutes when the column has none) from its check-in time.
    ...walkIns.filter((w) => mine(c, w.membershipId) && siteDate(w.checkedInAt, timezone) === c.date).map((w) => {
      const start = siteMinutes(w.checkedInAt, timezone);
      return { key: `w-${w.visitId}`, start, end: Math.min(24 * 60, start + (c.match === "person" || !c.match ? c.slotMinutes : 20)), walkIn: w };
    }),
  ];

  // The hours shown: the opening hours of the days shown (07:00-19:00 when not set), stretched to fit everything placed.
  const all = columns.flatMap(placed);
  const { from, to } = hourRange(opening, columns.map((c) => c.date),
    [...columns.flatMap((c) => c.blocks.map((b) => hhmm(b.start))), ...all.map((x) => x.start)],
    [...columns.flatMap((c) => c.blocks.map((b) => hhmm(b.end))), ...all.map((x) => x.end)]);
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
  const colourOf = (membershipId: string | null) => {
    if (!colourOrder) return "";
    const i = personColour(colourOrder, membershipId);
    return i === null ? OTHER_COLOUR : PERSON_COLOURS[i];
  };
  const short = (name: string | null) => (name ?? "").split(/\s+/).slice(0, 2).join(" ");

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
      <div className="overflow-x-auto rounded-card border border-line bg-surface" data-testid="calendar-grid">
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
          {columns.map((c) => {
            const items = placed(c);
            const active = items.filter((x) => x.appointment?.status !== "cancelled");
            const lanes = layoutLanes(active);
            return (
              <div key={c.key} className="w-40 shrink-0 border-r border-line last:border-r-0 lg:w-auto lg:min-w-32 lg:flex-1"
                role="group" aria-label={c.label} data-testid="grid-column">
                <div className="flex h-12 flex-col justify-center border-b border-line px-2">
                  <span className="truncate font-bold first-letter:uppercase">{c.label}</span>
                  {(c.closed || c.sub) && <span className="truncate text-[12px] text-muted">{c.closed ? t("cal.closed") : c.sub}</span>}
                </div>
                {/* Outside working hours is shaded; working blocks are white. */}
                <div className="relative bg-line-soft" style={{ height: (to - from) * PX }} title={c.closed ? t("cal.closed") : t("cal.outside")}>
                  {c.blocks.map((b) => (
                    <div key={b.start} className="absolute inset-x-0 bg-surface" style={{ top: top(hhmm(b.start)), height: (hhmm(b.end) - hhmm(b.start)) * PX }} />
                  ))}
                  {hours.map((h) => <div key={h} className="absolute inset-x-0 border-t border-line" style={{ top: top(h) }} />)}
                  {c.closed && items.length === 0 && (
                    <p className="absolute inset-x-0 top-4 text-center text-[13px] font-semibold text-muted" data-testid="closed-day">{t("cal.closed")}</p>
                  )}
                  {canManage && c.free.map((f) => {
                    const m = siteMinutes(f, timezone);
                    return (
                      <button key={f} type="button" onClick={() => onBook(c, f)} onDragOver={(e) => e.preventDefault()} onDrop={drop(c, f)}
                        aria-label={t("calendar.bookAt", { time: siteTime(f, timezone), name: c.label })} data-testid="free-slot"
                        className="absolute inset-x-1 rounded text-left text-[12px] text-transparent hover:bg-brand-soft hover:text-brand-hover focus-visible:text-brand-hover focus-visible:outline-2 focus-visible:outline-brand"
                        style={{ top: top(m) + 1, height: c.slotMinutes * PX - 2 }}>
                        <span className="px-1 font-semibold">＋ {ops ? t("cal.bookHint") : t("calendar.free")}</span>
                        <span className="tabular-nums"> {siteTime(f, timezone)}</span>
                      </button>
                    );
                  })}
                  {items.map((x) => {
                    const height = Math.max(22, (x.end - x.start) * PX - 2);
                    const k = active.indexOf(x);
                    const lane = k >= 0 ? lanes[k]! : null;
                    // Cancelled appointments sit on the right third, over whatever else is there.
                    const place = lane ? { top: top(x.start) + 1, height, left: `calc(${(lane.lane / lane.lanes) * 100}% + 2px)`,
                      width: `calc(${100 / lane.lanes}% - 4px)` } : { top: top(x.start) + 1, height };
                    if (x.walkIn) {
                      const w = x.walkIn;
                      const look = walkInLook(w);
                      const name = `${w.patient.familyName.toUpperCase()} ${w.patient.givenNames}`;
                      return (
                        <div key={x.key} data-testid="grid-walk-in" role="note" title={`${t("cal.walkIn")} · ${t(look.label)}`}
                          aria-label={`${siteTime(w.checkedInAt, timezone)} ${t("cal.walkIn")} ${name} · ${t(look.label)}`}
                          className={`absolute overflow-hidden rounded border border-l-4 border-dashed px-1.5 text-[12px] leading-tight ${STATUS_CLASS[look.status]} ${colourOf(w.membershipId)}`}
                          style={place}>
                          <span className="block truncate"><span className="font-semibold tabular-nums">{siteTime(w.checkedInAt, timezone)}</span> · {t("cal.walkIn")} · {t(look.label)}</span>
                          <span className="block truncate font-semibold">{name}</span>
                          {colourOrder && w.clinicianName && <span className="block truncate text-muted">{short(w.clinicianName)}</span>}
                        </div>
                      );
                    }
                    const a = x.appointment!;
                    const s = gridStatus(a);
                    const movable = canManage && a.status === "booked";
                    const name = `${a.patient.familyName.toUpperCase()} ${a.patient.givenNames}`;
                    return (
                      <button key={x.key} type="button" draggable={movable} data-testid="grid-appointment"
                        onDragStart={(e) => { e.dataTransfer.setData("text/plain", a.id); e.dataTransfer.effectAllowed = "move"; }}
                        onClick={() => onSelect(a.id)} aria-pressed={selected === a.id}
                        title={movable && ops ? `${t(statusLabel(s))} · ${t("cal.dragTip")}` : t(statusLabel(s))}
                        aria-label={`${siteTime(a.startsAt, timezone)} ${name} · ${t(statusLabel(s))}${ops && a.payChoice === "paid" && a.money === "held" ? ` · ${t("prepay.tag")}` : ""}${colourOrder ? ` · ${a.clinicianName}` : ""}`}
                        className={`absolute overflow-hidden rounded border-l-4 border px-1.5 text-left text-[12px] leading-tight ${STATUS_CLASS[s]} ${colourOf(a.membershipId)} ${s === "cancelled" ? "right-1 w-1/3 opacity-80" : ""} ${selected === a.id ? "ring-2 ring-brand" : ""} ${movable ? "cursor-grab" : ""}`}
                        style={place}>
                        <span className="block truncate"><span className="font-semibold tabular-nums">{siteTime(a.startsAt, timezone)}</span> · {t(statusLabel(s))}
                          {ops && a.payChoice === "paid" && a.money === "held" && (
                            <span className="ml-1 rounded bg-success-soft px-1 font-semibold text-success" data-testid="grid-paid">{t("prepay.tag")}</span>
                          )}</span>
                        <span className="block truncate font-semibold">{name}</span>
                        {colourOrder && <span className="block truncate text-muted">{short(a.clinicianName)}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Month: a 6-week grid of days with how many patients each has (appointments and walk-ins); a day opens the day view. */
export function MonthGrid({ first, month, timezone, appointments, walkIns, opening, today, onOpen }: {
  first: string; month: string; timezone: string; appointments: RangeAppointment[]; walkIns: WalkIn[]; opening: OpeningHours;
  today: string; onOpen: (date: string) => void;
}) {
  const { t, locale } = useI18n();
  const weekday = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "short", timeZone: "UTC" });
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const totals = monthTotals(appointments, walkIns, timezone);
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface" data-testid="calendar-month">
      <div className="grid min-w-[640px] grid-cols-7">
        {days.slice(0, 7).map((d) => (
          <div key={d} className="border-b border-line px-2 py-1.5 text-[13px] font-semibold text-muted first-letter:uppercase">
            {weekday.format(new Date(`${d}T00:00:00Z`))}
          </div>
        ))}
        {days.map((d) => {
          const n = totals.get(d) ?? { total: 0, walkIns: 0, cancelled: 0 };
          const inMonth = d.slice(0, 7) === month;
          const closed = closedOn(opening, d);
          return (
            <button key={d} type="button" onClick={() => onOpen(d)} data-testid="month-day"
              aria-label={`${d}${n.total ? ` · ${t("cal.count", { count: n.total })}` : ""}`}
              className={`flex min-h-20 flex-col items-start gap-1 border-b border-r border-line-soft p-2 text-left hover:bg-brand-soft ${inMonth ? "" : "text-muted"} ${d === today ? "bg-brand-soft" : closed ? "bg-line-soft" : ""}`}>
              <span className="font-semibold tabular-nums">{Number(d.slice(8))}</span>
              {n.total > 0 && <span className="rounded bg-brand px-1.5 text-[12px] font-semibold text-surface">{t("cal.count", { count: n.total })}</span>}
              {n.walkIns > 0 && <span className="text-[12px] text-muted">{t("cal.walkInCount", { count: n.walkIns })}</span>}
              {n.cancelled > 0 && <span className="text-[12px] text-muted">{t("cal.cancelledCount", { count: n.cancelled })}</span>}
              {closed && n.total === 0 && <span className="text-[12px] text-muted">{t("cal.closed")}</span>}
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
      className="m-auto w-[min(92vw,28rem)] rounded-card border border-line bg-surface p-0 text-ink shadow-lg backdrop:bg-ink/40">
      <div className="flex flex-col gap-3 p-5">
        <h3 id="move-title" className="font-bold">{title}</h3>
        {children}
      </div>
    </dialog>
  );
}
