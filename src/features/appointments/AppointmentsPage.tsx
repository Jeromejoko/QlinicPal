import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { loadSites, type Site } from "@/features/visits/api";
import { mayArrive } from "@/features/visits/board";
import { listFollowUps } from "@/features/visits/closure";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import {
  addDays, bookUrl, canSeeAppointments, getDayCalendar, listCalendarRange, listSchedules, siteDate, siteInstant, siteTime, siteToday,
  type CalendarAppointment, type CalendarColumn, type CalendarRange, type ClinicianSchedule, type DayCalendar, type WalkIn,
} from "./api";
import { MonthGrid, PeopleLegend, TimeGrid } from "./CalendarGrid";
import { MonthPicker, PopoverPanel } from "./Popover";
import { PageHeader } from "@/components/ui/PageHeader";
import { buttonClass } from "@/components/ui/styles";
import { usePopover } from "./use-popover";
import { closedOn, openingOn, spanRange, walkInLook, weekColumns, type GridColumn, type Span } from "./grid";
import { ALL, pickWho, storedWho, storeWho } from "./who";
import { AppointmentPanel, BookForm } from "./AppointmentPanel";
import { STATUS_TONE } from "./format";
import { listMessagesToSend } from "@/features/messages/api";
import { RemindersToSendView } from "@/features/messages/RemindersToSendView";
import { useI18nArea } from "@/lib/i18n/context";
import { FollowUpsView } from "./FollowUpsView";
import { AppointmentSearch } from "./AppointmentSearch";
import type { ChosenPatient, ChosenSlot } from "./Pickers";

/**
 * 03.01 / 03.02: the appointment calendar of a site. Appointments v2: one "Doctor or nurse" picker shared by Day, Week and
 * Month (everybody or one person), walk-ins on the calendar, hours from the site's opening hours. Working hours are set
 * on each person's Staff page and opening hours in Settings.
 */
