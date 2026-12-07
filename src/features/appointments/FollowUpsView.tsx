import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import {
  bookFollowUp, closeFollowUp, FOLLOW_UP_CLOSE_REASONS, listFollowUps, type FollowUpCloseReason, type FollowUpToBook,
} from "@/features/visits/closure";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listSchedules, siteToday, type ClinicianSchedule } from "./api";
import { SlotPicker, type ChosenSlot } from "./Pickers";

/** 03.11: follow-ups the doctors asked for, still to book, overdue first. */
export function FollowUpsView({ organizationId, facilityId, timezone, canBook, canClose, onCount }: {
  organizationId: string; facilityId: string; timezone: string; canBook: boolean; canClose: boolean;
  onCount: (n: number) => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<FollowUpToBook[] | null>(null);
  const [people, setPeople] = useState<ClinicianSchedule[]>([]);
  const [open, setOpen] = useState<{ id: string; mode: "book" | "close" } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [list, schedules] = await Promise.all([listFollowUps(organizationId, facilityId),
        canBook ? listSchedules(organizationId, facilityId) : Promise.resolve([])]);
      setRows(list);
      setPeople(schedules);
      onCount(list.length);
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, facilityId, canBook, onCount]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  const done = (key: TranslationKey) => { setOpen(null); setNotice(key); void refresh(); };
  const today = siteToday(timezone);

  if (error && !rows) return <Alert>{t(error)}</Alert>;
  if (!rows) return <p className="text-muted">{t("common.loading")}</p>;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">{t("fu.intro")}</p>
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      {error && <Alert>{t(error)}</Alert>}
      {rows.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("fu.none")}</p>}
      <ul className="flex flex-col gap-3">
        {rows.map((f) => (
          <li key={f.id}>
            <FollowUpRow f={f} today={today} organizationId={organizationId} facilityId={facilityId} timezone={timezone}
              people={people} canBook={canBook} canClose={canClose} mode={open?.id === f.id ? open.mode : null}
              onMode={(mode) => { setNotice(null); setOpen(mode ? { id: f.id, mode } : null); }}
              onDone={done} onConflict={() => { setOpen(null); setNotice("queue.changed"); void refresh(); }} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function FollowUpRow({ f, today, organizationId, facilityId, timezone, people, canBook, canClose, mode, onMode, onDone, onConflict }: {
  f: FollowUpToBook; today: string; organizationId: string; facilityId: string; timezone: string; people: ClinicianSchedule[];
  canBook: boolean; canClose: boolean; mode: "book" | "close" | null; onMode: (m: "book" | "close" | null) => void;
  onDone: (key: TranslationKey) => void; onConflict: () => void;
}) {
  const { t, locale } = useI18n();
  const [slot, setSlot] = useState<ChosenSlot | null>(null);
  const [reason, setReason] = useState<FollowUpCloseReason>("not_needed");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const day = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" });
  const show = (d: string) => day.format(new Date(`${d}T00:00:00Z`));
  const overdue = f.dueOn < today;
  const name = `${f.patient.familyName.toUpperCase()} ${f.patient.givenNames}`;

  async function run(action: () => Promise<unknown>, success: TranslationKey) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone(success);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.FOLLOW_UP_CLOSED") onConflict();
      else { setError(code); setBusy(false); }
    }
  }

  return (
    <Card className={`flex flex-col gap-3 p-4 ${overdue ? "border-danger" : ""}`} data-testid="follow-up">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col">
          <span className="font-semibold">{name} <span className="font-mono text-sm text-muted">{f.patient.patientNumber}</span></span>
          <span className="text-sm text-muted">
            {f.patient.phone ?? t("fu.noPhone")}
            {" · "}{t("fu.askedBy", { name: f.askedBy ?? "?", date: show(f.visitDate) })}
          </span>
          {(f.clinicianName || f.note) && (
            <span className="text-sm">{[f.clinicianName && t("fu.with", { name: f.clinicianName }), f.note].filter(Boolean).join(" · ")}</span>
          )}
        </div>
        <Badge tone={overdue ? "danger" : "neutral"}>{t(overdue ? "fu.overdue" : "fu.due", { date: show(f.dueOn) })}</Badge>
      </div>
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      {mode === "book" && (
        <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
          <SlotPicker organizationId={organizationId} facilityId={facilityId} timezone={timezone} clinicians={people}
            initial={{ membershipId: f.membershipId ?? undefined, date: f.dueOn < today ? today : f.dueOn }} onChoose={setSlot} />
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => onMode(null)}>{t("common.cancel")}</Button>
            <Button size="sm" disabled={busy || !slot}
              onClick={() => slot && void run(() => bookFollowUp(organizationId, f, slot.membershipId, slot.startsAt, newIdempotencyKey()), "fu.booked")}>
              {t("fu.confirmBook")}
            </Button>
          </div>
        </div>
      )}
      {mode === "close" && (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <SelectField label={t("fu.closeReason")} value={reason} onChange={(e) => setReason(e.target.value as FollowUpCloseReason)}>
            {FOLLOW_UP_CLOSE_REASONS.map((r) => <option key={r} value={r}>{t(`fuReason.${r}`)}</option>)}
          </SelectField>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => onMode(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy}
              onClick={() => void run(() => closeFollowUp(organizationId, f, reason, newIdempotencyKey()), "fu.closed")}>
              {t("fu.confirmClose")}
            </Button>
          </div>
        </div>
      )}
      {mode === null && (canBook || canClose) && (
        <div className="flex flex-wrap gap-2">
          {canBook && <Button size="sm" onClick={() => onMode("book")}>{t("fu.book")}</Button>}
          {canClose && <Button variant="secondary" size="sm" onClick={() => onMode("close")}>{t("fu.close")}</Button>}
        </div>
      )}
    </Card>
  );
}
