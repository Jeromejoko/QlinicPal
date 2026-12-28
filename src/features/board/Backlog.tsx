import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { addDays, listFreeSlots, siteToday } from "@/features/appointments/api";
import { titleCaseName } from "@/features/patients/format";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listBacklog, scheduleFollowUp, type Backlog, type BacklogItem } from "./api";
import { TicketCard } from "./Board";
import type { BoardKind } from "./stages";

/**
 * Today's Backlog: what is not for today. Appointments after today; follow-ups to schedule (no day), with a later day or
 * time, or overdue; lab requests of earlier days still to pay. Read again every time Backlog opens.
 */
export function BacklogList({ board, organizationId, siteId, timeZone, has, onChanged }: {
  board: BoardKind; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  onChanged: (text?: string) => void;
}) {
  const { t, locale } = useI18n();
  const [list, setList] = useState<Backlog | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [scheduling, setScheduling] = useState<BacklogItem | null>(null);
  const latest = useRef(0);

  const read = useCallback(async () => {
    const request = ++latest.current;
    try {
      const b = await listBacklog(organizationId, siteId, board);
      if (request === latest.current) { setList(b); setError(null); }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId, board]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
  useEffect(() => { void read(); }, [read]);

  const dayLabel = (d: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const shortDay = (d: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const time = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));

  if (error) return <Alert>{t(error)}</Alert>;
  if (!list) return <p className="text-muted">{t("common.loading")}</p>;
  // Grouped: To schedule, Overdue, then by day.
  const groups = new Map<string, BacklogItem[]>();
  for (const item of list.items) {
    const g = !item.day ? "to_schedule" : item.overdue ? "overdue" : item.day;
    groups.set(g, [...(groups.get(g) ?? []), item]);
  }
  const order = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const mayPlan = has("appointment.manage") || has("visit.close_clinical");

  return (
    <section className="flex flex-col gap-4" data-testid={`backlog-${board}`} aria-label={t(`backlog.title.${board}`)}>
      <h2 className="-mb-2 text-lg font-bold">{t(`backlog.title.${board}`)}</h2>
      <p className="text-sm text-muted">{t(`backlog.help.${board}`)}</p>
      {list.items.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t("backlog.empty")}</p>}
      {order.map((g) => (
        <div key={g} className="flex flex-col gap-2" data-testid={`backlog-group-${g === "to_schedule" || g === "overdue" ? g : "day"}`}>
          <h3 className="text-sm font-semibold text-muted">
            {g === "to_schedule" ? t("backlog.toSchedule") : g === "overdue" ? t("backlog.overdue") : dayLabel(g)} · {groups.get(g)!.length}
          </h3>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {groups.get(g)!.map((item) => {
              const name = titleCaseName(item.patient);
              const f = item.followUp;
              if (item.kind === "lab_order") {
                return (
                  <li key={item.id}>
                    <TicketCard testId="backlog-item" code={item.serviceLabel ?? item.orderNumber ?? ""} name={name}
                      side={item.day ? shortDay(item.day) : null} detail={item.tests.join(", ")} to={`/lab/orders/${item.id}`}
                      labels={item.urgent ? [{ key: "urgent", text: t("labOrder.urgent"), tone: "alert" }] : []}
                      action={{ label: t("backlog.open"), to: `/lab/orders/${item.id}`, testId: "backlog-open", ariaLabel: `${t("backlog.open")} · ${name}` }} />
                  </li>
                );
              }
              return (
                <li key={`${item.kind}-${item.id}`} data-testid="backlog-item"
                  className={`flex flex-col gap-1 rounded-[14px] border border-line bg-surface p-3.5`}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold" title={name}>
                      {has("patient.read") ? <Link to={`/patients/${item.patient.id}`} className="hover:underline">{name}</Link> : name}
                    </span>
                  </span>
                  <span className="truncate text-sm text-muted">
                    {[item.patient.patientNumber, item.startsAt ? time(item.startsAt) : null,
                      item.doctorName ? drName(t, item.doctorName) : null].filter(Boolean).join(" · ")}
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    {f && <Badge tone="neutral">{t(`backlog.when.${f.when}`)}</Badge>}
                    {f?.labResults && <Badge tone={f.labResults === "ready" ? "success" : "warning"} data-testid="lab-results">
                      {t(`followUp.results.${f.labResults}`)}</Badge>}
                  </span>
                  {f?.note && <span className="truncate text-sm text-muted" title={f.note}>{f.note}</span>}
                  <span className="mt-1 flex flex-wrap gap-2">
                    {f && f.when !== "time" && mayPlan && (
                      <Button size="sm" variant="soft" onClick={() => setScheduling(item)} data-testid="backlog-schedule">
                        {t("backlog.schedule")}</Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {scheduling?.followUp && (
        <ScheduleDialog item={scheduling} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
          onClose={() => setScheduling(null)}
          onDone={() => { setScheduling(null); onChanged(t("backlog.scheduled", { name: titleCaseName(scheduling.patient) })); void read(); }} />
      )}
    </section>
  );
}

const rank = (g: string) => (g === "to_schedule" ? 0 : g === "overdue" ? 1 : 2);

/** Schedule a follow-up: a day, and a time with its doctor if wanted (which books the appointment). */
function ScheduleDialog({ item, organizationId, siteId, timeZone, onClose, onDone }: {
  item: BacklogItem; organizationId: string; siteId: string; timeZone: string; onClose: () => void; onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const f = item.followUp!;
  const today = siteToday(timeZone);
  const [day, setDay] = useState(f.dueOn && f.dueOn > today ? f.dueOn : "");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!day || !f.membershipId) return;
    let live = true;
    listFreeSlots(organizationId, siteId, f.membershipId, day).then((s) => { if (live) setSlots(s); }, () => { if (live) setSlots([]); });
    return () => { live = false; };
  }, [day, f.membershipId, organizationId, siteId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!day) return setError("error.INVALID_FOLLOW_UP_DATE");
    setBusy(true);
    try {
      await scheduleFollowUp(organizationId, f, day, at, f.membershipId, key.current);
      onDone();
    } catch (caught) {
      setError(errorMessageKey(caught));
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  }
  const time = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
  const chip = (pressed: boolean) => `min-h-10 rounded-lg border px-3 text-sm font-semibold ${
    pressed ? "border-brand bg-brand text-white" : "border-line-strong bg-surface hover:border-brand"}`;

  return (
    <FlowDialog title={t("backlog.scheduleTitle", { name: titleCaseName(item.patient) })} onClose={onClose} testId="schedule-dialog">
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3">
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("end.date")} type="date" value={day} min={addDays(today, 1)} max={addDays(today, 366)} required
          onChange={(e) => { setDay(e.target.value); setAt(null); setSlots(null); }} data-testid="schedule-day" />
        {f.membershipId && day && (
          <div className="flex flex-col gap-2" role="group" aria-label={t("fin.time")}>
            <span className="text-sm font-semibold">{t("fin.time")}</span>
            {slots === null ? <p className="text-sm text-muted">{t("common.loading")}</p> : (
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={at === null} onClick={() => setAt(null)} className={chip(at === null)}>{t("fin.noTime")}</button>
                {slots.slice(0, 24).map((s) => (
                  <button key={s} type="button" aria-pressed={at === s} onClick={() => setAt(s)} className={chip(at === s)}>{time(s)}</button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" size="sm" disabled={busy} data-testid="schedule-confirm">{t("backlog.scheduleConfirm")}</Button>
        </div>
      </form>
    </FlowDialog>
  );
}
