import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  addTimeOff, listSchedules, removeTimeOff, setClinicianSchedule, siteToday, TIME_OFF_REASONS, WEEK_DAYS,
  type Block, type ClinicianSchedule, type TimeOffReason,
} from "./api";

const SLOT_LENGTHS = [10, 15, 20, 30, 45, 60, 90, 120];

/** 03.01: a nurse's or doctor's weekly working hours at a site, and their days off. */
export function HoursView({ organizationId, facilityId, timezone, canManage }: {
  organizationId: string; facilityId: string; timezone: string; canManage: boolean;
}) {
  const { t } = useI18n();
  const [people, setPeople] = useState<ClinicianSchedule[] | null>(null);
  const [membershipId, setMembershipId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  // Kept here: saving redraws the week editor, which would lose its own message.
  const [weekNotice, setWeekNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await listSchedules(organizationId, facilityId);
      setPeople(list);
      setMembershipId((current) => (list.some((p) => p.membershipId === current) ? current : list[0]?.membershipId ?? ""));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, facilityId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!people) return <p className="text-muted">{t("common.loading")}</p>;
  if (people.length === 0) return <Alert tone="info">{t("hours.nobody")}</Alert>;
  const person = people.find((p) => p.membershipId === membershipId) ?? people[0]!;
  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-sm">
        <SelectField label={t("hours.person")} value={person.membershipId} onChange={(e) => { setMembershipId(e.target.value); setWeekNotice(null); }}>
          {people.map((p) => (
            <option key={p.membershipId} value={p.membershipId}>
              {p.name}{p.schedule?.blocks.length ? "" : ` · ${t("hours.noneYet")}`}
            </option>
          ))}
        </SelectField>
      </div>
      <WeekEditor key={`${person.membershipId}-${person.schedule?.rowVersion ?? 0}`} organizationId={organizationId}
        facilityId={facilityId} person={person} canManage={canManage} notice={weekNotice} onNotice={setWeekNotice} onSaved={refresh} />
      <TimeOffEditor key={`off-${person.membershipId}`} organizationId={organizationId} facilityId={facilityId}
        timezone={timezone} person={person} canManage={canManage} onSaved={refresh} />
    </div>
  );
}

