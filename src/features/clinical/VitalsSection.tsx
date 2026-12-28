import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { MEASURES, recordVitalSigns, strikeVitalSigns, type Clinical, type Measure, type Measures, type VitalSigns } from "./api";
import { bmi, flag } from "./ranges";

/** Measures with one decimal; the others are whole numbers. */
const DECIMAL: Measure[] = ["temperature", "weight", "glucose"];
const UNIT: Record<Measure, TranslationKey | null> = {
  temperature: "vitals.unit.celsius", pulse: "vitals.unit.perMinute", respiratory_rate: "vitals.unit.perMinute",
  systolic: "vitals.unit.mmhg", diastolic: "vitals.unit.mmhg", spo2: "vitals.unit.percent", weight: "vitals.unit.kg",
  height: "vitals.unit.cm", glucose: "vitals.unit.mmol", pain: "vitals.unit.outOf10",
};
/** What is shown, in this order. Blood pressure is shown as one value. */
const SHOWN = ["temperature", "pulse", "respiratory_rate", "bp", "spo2", "weight", "height", "glucose", "pain"] as const;

/** 05.01: record vital signs during a visit, and see earlier ones with high/low marks. */
export function VitalsSection({ organizationId, clinical, ageYears, activeVisit, canRecord, startOpen, onChange }: {
  organizationId: string; clinical: Clinical; ageYears: number | null; activeVisit: { id: string; ticketNumber: number } | null;
  canRecord: boolean; startOpen: boolean; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const [recording, setRecording] = useState(startOpen && canRecord && !!activeVisit);
  const [showAll, setShowAll] = useState(false);
  const [latest, ...earlier] = clinical.vitals;

  return (
    <section aria-labelledby="vitals-title" className="flex flex-col gap-3" id="vitals">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="vitals-title" className="font-bold">{t("vitals.title")}</h3>
        {/* UAT-34: title, status, action on one row. */}
        <span className="min-w-0 flex-1 text-muted">{!latest && t("vitals.none")}</span>
        {canRecord && activeVisit && !recording && (
          <Button size="sm" onClick={() => setRecording(true)}>{t("vitals.record")}</Button>
        )}
      </div>
      {recording && activeVisit && (
        <VitalsForm organizationId={organizationId} visit={activeVisit}
          onSaved={(c) => { onChange(c); setRecording(false); }} onCancel={() => setRecording(false)} />
      )}
      {latest && <VitalsSet organizationId={organizationId} set={latest} ageYears={ageYears} onChange={onChange} />}
      {earlier.length > 0 && (
        showAll ? earlier.map((s) => <VitalsSet key={s.id} organizationId={organizationId} set={s} ageYears={ageYears} onChange={onChange} />) : (
          <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline" onClick={() => setShowAll(true)}>
            {t("vitals.showEarlier", { count: earlier.length })}
          </button>
        )
      )}
    </section>
  );
}

export interface VitalTile { key: string; label: string; value: string; unit: string; mark: "high" | "low" | null }
/** What was measured, in order, with high/low marks; also in the consultation's side column. */
// eslint-disable-next-line react-refresh/only-export-components -- shared with ConsultationSide
export function useVitalTiles(ageYears: number | null) {
  const { t, locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const num = (n: number, d = 0) => new Intl.NumberFormat(fmt, { minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  return (set: VitalSigns): VitalTile[] => {
    const index = bmi(set.weight, set.height);
    const tiles = SHOWN.flatMap((m): VitalTile[] => {
      if (m === "bp") {
        if (set.systolic === null || set.diastolic === null) return [];
        const mark = flag("systolic", set.systolic, ageYears) ?? flag("diastolic", set.diastolic, ageYears);
        return [{ key: m, label: t("vitals.bp"), value: `${set.systolic}/${set.diastolic}`, unit: t("vitals.unit.mmhg"), mark }];
      }
      const v = set[m];
      if (v === null) return [];
      const unit = UNIT[m];
      return [{ key: m, label: t(`vitals.${m}`), value: num(v, DECIMAL.includes(m) ? 1 : 0), unit: unit ? t(unit) : "", mark: flag(m, v, ageYears) }];
    });
    if (index !== null) tiles.push({ key: "bmi", label: t("vitals.bmi"), value: num(index, 1), unit: "", mark: null });
    return tiles;
  };
}

function VitalsSet({ organizationId, set, ageYears, onChange }: {
  organizationId: string; set: VitalSigns; ageYears: number | null; onChange: (c: Clinical) => void;
}) {
  const { t, locale } = useI18n();
  const [striking, setStriking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const when = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short" }).format(new Date(set.recordedAt));
  const struck = !!set.struckAt;

  async function strike(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await strikeVitalSigns(organizationId, set.id, reason, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  const tiles = useVitalTiles(ageYears)(set);

  return (
    <div className={`flex flex-col gap-2 rounded-lg border border-line p-3 ${struck ? "opacity-70" : ""}`} data-testid="vitals-set">
      <p className="text-sm text-muted">
        {when} · {set.recordedByName} · {t("queue.ticket", { n: set.ticketNumber })} · {set.facilityName}
      </p>
      {struck && (
        <p className="text-sm font-semibold text-danger">{t("vitals.struck", { reason: set.struckReason ?? "" })}</p>
      )}
      <dl className={`grid grid-cols-2 gap-2 sm:grid-cols-4 ${struck ? "line-through" : ""}`}>
        {tiles.map((x) => (
          <div key={x.key} className="rounded-lg bg-canvas px-3 py-2" data-testid={`vital-${x.key}`}>
            <dt className="text-[13px] text-muted">{x.label}</dt>
            <dd className="flex flex-wrap items-baseline gap-1.5">
              <span className="text-lg font-bold tabular-nums">{x.value}</span>
              {x.unit && <span className="text-sm text-muted">{x.unit}</span>}
              {x.mark && !struck && <Badge tone="danger">{t(x.mark === "high" ? "vitals.high" : "vitals.low")}</Badge>}
            </dd>
          </div>
        ))}
      </dl>
      {set.note && <p className={`text-sm ${struck ? "line-through" : ""}`}>{set.note}</p>}
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      {set.canStrike && !striking && (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setStriking(true)}>{t("vitals.strike")}</Button>
      )}
      {striking && (
        <form onSubmit={(e) => void strike(e)} className="flex flex-wrap items-end gap-2" aria-label={t("vitals.strike")}>
          <div className="min-w-60 flex-1">
            <TextField label={t("vitals.strikeReason")} value={reason} maxLength={200} required onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button variant="secondary" size="sm" onClick={() => setStriking(false)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" size="sm" disabled={busy}>{t("vitals.confirmStrike")}</Button>
        </form>
      )}
    </div>
  );
}

/**
 * 05.01: the vital-signs form, also opened from the queue card. With `onCapture` (a Booked card, before the visit
 * exists: queue-arrival-controls.md) the measures are handed back instead of saved; Next saves them to the visit.
 */
export function VitalsForm({ organizationId, visit, onSaved, onCancel, onCapture, initial }: {
  organizationId: string; onCancel: () => void;
  visit?: { id: string; ticketNumber: number }; onSaved?: (c: Clinical) => void;
  onCapture?: (measures: Measures, note: string) => void; initial?: { measures: Measures; note: string };
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Partial<Record<Measure, string>>>(() =>
    Object.fromEntries(Object.entries(initial?.measures ?? {}).map(([k, v]) => [k, String(v)])));
  const [note, setNote] = useState(initial?.note ?? "");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  async function save(event: FormEvent) {
    event.preventDefault();
    const measures: Measures = {};
    for (const m of MEASURES) {
      const raw = values[m]?.trim().replace(",", ".");
      if (!raw) continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) { setError("error.VITAL_OUT_OF_RANGE"); return; }
      measures[m] = n;
    }
    if (Object.keys(measures).length === 0) { setError("error.NO_MEASURE"); return; }
    if (onCapture) { onCapture(measures, note); return; }
    if (!visit) return;
    setBusy(true);
    setError(null);
    try {
      onSaved?.(await recordVitalSigns(organizationId, visit.id, measures, note, requestKey));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  const field = (m: Measure) => {
    const unit = UNIT[m];
    return (
      <TextField key={m} label={`${t(`vitals.${m}`)}${unit ? ` (${t(unit)})` : ""}`} inputMode={DECIMAL.includes(m) ? "decimal" : "numeric"}
        value={values[m] ?? ""} onChange={(e) => setValues({ ...values, [m]: e.target.value })} />
    );
  };

  return (
    <form onSubmit={(e) => void save(e)} aria-label={t("vitals.record")} className="flex flex-col gap-3 rounded-lg bg-canvas p-4">
      {visit && <p className="text-sm text-muted">{t("vitals.forVisit", { n: visit.ticketNumber })}</p>}
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        {field("temperature")}
        {field("pulse")}
        {field("respiratory_rate")}
        {field("systolic")}
        {field("diastolic")}
        {field("spo2")}
        {field("weight")}
        {field("height")}
        {field("glucose")}
        {field("pain")}
      </div>
      <TextField label={t("vitals.note")} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t("vitals.save")}</Button>
      </div>
    </form>
  );
}
