import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { loadSites, type Site } from "@/features/visits/api";
import { listFollowUps } from "@/features/visits/closure";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import {
  addDays, bookUrl, canSeeAppointments, getDayCalendar, listCalendarRange, listSchedules, siteInstant, siteTime, siteToday,
  type CalendarAppointment, type CalendarColumn, type ClinicianSchedule, type DayCalendar, type RangeAppointment,
} from "./api";
import { Legend, MonthGrid, TimeGrid } from "./CalendarGrid";
import { spanRange, weekColumns, type GridColumn, type Span } from "./grid";
import { AppointmentPanel, BookForm } from "./AppointmentPanel";
import { STATUS_TONE } from "./format";
import { listMessagesToSend } from "@/features/messages/api";
import { RemindersToSendView } from "@/features/messages/RemindersToSendView";
import { useI18nArea } from "@/lib/i18n/context";
import { FollowUpsView } from "./FollowUpsView";
import { HoursView } from "./HoursView";
import type { ChosenPatient, ChosenSlot } from "./Pickers";

/** 03.01 / 03.02: the appointment calendar of a site (one day, one column per nurse or doctor) and working hours. */
export function AppointmentsPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const permissions = clinic?.permissions;
  const canSee = canSeeAppointments(permissions);
  const canManage = permissions?.has("appointment.manage") ?? false;
  const [params, setParams] = useSearchParams();
  const asked = params.get("view");
  const view = asked === "hours" ? "hours" : asked === "followups" ? "followups" : asked === "reminders" && canManage ? "reminders" : "day";
  const [followUpCount, setFollowUpCount] = useState<number | null>(null);
  // 11.03 part 3: the count on the reminders tab, for those who send them.
  const [reminderCount, setReminderCount] = useState<number | null>(null);
  const messagesText = useI18nArea("messages");
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const site = sites?.find((s) => s.id === siteId);
  const date = params.get("date") ?? (site ? siteToday(site.timezone) : "");
  const [calendar, setCalendar] = useState<DayCalendar | null>(null);
  // Backlog task 16: the grid's span (day, week, month), the person shown in the week, and the appointments in range.
  const askedSpan = params.get("span");
  const span: Span = askedSpan === "week" || askedSpan === "month" ? askedSpan : "day";
  const opsText = useI18nArea("ops");
  const [range, setRange] = useState<RangeAppointment[] | null>(null);
  const [people, setPeople] = useState<ClinicianSchedule[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [booking, setBooking] = useState<ChosenSlot | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<{ key: TranslationKey; queue?: boolean } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !canSee) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, canSee]);

  // The count on the follow-ups tab (03.11).
  useEffect(() => {
    if (!organizationId || !siteId) return;
    let live = true;
    listFollowUps(organizationId, siteId).then((list) => { if (live) setFollowUpCount(list.length); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, siteId]);
  useEffect(() => {
    if (!organizationId || !siteId || !canManage) return;
    let live = true;
    listMessagesToSend(organizationId, siteId).then((r) => { if (live) setReminderCount(r.due.length); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, siteId, canManage]);

  const askedWho = params.get("who");
  const who = people.find((p) => p.membershipId === askedWho)?.membershipId
    ?? people.find((p) => (p.schedule?.blocks.length ?? 0) > 0)?.membershipId ?? people[0]?.membershipId ?? null;

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId || !date) return;
    const { from, to } = spanRange(span, date);
    const request = ++latest.current;
    try {
      const [day, schedules, inRange] = await Promise.all([getDayCalendar(organizationId, siteId, date), listSchedules(organizationId, siteId),
        listCalendarRange(organizationId, siteId, from, to, null)]);
      if (request !== latest.current) return;
      setCalendar(day);
      setPeople(schedules);
      setRange(inRange);
      setError(null);
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId, date, span]);

  useEffect(() => {
    if (view !== "day") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh, view]);

  if (clinic && !canSee) return <Navigate to="/today" replace />;
  const { monday, monthFirst } = spanRange(span, date || "2000-01-01");
  const go = (next: Record<string, string>) => {
    setSelected(null);
    setBooking(null);
    setNotice(null);
    setParams({ ...Object.fromEntries(params), ...next });
  };
  const changed = (key: TranslationKey) => {
    setSelected(null);
    setBooking(null);
    setNotice({ key });
    void refresh();
  };
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const longDay = new Intl.DateTimeFormat(fmt, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const appointment = range?.find((a) => a.id === selected) ?? calendar?.appointments.find((a) => a.id === selected) ?? null;
  const step = (n: number) => (span === "week" ? addDays(date, 7 * n)
    : span === "month" ? new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10)
    : addDays(date, n));
  const shortDay = new Intl.DateTimeFormat(fmt, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const monthName = new Intl.DateTimeFormat(fmt, { month: "long", year: "numeric", timeZone: "UTC" });
  const heading = !date ? "" : span === "week" && opsText ? t("cal.weekOf", { date: longDay.format(new Date(`${monday}T00:00:00Z`)) })
    : span === "month" ? monthName.format(new Date(`${date.slice(0, 7)}-01T00:00:00Z`))
    : longDay.format(new Date(`${date}T00:00:00Z`));
  const book = (c: GridColumn, startsAt: string) => {
    setSelected(null);
    setNotice(null);
    setBooking({ membershipId: c.membershipId, clinicianName: c.clinicianName, startsAt });
  };
  const dayColumns: GridColumn[] = (calendar?.columns ?? []).map((c) => ({ key: c.membershipId, label: c.name,
    sub: c.off ? t("calendar.off", { reason: t(`offReason.${c.off}`) }) : c.roles.map((r) => t(`role.${r}` as TranslationKey)).join(", "),
    date, membershipId: c.membershipId, clinicianName: c.name, blocks: c.off ? [] : c.blocks, slotMinutes: c.slotMinutes ?? 20,
    free: c.free }));
  const person = people.find((p) => p.membershipId === who);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-[26px] font-bold">{t("calendar.title")}</h1>
        <div className="flex flex-wrap items-end gap-3">
        {canManage && <Link to={bookUrl()} className={buttonClass()}>{t("book.button")}</Link>}
        {sites && sites.length > 1 && (
          <div className="w-64">
            <SelectField label={t("checkin.site")} value={siteId}
              onChange={(e) => { setSiteId(e.target.value); if (organizationId) rememberSite(organizationId, e.target.value); go({}); }}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
        </div>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-line">
        {(canManage && messagesText ? ["day", "followups", "reminders", "hours"] as const : ["day", "followups", "hours"] as const).map((v) => (
          <button key={v} type="button" aria-current={view === v ? "page" : undefined} onClick={() => go({ view: v })}
            className={`-mb-px min-h-11 border-b-2 px-3 text-[15px] font-semibold ${view === v ? "border-brand text-brand-hover" : "border-transparent text-muted hover:text-ink"}`}>
            {t(v === "day" ? "calendar.tabDay" : v === "hours" ? "calendar.tabHours" : v === "reminders" ? "send.tab" : "calendar.tabFollowUps")}
            {v === "followups" && followUpCount !== null && followUpCount > 0 && (
              <span className="ml-1.5 rounded-full bg-line-soft px-2 py-0.5 text-[13px]">{followUpCount}</span>
            )}
            {v === "reminders" && reminderCount !== null && reminderCount > 0 && (
              <span className="ml-1.5 rounded-full bg-line-soft px-2 py-0.5 text-[13px]">{reminderCount}</span>
            )}
          </button>
        ))}
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {!site && !error && <p className="text-muted">{t("common.loading")}</p>}

      {site && organizationId && view === "hours" && (
        <HoursView organizationId={organizationId} facilityId={site.id} timezone={site.timezone} canManage={canManage} />
      )}

      {site && organizationId && view === "reminders" && (
        <RemindersToSendView organizationId={organizationId} facilityId={site.id} onCount={setReminderCount} />
      )}

      {site && organizationId && view === "followups" && (
        <FollowUpsView organizationId={organizationId} facilityId={site.id} timezone={site.timezone} canBook={canManage}
          canClose={canManage || (permissions?.has("visit.close_clinical") ?? false)} onCount={setFollowUpCount} />
      )}

      {site && organizationId && view === "day" && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <Button variant="secondary" onClick={() => go({ date: step(-1) })} aria-label={t("calendar.previous")}>‹</Button>
            <Button variant="secondary" onClick={() => go({ date: siteToday(site.timezone) })}>{t("calendar.today")}</Button>
            <Button variant="secondary" onClick={() => go({ date: step(1) })} aria-label={t("calendar.next")}>›</Button>
            <div className="w-44">
              <TextField label={t("calendar.date")} type="date" value={date} onChange={(e) => e.target.value && go({ date: e.target.value })} />
            </div>
            <h2 className="hidden pb-2 text-lg font-bold first-letter:uppercase md:block" data-testid="calendar-heading">{heading}</h2>
            <h2 className="pb-2 text-lg font-bold first-letter:uppercase md:hidden" data-testid="calendar-day">
              {longDay.format(new Date(`${date}T00:00:00Z`))}
            </h2>
          </div>
          {/* Backlog task 16: day, week and month grids on larger screens; phones keep the list below. */}
          {opsText && (
            <div className="hidden flex-wrap items-end gap-3 md:flex">
              <div className="flex gap-1" role="group" aria-label={t("cal.span")}>
                {(["day", "week", "month"] as const).map((s) => (
                  <Button key={s} size="sm" variant={span === s ? "primary" : "secondary"} aria-pressed={span === s}
                    onClick={() => go({ span: s })}>{t(`cal.${s}`)}</Button>
                ))}
              </div>
              {span === "week" && people.length > 0 && (
                <div className="w-64">
                  <SelectField label={t("cal.who")} value={who ?? ""} onChange={(e) => go({ who: e.target.value })}>
                    {people.map((p) => <option key={p.membershipId} value={p.membershipId}>{p.name}</option>)}
                  </SelectField>
                </div>
              )}
            </div>
          )}
          {notice && (
            <Alert tone="info">
              {t(notice.key)}{notice.queue && <> {" "}<Link to="/visits" className="font-semibold underline">{t("visit.openQueue")}</Link></>}
            </Alert>
          )}
          {appointment && (
            <AppointmentPanel key={`${appointment.id}-${appointment.rowVersion}`} organizationId={organizationId}
              timezone={site.timezone} appointment={appointment} clinicians={people} canManage={canManage}
              canCheckIn={permissions?.has("visit.checkin") ?? false} canOpenRecord={permissions?.has("patient.read") ?? false}
              onChanged={changed} onClose={() => setSelected(null)}
              onArrived={() => { changed("appt.checkedIn"); setNotice({ key: "appt.checkedIn", queue: true }); }} />
          )}
          {booking && (
            <Card className="flex flex-col gap-4 p-5">
              <h2 className="text-xl font-bold">{t("book.title")}</h2>
              <BookForm organizationId={organizationId} facilityId={site.id} timezone={site.timezone} clinicians={people} slot={booking}
                onDone={() => changed("book.done")} onCancel={() => setBooking(null)} />
            </Card>
          )}
          {!calendar && <p className="text-muted">{t("common.loading")}</p>}
          {calendar && !calendar.hasSchedules && (
            <Alert tone="info">
              {t("calendar.noHours")}{canManage && <> {" "}
                <button type="button" className="inline-flex min-h-11 items-center font-semibold underline" onClick={() => go({ view: "hours" })}>{t("calendar.setHours")}</button></>}
            </Alert>
          )}
          {opsText && range && calendar?.hasSchedules && (
            <div className="hidden flex-col gap-3 md:flex" data-testid="calendar-grids">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Legend />
                {canManage && span !== "month" && <p className="text-[13px] text-muted">{t("cal.dragHint")}</p>}
              </div>
              {span === "day" && (calendar.columns.length === 0
                ? <p className="text-muted">{t("calendar.nobodyToday")}</p>
                : <TimeGrid organizationId={organizationId} timezone={site.timezone} columns={dayColumns} appointments={range}
                    canManage={canManage} selected={selected} onSelect={(id) => { setBooking(null); setNotice(null); setSelected(id); }}
                    onBook={book} onMoved={() => changed("cal.moved")} />)}
              {span === "week" && (person
                ? <TimeGrid organizationId={organizationId} timezone={site.timezone} appointments={range} canManage={canManage}
                    columns={weekColumns(monday, person, range, site.timezone, new Date(),
                      (d) => shortDay.format(new Date(`${d}T00:00:00Z`)), (d, m) => siteInstant(d, m, site.timezone))}
                    selected={selected} onSelect={(id) => { setBooking(null); setNotice(null); setSelected(id); }}
                    onBook={book} onMoved={() => changed("cal.moved")} />
                : <p className="text-muted">{t("cal.nobody")}</p>)}
              {span === "month" && (
                <MonthGrid first={monthFirst} month={date.slice(0, 7)} timezone={site.timezone} today={siteToday(site.timezone)}
                  appointments={range} onOpen={(d) => go({ span: "day", date: d })} />
              )}
            </div>
          )}
          {calendar && calendar.hasSchedules && calendar.columns.length === 0 && <p className="text-muted md:hidden">{t("calendar.nobodyToday")}</p>}
          {calendar && calendar.columns.length > 0 && (
            <div className={`flex gap-4 overflow-x-auto pb-2 ${opsText ? "md:hidden" : ""}`}>
              {calendar.columns.map((c) => (
                <Column key={c.membershipId} column={c} timezone={calendar.timezone} canBook={canManage}
                  appointments={calendar.appointments.filter((a) => a.membershipId === c.membershipId)}
                  selected={selected}
                  onSelect={(id) => { setBooking(null); setNotice(null); setSelected(id); }}
                  onBook={(startsAt) => { setSelected(null); setNotice(null); setBooking({ membershipId: c.membershipId, clinicianName: c.name, startsAt }); }} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Column({ column, appointments, timezone, canBook, selected, onSelect, onBook }: {
  column: CalendarColumn; appointments: CalendarAppointment[]; timezone: string; canBook: boolean; selected: string | null;
  onSelect: (id: string) => void; onBook: (startsAt: string) => void;
}) {
  const { t } = useI18n();
  const items = [
    ...appointments.map((a) => ({ at: a.startsAt, a })),
    ...(canBook ? column.free.map((f) => ({ at: f, a: null })) : []),
  ].sort((x, y) => x.at.localeCompare(y.at));
  return (
    <Card className="flex w-72 shrink-0 flex-col gap-3 p-4" data-testid="calendar-column" aria-label={column.name}>
      <div>
        <h3 className="font-bold">{column.name}</h3>
        <p className="text-[13px] text-muted">
          {column.roles.map((r) => t(`role.${r}` as TranslationKey)).join(", ")}
          {column.blocks.length > 0 && <> · {column.blocks.map((b) => `${b.start}–${b.end}`).join(", ")}</>}
          {column.slotMinutes && column.blocks.length > 0 && <> · {t("hours.minutes", { n: column.slotMinutes })}</>}
        </p>
      </div>
      {column.off && <Badge tone="danger">{t("calendar.off", { reason: t(`offReason.${column.off}`) })}</Badge>}
      {items.length === 0 && !column.off && <p className="text-sm text-muted">{t("calendar.full")}</p>}
      <ul className="flex flex-col gap-1.5">
        {items.map(({ at, a }) => (
          <li key={a ? a.id : `free-${at}`}>
            {a ? (
              <button type="button" onClick={() => onSelect(a.id)} aria-pressed={selected === a.id} data-testid="calendar-appointment"
                className={`flex w-full flex-col rounded-lg border px-3 py-2 text-left ${selected === a.id ? "border-brand bg-brand-soft" : "border-line hover:border-brand"} ${a.status === "no_show" ? "opacity-70" : ""}`}>
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold tabular-nums">{siteTime(a.startsAt, timezone)}</span>
                  <Badge tone={STATUS_TONE[a.status]}>{t(`apptStatus.${a.status}`)}</Badge>
                </span>
                <span className="font-semibold">{a.patient.familyName.toUpperCase()} {a.patient.givenNames}</span>
                <span className="text-[13px] text-muted">{t(`visitType.${a.type}`)}{a.note && ` · ${a.note}`}</span>
                {a.status === "booked" && !a.fits && <span className="text-[13px] font-semibold text-danger">{t("calendar.outside")}</span>}
              </button>
            ) : (
              <button type="button" onClick={() => onBook(at)} aria-label={t("calendar.bookAt", { time: siteTime(at, timezone), name: column.name })}
                className="flex min-h-10 w-full items-center gap-3 rounded-lg border border-dashed border-line-strong px-3 text-left text-muted hover:border-brand hover:text-brand-hover">
                <span className="font-semibold tabular-nums">{siteTime(at, timezone)}</span>
                <span className="text-sm">{t("calendar.free")}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** 03.03 from a patient's record: choose the person, day and time. Route /appointments/book?patient=…&name=…&number=… */
export function BookPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const patient: ChosenPatient | undefined = params.get("patient")
    ? { id: params.get("patient")!, name: params.get("name") ?? "", patientNumber: params.get("number") ?? "" } : undefined;
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [people, setPeople] = useState<ClinicianSchedule[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const site = sites?.find((s) => s.id === siteId);
  const allowed = clinic?.permissions.has("appointment.manage") ?? false;

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  useEffect(() => {
    if (!organizationId || !siteId) return;
    listSchedules(organizationId, siteId).then(setPeople, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);

  if (clinic && !allowed) return <Navigate to="/appointments" replace />;
  const back = patient ? `/patients/${patient.id}` : "/appointments";
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link to={back} className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline">← {t("profile.back")}</Link>
      <h1 className="text-[26px] font-bold">{t("book.title")}</h1>
      {error && <Alert>{t(error)}</Alert>}
      {sites && sites.length > 1 && (
        <div className="max-w-xs">
          <SelectField label={t("checkin.site")} value={siteId}
            onChange={(e) => { setPeople(null); setSiteId(e.target.value); if (organizationId) rememberSite(organizationId, e.target.value); }}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      {(!site || !people) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {site && people && organizationId && (
        <Card className="flex flex-col gap-4 p-5">
          <BookForm key={site.id} organizationId={organizationId} facilityId={site.id} timezone={site.timezone} clinicians={people}
            patient={patient}
            onDone={(startsAt) => navigate(`/appointments?date=${siteToday(site.timezone, new Date(startsAt))}`)}
            onCancel={() => navigate(back)} />
        </Card>
      )}
    </div>
  );
}
