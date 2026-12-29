import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { addDays, listFreeSlots, siteToday } from "@/features/appointments/api";
import { titleCaseName } from "@/features/patients/format";
import { useClock } from "@/features/today/format";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listBacklog, scheduleFollowUp, type Backlog, type BacklogItem } from "./api";
import { byDayAndTime, dayText, daysBetween, FOLLOW_UP_GROUPS, followUpGroup, groupRows } from "./calm-list";
import { AlertText, CalmRow, RowGroup } from "./CalmList";

type Props = { organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean };

/** One of Today's two lists of what is not for today, read again every time Backlog opens. */
function useBacklog(organizationId: string, siteId: string, board: "consultation" | "follow_up") {
  const [list, setList] = useState<Backlog | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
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
  return { list, error, read };
}

function Section({ board, empty, children }: { board: "consultation" | "follow_up"; empty: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-4" data-testid={`backlog-${board}`} aria-label={t(`backlog.title.${board}`)}>
      <h2 className="-mb-2 text-lg font-bold">{t(`backlog.title.${board}`)}</h2>
      <p className="text-sm text-muted">{t(`backlog.help.${board}`)}</p>
      {empty && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t("backlog.empty")}</p>}
      {children}
    </section>
  );
}

/** Appointments after today, by day. */
export function AppointmentsToCome({ organizationId, siteId, timeZone, has }: Props) {
  const { t, locale } = useI18n();
  const { list, error } = useBacklog(organizationId, siteId, "consultation");
  const clock = useClock(timeZone);
  if (error) return <Alert>{t(error)}</Alert>;
  if (!list) return <p className="text-muted">{t("common.loading")}</p>;
  const today = list.today || siteToday(timeZone);
  const days = [...new Set(list.items.map((i) => i.day ?? ""))].sort();
  return (
    <Section board="consultation" empty={list.items.length === 0}>
      {days.map((d) => {
        const items = list.items.filter((i) => (i.day ?? "") === d);
        return (
          <div key={d} className="flex flex-col gap-2" data-testid="backlog-group-day">
            <h3 className="text-sm font-semibold text-muted">{d && dayText(d, today, locale, "long")} · {items.length}</h3>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((item) => (
                <li key={item.id} data-testid="backlog-item" className="flex flex-col gap-1 rounded-[14px] border border-line bg-surface p-3.5">
                  <span className="truncate font-semibold"><PatientName item={item} link={has("patient.read")} /></span>
                  <span className="truncate text-sm text-muted">
                    {[item.patient.patientNumber, item.startsAt ? clock(item.startsAt) : null,
                      item.doctorName ? drName(t, item.doctorName) : null].filter(Boolean).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </Section>
  );
}

function PatientName({ item, link }: { item: BacklogItem; link: boolean }) {
  const name = titleCaseName(item.patient);
  return link ? <Link to={`/patients/${item.patient.id}`} title={name} className="hover:underline">{name}</Link> : <span title={name}>{name}</span>;
}

/** The server gives at most this many of a list. */
const LIST_LIMIT = 500;

/**
 * Follow-ups to come (docs/feature-specs/calm-lists.md): one line each, in Overdue, This week, Later and No date yet. Every
 * overdue one is shown; a follow-up without a time can be scheduled from its line.
 */
export function FollowUpsToCome({ organizationId, siteId, timeZone, has, onChanged }: Props & { onChanged: (text?: string) => void }) {
  const { t, locale } = useI18n();
  const { list, error, read } = useBacklog(organizationId, siteId, "follow_up");
  const clock = useClock(timeZone);
  const [scheduling, setScheduling] = useState<BacklogItem | null>(null);
  if (error) return <Alert>{t(error)}</Alert>;
  if (!list) return <p className="text-muted">{t("common.loading")}</p>;
  const today = list.today || siteToday(timeZone);
  const mayPlan = has("appointment.manage") || has("visit.close_clinical");
  const groups = groupRows(byDayAndTime(list.items), FOLLOW_UP_GROUPS, (i) => followUpGroup(i.day, today));
  // Two people with the same name are told apart by their patient number.
  const names = list.items.map((i) => ({ id: i.patient.id, name: titleCaseName(i.patient) }));
  const namesake = (item: BacklogItem) => names.some((n) => n.id !== item.patient.id && n.name === titleCaseName(item.patient));

  return (
    <Section board="follow_up" empty={list.items.length === 0}>
      {list.items.length >= LIST_LIMIT && <Alert>{t("backlog.limit", { n: LIST_LIMIT })}</Alert>}
      {groups.length > 0 && (
        <div className="border-t border-line">
          {groups.map(({ group, rows }) => (
            <RowGroup key={group} testId={`backlog-group-${group}`} title={t(`backlog.group.${group}`)} rows={rows}
              open={group === "overdue" || group === "week"} first={group === "overdue" ? rows.length : undefined}
              row={(item) => {
                const f = item.followUp;
                const late = group === "overdue" ? daysBetween(item.day!, today) : 0;
                return (
                  <CalmRow key={`${item.kind}-${item.id}`} testId="backlog-item"
                    name={<PatientName item={item} link={has("patient.read")} />}
                    alert={late > 0 && <AlertText testId="row-late">{t(late === 1 ? "backlog.late.one" : "backlog.late.other", { n: late })}</AlertText>}
                    detail={[namesake(item) ? item.patient.patientNumber : null, f?.note,
                      f?.labResults ? t(`followUp.results.${f.labResults}`) : null].filter(Boolean).join(" · ")}
                    when={item.day ? [dayText(item.day, today, locale), item.startsAt ? clock(item.startsAt) : null].filter(Boolean).join(", ") : null}
                    action={f && !item.startsAt && mayPlan && (
                      <Button size="sm" variant="soft" onClick={() => setScheduling(item)} data-testid="backlog-schedule"
                        aria-label={`${t("backlog.schedule")} · ${titleCaseName(item.patient)}`}>{t("backlog.schedule")}</Button>
                    )} />
                );
              }} />
          ))}
        </div>
      )}
      {scheduling?.followUp && (
        <ScheduleDialog item={scheduling} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
          onClose={() => setScheduling(null)}
          onDone={() => { setScheduling(null); onChanged(t("backlog.scheduled", { name: titleCaseName(scheduling.patient) })); void read(); }} />
      )}
    </Section>
  );
}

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
        <p className="text-sm text-muted" data-testid="schedule-about">
          {[item.patient.patientNumber, f.note, f.doctorName ? drName(t, f.doctorName) : null].filter(Boolean).join(" · ")}</p>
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