export function AppointmentsPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const permissions = clinic?.permissions;
  const canSee = canSeeAppointments(permissions);
  const canManage = permissions?.has("appointment.manage") ?? false;
  const [params, setParams] = useSearchParams();
  const asked = params.get("view");
  const view = asked === "followups" ? "followups" : asked === "reminders" && canManage ? "reminders" : "day";
  const [followUpCount, setFollowUpCount] = useState<number | null>(null);
  // 11.03 part 3: the count on the reminders tab, for those who send them.
  const [reminderCount, setReminderCount] = useState<number | null>(null);
  // Reception flow C: the reminders tab is for clinics that send by hand; hidden once sending is automatic.
  const [autoSend, setAutoSend] = useState(true);
  const showReminders = canManage && !autoSend;
  const messagesText = useI18nArea("messages");
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const site = sites?.find((s) => s.id === siteId);
  const date = params.get("date") ?? (site ? siteToday(site.timezone) : "");
  const [calendar, setCalendar] = useState<DayCalendar | null>(null);
  // Backlog task 16: the grid's span (day, week, month) and what is in range.
  const askedSpan = params.get("span");
  const span: Span = askedSpan === "week" || askedSpan === "month" ? askedSpan : "day";
  const opsText = useI18nArea("ops");
  const [range, setRange] = useState<CalendarRange | null>(null);
  const [people, setPeople] = useState<ClinicianSchedule[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [booking, setBooking] = useState<ChosenSlot | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<{ key: TranslationKey; queue?: boolean } | null>(null);
  const { open: dateOpen, setOpen: setDateOpen, button: dateButton, panel: datePanel, close: closeDate } = usePopover();
  const { open: offOpen, setOpen: setOffOpen, button: offButton, panel: offPanel } = usePopover();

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
    listMessagesToSend(organizationId, siteId).then((r) => {
      if (live) { setReminderCount(r.due.length); setAutoSend(r.autoSend); }
    }, () => undefined);
    return () => { live = false; };
  }, [organizationId, siteId, canManage]);

  // Reloads the calendar; bumped after a booking, a move or a change.
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (view !== "day" || !organizationId || !siteId || !date) return;
    const { from, to } = spanRange(span, date);
    let live = true;
    Promise.all([getDayCalendar(organizationId, siteId, date), listSchedules(organizationId, siteId),
      listCalendarRange(organizationId, siteId, from, to, null)]).then(([day, schedules, inRange]) => {
      if (!live) return;
      setCalendar(day);
      setPeople(schedules);
      setRange(inRange);
      setError(null);
    }, (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, siteId, date, span, view, reload]);
  const refresh = () => setReload((n) => n + 1);

  // Appointments v2: whose calendar. People without working hours cannot be booked and are not offered.
  const bookable = people.filter((p) => (p.schedule?.blocks.length ?? 0) > 0);
  const notBookable = people.filter((p) => (p.schedule?.blocks.length ?? 0) === 0);
  const who = pickWho({ asked: params.get("who"), stored: organizationId ? storedWho(organizationId) : null,
    bookable: bookable.map((p) => p.membershipId), mine: clinic?.membershipId ?? null });

  if (clinic && !canSee) return <Navigate to="/today" replace />;
  // Working hours moved to each person's Staff page: old links land there.
  if (asked === "hours") return <Navigate to="/staff" replace />;
  const { monday, monthFirst } = spanRange(span, date || "2000-01-01");
  const go = (next: Record<string, string>) => {
    setSelected(null);
    setBooking(null);
    setNotice(null);
    setParams({ ...Object.fromEntries(params), ...next });
  };
  const choose = (next: string) => {
    if (organizationId) storeWho(organizationId, next);
    go({ who: next });
  };
  const changed = (key: TranslationKey) => {
    setSelected(null);
    setBooking(null);
    setNotice({ key });
    refresh();
  };
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const longDay = new Intl.DateTimeFormat(fmt, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const appointment = range?.appointments.find((a) => a.id === selected) ?? calendar?.appointments.find((a) => a.id === selected) ?? null;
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
  const opening = range?.openingHours ?? null;
  const isAll = who === ALL;
  const appointmentsShown = (range?.appointments ?? []).filter((a) => isAll || a.membershipId === who);
  const walkInsShown = (range?.walkIns ?? []).filter((w) => isAll || w.membershipId === who);
  const roleText = (roles: string[]) => roles.map((r) => t(`role.${r}` as TranslationKey)).join(", ");
  const toColumn = (c: CalendarColumn): GridColumn => ({ key: c.membershipId, label: c.name,
    sub: c.off ? t("calendar.off", { reason: t(`offReason.${c.off}`) }) : roleText(c.roles),
    date, membershipId: c.membershipId, clinicianName: c.name, blocks: c.off ? [] : c.blocks, slotMinutes: c.slotMinutes ?? 20,
    free: c.free, closed: closedOn(opening, date) });
  // Day: everybody who works that day or has someone booked, plus people with a walk-in, plus walk-ins nobody has yet.
  const timezone = site?.timezone ?? "UTC";
  const todayWalkIns = walkInsShown.filter((w) => siteDate(w.checkedInAt, timezone) === date);
  const dayPeople = (calendar?.columns ?? []).filter((c) => isAll || c.membershipId === who);
  const known = dayPeople.map(toColumn);
  const extra: GridColumn[] = people.filter((p) => !dayPeople.some((c) => c.membershipId === p.membershipId)
      && (who === p.membershipId || todayWalkIns.some((w) => w.membershipId === p.membershipId)))
      .map((p) => ({ key: p.membershipId, label: p.name, sub: opsText ? t("cal.notWorking") : roleText(p.roles), date,
        membershipId: p.membershipId, clinicianName: p.name, blocks: [], slotMinutes: p.schedule?.slotMinutes ?? 20, free: [],
        closed: closedOn(opening, date) }));
  const openToday = openingOn(opening, date);
  const unassigned: GridColumn[] = isAll && todayWalkIns.some((w) => w.membershipId === null)
      ? [{ key: "walk-ins", label: t("cal.walkIns"), date, membershipId: "", clinicianName: "", match: "unassigned" as const,
          blocks: openToday ? [openToday] : [], slotMinutes: 20, free: [], closed: closedOn(opening, date) }] : [];
  const dayColumns = [...known, ...extra, ...unassigned];
  const person = people.find((p) => p.membershipId === who);
  const dayLabel = (d: string) => shortDay.format(new Date(`${d}T00:00:00Z`));
  const weekAll: GridColumn[] = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(monday, i);
    const open = openingOn(opening, d);
    return { key: d, label: dayLabel(d), date: d, membershipId: "", clinicianName: "", match: "everyone" as const,
      blocks: open ? [open] : [], slotMinutes: 20, free: [], closed: closedOn(opening, d) };
  });
  // Colours follow the person: people who can be booked first, in the site's list order, then the others.
  const colourOrder = [...bookable, ...notBookable].map((p) => p.membershipId);
  const legendPeople = people.filter((p) => (p.schedule?.blocks.length ?? 0) > 0
    || appointmentsShown.some((a) => a.membershipId === p.membershipId) || walkInsShown.some((w) => w.membershipId === p.membershipId));
  const select = (id: string) => { setBooking(null); setNotice(null); setSelected(id); };
  const arrow = (n: -1 | 1) => (opsText ? t(`cal.${n < 0 ? "prev" : "next"}.${span}` as TranslationKey)
    : t(n < 0 ? "calendar.previous" : "calendar.next"));
  const phoneColumns = (calendar?.columns ?? []).filter((c) => isAll || c.membershipId === who);

  const today = site ? siteToday(site.timezone) : "";
  const showDay = view === "day" && !!site;
  // 03.02 calendar redesign: one header row, low-weight controls with hairline borders.
  const quiet = "flex min-h-9 items-center justify-center px-3 text-[14px] font-semibold text-ink hover:bg-line-soft";
  const bare = "min-h-9 cursor-pointer rounded-[10px] text-[14px] font-semibold text-muted hover:text-ink";
  const arrowButton = "flex size-9 items-center justify-center text-lg text-ink hover:bg-line-soft";
  const tabs = showReminders && messagesText ? ["day", "followups", "reminders"] as const : ["day", "followups"] as const;

  return (
    <div className="flex flex-col gap-3">
      {/* UAT-38, 39: line 1 the date, search and + New (never on a line of its own on a laptop); line 2 the arrows,
          Day / Week / Month, whose calendar, the site and one "not bookable" tag. */}
      <PageHeader title={t("calendar.title")} className="relative" heading={showDay && date ? (
          <div className="relative min-w-0" data-testid="calendar-header">
            <button ref={dateButton} type="button" aria-haspopup="dialog" aria-expanded={dateOpen}
              title={opsText ? t("cal.pickDate") : undefined} onClick={() => setDateOpen(!dateOpen)}
              className="flex min-h-10 max-w-full items-center gap-1 rounded-[10px] px-1 text-left text-[22px] font-bold leading-tight hover:bg-line-soft"
              data-testid="date-title">
              <span className="hidden truncate first-letter:uppercase md:block" data-testid="calendar-heading">{heading}</span>
              <span className="truncate first-letter:uppercase md:hidden" data-testid="calendar-day">{longDay.format(new Date(`${date}T00:00:00Z`))}</span>
              <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-muted" />
            </button>
            {dateOpen && (
              <PopoverPanel panel={datePanel} label={opsText ? t("cal.pickDate") : t("calendar.date")} className="left-0">
                <MonthPicker value={date} today={today} locale={locale}
                  prevLabel={opsText ? t("cal.prev.month") : t("calendar.previous")} nextLabel={opsText ? t("cal.next.month") : t("calendar.next")}
                  onPick={(d) => { closeDate(); go({ date: d }); }} />
              </PopoverPanel>
            )}
          </div>
        ) : <p aria-hidden="true" className="px-1 text-[22px] font-bold" data-testid="calendar-header">{t("calendar.title")}</p>}
        action={(organizationId && opsText) || canManage ? (
          <>
            {organizationId && opsText && <AppointmentSearch organizationId={organizationId} canManage={canManage} />}
            {canManage && (
              <Link to={bookUrl()} aria-label={opsText ? t("cal.newLabel") : t("book.button")} className={`${buttonClass("primary", "md")} gap-1`}>
                <span aria-hidden="true">＋</span>{opsText ? t("cal.new") : t("book.button")}
              </Link>
            )}
          </>
        ) : null}>
        {(showDay || (sites && sites.length > 1)) && (
          <>
            {showDay && (
              <div className="flex items-center overflow-hidden rounded-full border border-line bg-surface">
                <button type="button" className={arrowButton} onClick={() => go({ date: step(-1) })} aria-label={arrow(-1)} title={arrow(-1)}>‹</button>
                <button type="button" className={quiet} onClick={() => go({ date: today })}>{t("calendar.today")}</button>
                <button type="button" className={arrowButton} onClick={() => go({ date: step(1) })} aria-label={arrow(1)} title={arrow(1)}>›</button>
              </div>
            )}
            {showDay && opsText && people.length > 0 && (
              <div className="hidden rounded-full bg-line-soft p-1 md:flex" role="group" aria-label={t("cal.span")}>
                {(["day", "week", "month"] as const).map((sp) => (
                  <button key={sp} type="button" aria-pressed={span === sp} onClick={() => go({ span: sp })}
                    className={`min-h-8 rounded-full px-3.5 text-[14px] font-semibold ${span === sp ? "bg-brand text-white" : "text-muted hover:text-ink"}`}>
                    {t(`cal.${sp}`)}
                  </button>
                ))}
              </div>
            )}
            {showDay && opsText && people.length > 0 && (
              <select aria-label={t("cal.who")} value={who} onChange={(e) => choose(e.target.value)} data-testid="who-picker" className={`${bare} max-w-56 truncate`}>
                <option value={ALL}>{t("cal.allDoctors")}</option>
                {people.map((p) => {
                  const off = (p.schedule?.blocks.length ?? 0) === 0;
                  return <option key={p.membershipId} value={p.membershipId} disabled={off}>
                    {off ? `${p.name} (${t("cal.notBookable")})` : p.name}</option>;
                })}
              </select>
            )}
            {sites && sites.length > 1 && (
              <select aria-label={t("checkin.site")} value={siteId} className={bare}
                onChange={(e) => { setSiteId(e.target.value); if (organizationId) rememberSite(organizationId, e.target.value); go({}); }}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
            {showDay && opsText && notBookable.length > 0 && (
              // UAT-39: one tag for everyone who cannot be booked; a click lists who and why.
              <div className="relative">
                <button ref={offButton} type="button" aria-haspopup="dialog" aria-expanded={offOpen} onClick={() => setOffOpen(!offOpen)}
                  data-testid="not-bookable-tag"
                  className="inline-flex min-h-9 items-center gap-1 rounded-full bg-warning-soft px-3 text-[13px] font-semibold text-warning hover:underline">
                  <span aria-hidden="true">⚠</span>{t("cal.notBookableCount", { n: notBookable.length })}
                </button>
                {offOpen && (
                  <PopoverPanel panel={offPanel} label={t("cal.notBookableCount", { n: notBookable.length })} className="left-0 w-72 max-w-[85vw] sm:right-0 sm:left-auto">
                    <p className="text-[14px] text-muted">{t("cal.notBookableWhy")}</p>
                    <ul className="mt-2 flex flex-col" data-testid="not-bookable">
                      {notBookable.map((p) => (
                        <li key={p.membershipId}>
                          <Link to={`/staff/${p.membershipId}`} aria-label={t("cal.notBookableOne", { name: p.name })}
                            className="flex min-h-10 items-center font-semibold text-ink underline-offset-2 hover:underline">{p.name}</Link>
                        </li>
                      ))}
                    </ul>
                  </PopoverPanel>
                )}
              </div>
            )}
          </>
        )}
      </PageHeader>

      <div className="flex">
        <div className="flex flex-wrap rounded-full bg-line-soft p-1" data-testid="calendar-tabs">
          {tabs.map((v) => (
            <button key={v} type="button" aria-current={view === v ? "page" : undefined} onClick={() => go({ view: v })}
              className={`flex min-h-8 items-center rounded-full px-3 text-[13px] font-semibold ${view === v ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}>
              {t(v === "day" ? "calendar.tabDay" : v === "reminders" ? "send.tab" : "calendar.tabFollowUps")}
              {v === "followups" && followUpCount !== null && followUpCount > 0 && (
                <span className="ml-1.5 rounded-full bg-brand-soft px-1.5 text-[12px]">{followUpCount}</span>
              )}
              {v === "reminders" && reminderCount !== null && reminderCount > 0 && (
                <span className="ml-1.5 rounded-full bg-brand-soft px-1.5 text-[12px]">{reminderCount}</span>
              )}
            </button>
          ))}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {!site && !error && <p className="text-muted">{t("common.loading")}</p>}

      {site && organizationId && view === "reminders" && showReminders && (
        <RemindersToSendView organizationId={organizationId} facilityId={site.id} onCount={setReminderCount} />
      )}

      {site && organizationId && view === "followups" && (
        <FollowUpsView organizationId={organizationId} facilityId={site.id} timezone={site.timezone} canBook={canManage}
          canClose={canManage || (permissions?.has("visit.close_clinical") ?? false)} onCount={setFollowUpCount} />
      )}

      {site && organizationId && view === "day" && (
        <>
          {notice && (
            <Alert tone="info">
              {t(notice.key)}{notice.queue && <> {" "}<Link to="/visits" className="font-semibold underline">{t("visit.openQueue")}</Link></>}
            </Alert>
          )}
          {appointment && (
            <AppointmentPanel key={`${appointment.id}-${appointment.rowVersion}`} organizationId={organizationId}
              timezone={site.timezone} appointment={appointment} clinicians={people} canManage={canManage}
              canArrive={mayArrive((k) => permissions?.has(k) ?? false)} canOpenRecord={permissions?.has("patient.read") ?? false}
              onChanged={changed} onClose={() => setSelected(null)} />
          )}
          {booking && (
            <div className="flex flex-col gap-4 rounded-card border border-line bg-surface p-5 shadow-sm">
              <h2 className="text-xl font-bold">{t("book.title")}</h2>
              <BookForm organizationId={organizationId} facilityId={site.id} timezone={site.timezone} clinicians={people} slot={booking}
                onDone={() => changed("book.done")} onCancel={() => setBooking(null)} />
            </div>
          )}
          {!calendar && <p className="text-muted">{t("common.loading")}</p>}
          {calendar && !calendar.hasSchedules && (
            <Alert tone="info">
              {t("calendar.noHours")}{canManage && <> {" "}
                <Link to="/staff" className="inline-flex min-h-11 items-center font-semibold underline">{t("calendar.setHours")}</Link></>}
            </Alert>
          )}
          {opsText && range && (calendar?.hasSchedules || range.walkIns.length > 0) && (
            <div className="hidden flex-col gap-3 md:flex" data-testid="calendar-grids">
              {span === "week" && isAll && <PeopleLegend order={colourOrder}
                people={legendPeople.map((p) => ({ membershipId: p.membershipId, name: p.name }))} />}
              {span === "day" && (dayColumns.length === 0
                ? <p className="text-muted">{closedOn(opening, date) ? t("cal.closed") : t("calendar.nobodyToday")}</p>
                : <TimeGrid organizationId={organizationId} timezone={site.timezone} columns={dayColumns} appointments={appointmentsShown}
                    walkIns={walkInsShown} opening={opening} canManage={canManage} selected={selected} onSelect={select}
                    onBook={book} onMoved={() => changed("cal.moved")} />)}
              {span === "week" && (isAll
                ? <TimeGrid organizationId={organizationId} timezone={site.timezone} columns={weekAll} appointments={appointmentsShown}
                    walkIns={walkInsShown} opening={opening} canManage={false} colourOrder={colourOrder} selected={selected}
                    onSelect={select} onBook={book} onMoved={() => changed("cal.moved")} />
                : person && <TimeGrid organizationId={organizationId} timezone={site.timezone} appointments={appointmentsShown}
                    walkIns={walkInsShown} opening={opening} canManage={canManage}
                    columns={weekColumns(monday, person, range.appointments, site.timezone, new Date(), dayLabel,
                      (d, m) => siteInstant(d, m, site.timezone)).map((c) => ({ ...c, closed: closedOn(opening, c.date) }))}
                    selected={selected} onSelect={select} onBook={book} onMoved={() => changed("cal.moved")} />)}
              {span === "month" && (
                <MonthGrid first={monthFirst} month={date.slice(0, 7)} timezone={site.timezone} today={siteToday(site.timezone)}
                  appointments={appointmentsShown} walkIns={walkInsShown} opening={opening} onOpen={(d) => go({ span: "day", date: d })} />
              )}
            </div>
          )}
          {calendar && calendar.hasSchedules && phoneColumns.length === 0 && <p className="text-muted md:hidden">{t("calendar.nobodyToday")}</p>}
          {calendar && phoneColumns.length > 0 && (
            // Phones: one person per screen; swipe for the next.
            <div className={`-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2 ${opsText ? "md:hidden" : ""}`}>
              {phoneColumns.map((c) => (
                <Column key={c.membershipId} column={c} timezone={calendar.timezone} canBook={canManage}
                  appointments={calendar.appointments.filter((a) => a.membershipId === c.membershipId)}
                  walkIns={todayWalkIns.filter((w) => w.membershipId === c.membershipId)}
                  selected={selected} onSelect={select}
                  onBook={(startsAt) => { setSelected(null); setNotice(null); setBooking({ membershipId: c.membershipId, clinicianName: c.name, startsAt }); }} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Column({ column, appointments, walkIns, timezone, canBook, selected, onSelect, onBook }: {
  column: CalendarColumn; appointments: CalendarAppointment[]; walkIns: WalkIn[]; timezone: string; canBook: boolean;
  selected: string | null; onSelect: (id: string) => void; onBook: (startsAt: string) => void;
}) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const items = [
    ...appointments.map((a) => ({ at: a.startsAt, a, w: null })),
    ...walkIns.map((w) => ({ at: w.checkedInAt, a: null, w })),
    ...(canBook ? column.free.map((f) => ({ at: f, a: null, w: null })) : []),
  ].sort((x, y) => x.at.localeCompare(y.at));
  return (
    <Card className="flex w-[calc(100vw-2.5rem)] max-w-sm shrink-0 snap-center flex-col gap-3 p-4" data-testid="calendar-column" aria-label={column.name}>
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
        {items.map(({ at, a, w }) => (
          <li key={a ? a.id : w ? `w-${w.visitId}` : `free-${at}`}>
            {a ? (
              <button type="button" onClick={() => onSelect(a.id)} aria-pressed={selected === a.id} data-testid="calendar-appointment"
                className={`flex w-full flex-col rounded-lg border px-3 py-2 text-left ${selected === a.id ? "border-brand bg-brand-soft" : "border-line hover:border-brand"} ${a.status === "no_show" ? "opacity-70" : ""}`}>
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold tabular-nums">{siteTime(a.startsAt, timezone)}</span>
                  <span className="flex items-center gap-1">
                    {ops && a.payChoice === "paid" && a.money === "held" && <Badge tone="success" data-testid="calendar-paid">{t("prepay.tag")}</Badge>}
                    <Badge tone={STATUS_TONE[a.status]}>{t(`apptStatus.${a.status}`)}</Badge>
                  </span>
                </span>
                <span className="font-semibold">{a.patient.familyName.toUpperCase()} {a.patient.givenNames}</span>
                <span className="text-[13px] text-muted">{t(`visitType.${a.type}`)}{a.note && ` · ${a.note}`}</span>
                {a.status === "booked" && !a.fits && <span className="text-[13px] font-semibold text-danger">{t("calendar.outside")}</span>}
              </button>
            ) : w ? (
              <div className="flex w-full flex-col rounded-lg border border-dashed border-line-strong px-3 py-2" data-testid="calendar-walk-in">
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold tabular-nums">{siteTime(w.checkedInAt, timezone)} · {t("cal.walkIn")}</span>
                  <Badge tone={w.status === "clinically_closed" ? "neutral" : "success"}>{t(walkInLook(w).label)}</Badge>
                </span>
                <span className="font-semibold">{w.patient.familyName.toUpperCase()} {w.patient.givenNames}</span>
              </div>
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
            patient={patient} registerQuery={params.get("new")}
            onDone={(startsAt) => navigate(`/appointments?date=${siteToday(site.timezone, new Date(startsAt))}`)}
            onCancel={() => navigate(back)} />
        </Card>
      )}
    </div>
  );
}