function WeekEditor({ organizationId, facilityId, person, canManage, notice, onNotice, onSaved }: {
  organizationId: string; facilityId: string; person: ClinicianSchedule; canManage: boolean; notice: string | null;
  onNotice: (n: string | null) => void; onSaved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [slot, setSlot] = useState(person.schedule?.slotMinutes ?? 20);
  const [blocks, setBlocks] = useState<Block[]>(person.schedule?.blocks ?? []);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const lengths = SLOT_LENGTHS.includes(slot) ? SLOT_LENGTHS : [...SLOT_LENGTHS, slot].sort((a, b) => a - b);

  const change = (index: number, patch: Partial<Block>) => setBlocks(blocks.map((b, i) => (i === index ? { ...b, ...patch } : b)));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    onNotice(null);
    try {
      const r = await setClinicianSchedule(organizationId, facilityId, person, slot, blocks, requestKey);
      onNotice(r.outside_count > 0 ? t("hours.savedOutside", { count: r.outside_count }) : t("hours.saved"));
      setRequestKey(newIdempotencyKey());
      await onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
    }
    setBusy(false);
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <form onSubmit={(e) => void save(e)} aria-label={t("hours.title")} className="flex flex-col gap-4">
        <div>
          <h2 className="text-lg font-bold">{t("hours.title")}</h2>
          <p className="text-[15px] text-muted">{t("hours.intro")}</p>
        </div>
        {error && <Alert>{t(error)}</Alert>}
        {notice && <Alert tone="info">{notice}</Alert>}
        <div className="max-w-xs">
          <SelectField label={t("hours.slot")} value={slot} disabled={!canManage} onChange={(e) => setSlot(Number(e.target.value))}>
            {lengths.map((m) => <option key={m} value={m}>{t("hours.minutes", { n: m })}</option>)}
          </SelectField>
        </div>
        <ul className="flex flex-col">
          {WEEK_DAYS.map((day) => {
            const mine = blocks.map((b, i) => ({ b, i })).filter((x) => x.b.day === day);
            return (
              <li key={day} className="flex flex-wrap items-start gap-3 border-t border-line-soft py-3 first:border-t-0" data-testid={`day-${day}`}>
                <span className="w-28 pt-2.5 font-semibold">{t(`weekday.${day}` as TranslationKey)}</span>
                <div className="flex flex-1 flex-col gap-2">
                  {mine.length === 0 && <span className="pt-2.5 text-muted">{t("hours.closed")}</span>}
                  {mine.map(({ b, i }) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <input type="time" step={300} value={b.start} disabled={!canManage} aria-label={t("hours.from")}
                        onChange={(e) => change(i, { start: e.target.value })}
                        className="min-h-11 rounded-[10px] border-2 border-line-strong bg-surface px-2 tabular-nums" />
                      <span>–</span>
                      <input type="time" step={300} value={b.end === "24:00" ? "23:59" : b.end} disabled={!canManage} aria-label={t("hours.to")}
                        onChange={(e) => change(i, { end: e.target.value })}
                        className="min-h-11 rounded-[10px] border-2 border-line-strong bg-surface px-2 tabular-nums" />
                      {canManage && (
                        <Button variant="secondary" size="sm" onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}>
                          {t("hours.remove")}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
                {canManage && (
                  <Button variant="secondary" size="sm" onClick={() => setBlocks([...blocks, { day, start: "08:00", end: "12:00" }])}>
                    {t("hours.add")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {canManage && (
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("hours.save")}</Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function TimeOffEditor({ organizationId, facilityId, timezone, person, canManage, onSaved }: {
  organizationId: string; facilityId: string; timezone: string; person: ClinicianSchedule; canManage: boolean;
  onSaved: () => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const today = siteToday(timezone);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [reason, setReason] = useState<TimeOffReason>("leave");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const day = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" });
  const show = (d: string) => day.format(new Date(`${d}T00:00:00Z`));

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await addTimeOff(organizationId, facilityId, person.membershipId, from, to, reason, newIdempotencyKey());
      setNotice(r.affected_count > 0 ? t("off.addedAffected", { count: r.affected_count }) : t("off.added"));
      await onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      await removeTimeOff(organizationId, facilityId, id, newIdempotencyKey());
      setNotice(t("off.removed"));
      await onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-bold">{t("off.title")}</h2>
        <p className="text-[15px] text-muted">{t("off.intro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{notice}</Alert>}
      {person.timeOff.length === 0 ? (
        <p className="text-muted">{t("off.none")}</p>
      ) : (
        <ul className="flex flex-col">
          {person.timeOff.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0"
              data-testid="time-off">
              <span>
                <span className="font-semibold">{o.startsOn === o.endsOn ? show(o.startsOn) : t("off.range", { from: show(o.startsOn), to: show(o.endsOn) })}</span>
                {" · "}{t(`offReason.${o.reason}`)}
              </span>
              {canManage && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void remove(o.id)}>{t("hours.remove")}</Button>}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form onSubmit={(e) => void add(e)} aria-label={t("off.add")} className="grid items-end gap-3 sm:grid-cols-4">
          <TextField label={t("off.from")} type="date" value={from} min={today} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} />
          <TextField label={t("off.to")} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <SelectField label={t("off.reason")} value={reason} onChange={(e) => setReason(e.target.value as TimeOffReason)}>
            {TIME_OFF_REASONS.map((r) => <option key={r} value={r}>{t(`offReason.${r}`)}</option>)}
          </SelectField>
          <Button type="submit" disabled={busy}>{t("off.add")}</Button>
        </form>
      )}
    </Card>
  );
}
