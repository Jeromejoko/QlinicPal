import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite } from "@/features/visits/site";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { listRegisterDiagnoses } from "@/features/patients/register-api";
import type { KeyDiagnosis } from "@/features/patients/register-import";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { programmeName, useDates } from "./chronic-format";
import {
  endChronic, enrolChronic, PROGRAMMES, updateChronic, type ChronicFollowup, type ChronicTargets, type Clinical, type Programme,
  type VitalSigns,
} from "./api";

/** The latest reading compared with the follow-up's targets ("152/96 · above target"). */
function latestVsTarget(f: ChronicFollowup, vitals: VitalSigns[]) {
  const shown = vitals.filter((v) => !v.struckAt);
  const bp = f.systolicMax !== null ? shown.find((v) => v.systolic !== null && v.diastolic !== null) : undefined;
  const glucose = f.glucoseMax !== null ? shown.find((v) => v.glucose !== null) : undefined;
  return {
    bp: bp && { systolic: bp.systolic!, diastolic: bp.diastolic!, above: bp.systolic! > f.systolicMax! || bp.diastolic! > f.diastolicMax! },
    glucose: glucose && { value: glucose.glucose!, above: glucose.glucose! > f.glucoseMax! },
  };
}

/** 02.12: the register's key diagnoses without a follow-up yet (empty until the "ops" texts are there). */
function useRegisterDiagnoses(organizationId: string, patientId: string, openCount: number): KeyDiagnosis[] {
  const ready = useI18nArea("ops");
  const [list, setList] = useState<{ key: string; programmes: KeyDiagnosis[] } | null>(null);
  const key = `${patientId}:${openCount}`;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    listRegisterDiagnoses(organizationId, patientId).then(
      (rows) => { if (live) setList({ key, programmes: [...new Set(rows.map((r) => r.programme))] }); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, patientId, key, ready]);
  return ready && list?.key === key ? list.programmes : [];
}

/** 05.15: chronic follow-up programmes on the clinical card. Doctors enrol, change and end; nurses read. */
export function ChronicSection({ organizationId, patientId, clinical, canManage, onChange }: {
  organizationId: string; patientId: string; clinical: Clinical; canManage: boolean; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const d = useDates();
  const [enrolling, setEnrolling] = useState(false);
  const [initialProgramme, setInitialProgramme] = useState<Programme>("hypertension");
  const [showEnded, setShowEnded] = useState(false);
  const open = clinical.chronic.filter((f) => !f.endedAt);
  const waiting = useRegisterDiagnoses(organizationId, patientId, open.length);
  const ended = clinical.chronic.filter((f) => f.endedAt);

  return (
    <section aria-labelledby="chronic-title" className="flex flex-col gap-2" data-testid="chronic">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="chronic-title" className="font-bold">{t("chronic.title")}</h3>
        {/* UAT-34: an empty part is one line. */}
        <span className="min-w-0 flex-1 text-muted">{open.length === 0 && !enrolling && waiting.length === 0 && t("chronic.none")}</span>
        {canManage && !enrolling && (
          <Button variant="secondary" size="sm" onClick={() => { setInitialProgramme("hypertension"); setEnrolling(true); }}>{t("chronic.enrol")}</Button>
        )}
      </div>
      {waiting.length > 0 && !enrolling && (
        // 02.12: key diagnoses copied from the paper register, until a nurse or doctor starts the follow-up.
        <ul className="flex flex-col rounded-lg border border-dashed border-line-strong" data-testid="chronic-to-confirm">
          {waiting.map((p) => (
            <li key={p} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-3 py-2 first:border-t-0">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{t(`chronic.programme.${p}`)}</span>
                <Badge tone="warning">{t("imp.toConfirm")}</Badge>
              </span>
              {canManage && (
                <Button variant="secondary" size="sm" onClick={() => { setInitialProgramme(p); setEnrolling(true); }}>{t("imp.startFollowup")}</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {enrolling && (
        <EnrolForm key={initialProgramme} organizationId={organizationId} patientId={patientId} initialProgramme={initialProgramme} onCancel={() => setEnrolling(false)}
          onSaved={(c) => { onChange(c); setEnrolling(false); }} />
      )}
      {open.length > 0 && (
        <ul className="flex flex-col">
          {open.map((f) => <FollowupRow key={`${f.id}-${f.rowVersion}`} organizationId={organizationId} followup={f}
            vitals={clinical.vitals} canManage={canManage} onChange={onChange} />)}
        </ul>
      )}
      {ended.length > 0 && (
        showEnded ? (
          <ul className="flex flex-col text-sm text-muted" data-testid="chronic-ended">
            {ended.map((f) => (
              <li key={f.id} className="border-t border-line-soft py-1.5 first:border-t-0">
                <span className="font-semibold">{programmeName(t, f)}</span> · {t("chronic.endedOn", { date: d.when(f.endedAt!) })}
                {f.endReason && <> · {f.endReason === "merged" ? t("chronic.endMerged") : f.endReason}</>}
              </li>
            ))}
          </ul>
        ) : (
          <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline" onClick={() => setShowEnded(true)}>
            {t("chronic.showEnded", { count: ended.length })}
          </button>
        )
      )}
    </section>
  );
}

function FollowupRow({ organizationId, followup: f, vitals, canManage, onChange }: {
  organizationId: string; followup: ChronicFollowup; vitals: VitalSigns[]; canManage: boolean; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const d = useDates();
  const [mode, setMode] = useState<"edit" | "end" | null>(null);
  const latest = latestVsTarget(f, vitals);
  const targets: string[] = [];
  if (f.systolicMax !== null) targets.push(t("chronic.targetBp", { systolic: f.systolicMax, diastolic: f.diastolicMax ?? "" }));
  if (f.glucoseMax !== null) targets.push(t("chronic.targetGlucose", { value: d.num(f.glucoseMax, 1) }));

  return (
    <li className="flex flex-col gap-2 border-t border-line-soft py-2 first:border-t-0" data-testid="chronic-followup">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span>
            <span className="font-semibold">{programmeName(t, f)}</span>
            {targets.map((x) => <span key={x} className="text-muted"> · {x}</span>)}
            <span className="text-muted"> · {t("chronic.every", { days: f.reviewEveryDays })}</span>
          </span>
          <span className="text-sm">
            {f.lastVisitOn ? t("chronic.lastVisit", { date: d.day(f.lastVisitOn) }) : t("chronic.noVisitYet")}
            {f.nextDueOn && <> · <span className={f.overdue ? "font-semibold text-danger" : ""}>{t("chronic.nextDue", { date: d.day(f.nextDueOn) })}</span></>}
          </span>
          {latest.bp && (
            <span className="text-sm" data-testid="chronic-latest-bp">
              {t("chronic.latestBp", { systolic: latest.bp.systolic, diastolic: latest.bp.diastolic })}
              {" · "}<span className={latest.bp.above ? "font-semibold text-danger" : "text-success"}>{t(latest.bp.above ? "chronic.aboveTarget" : "chronic.onTarget")}</span>
            </span>
          )}
          {latest.glucose && (
            <span className="text-sm" data-testid="chronic-latest-glucose">
              {t("chronic.latestGlucose", { value: d.num(latest.glucose.value, 1) })}
              {" · "}<span className={latest.glucose.above ? "font-semibold text-danger" : "text-success"}>{t(latest.glucose.above ? "chronic.aboveTarget" : "chronic.onTarget")}</span>
            </span>
          )}
        </div>
        <span className="flex flex-wrap items-center gap-2">
          {f.overdue && <Badge tone="danger">{t("chronic.overdue")}</Badge>}
          {canManage && mode === null && (
            <>
              <Button variant="secondary" size="sm" onClick={() => setMode("edit")}>{t("chronic.change")}</Button>
              <Button variant="secondary" size="sm" onClick={() => setMode("end")}>{t("chronic.end")}</Button>
            </>
          )}
        </span>
      </div>
      {mode === "edit" && (
        <TargetsForm initial={f} programme={f.programme} submitLabel="common.save" onCancel={() => setMode(null)}
          onSubmit={(targets, every, idem) => updateChronic(organizationId, f, targets, every, idem).then(onChange)} />
      )}
      {mode === "end" && <EndForm organizationId={organizationId} followup={f} onCancel={() => setMode(null)} onChange={onChange} />}
    </li>
  );
}

function EndForm({ organizationId, followup, onCancel, onChange }: {
  organizationId: string; followup: ChronicFollowup; onCancel: () => void; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await endChronic(organizationId, followup, reason, requestKey));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("chronic.end")} className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
      {error && <p className="w-full text-[13px] text-danger" role="alert">{t(error)}</p>}
      <TextField label={t("chronic.endReason")} hint={t("chronic.endHint")} value={reason} maxLength={200} required
        onChange={(e) => setReason(e.target.value)} action={<>
          <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" size="sm" disabled={busy}>{t("chronic.confirmEnd")}</Button>
        </>} />
    </form>
  );
}

function EnrolForm({ organizationId, patientId, initialProgramme = "hypertension", onSaved, onCancel }: {
  organizationId: string; patientId: string; initialProgramme?: Programme; onSaved: (c: Clinical) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [programme, setProgramme] = useState<Programme>(initialProgramme);
  const [otherName, setOtherName] = useState("");
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");

  useEffect(() => {
    loadSites(organizationId).then((list) => { setSites(list); setSiteId(rememberedSite(organizationId, list)); }, () => setSites([]));
  }, [organizationId]);

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t("chronic.programme")} value={programme} onChange={(e) => setProgramme(e.target.value as Programme)}>
          {PROGRAMMES.map((p) => <option key={p} value={p}>{t(`chronic.programme.${p}`)}</option>)}
        </SelectField>
        {programme === "other" && (
          <TextField label={t("chronic.otherName")} value={otherName} maxLength={100} required onChange={(e) => setOtherName(e.target.value)} />
        )}
        {sites.length > 1 && (
          <SelectField label={t("chronic.site")} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        )}
      </div>
      <TargetsForm key={programme} programme={programme} submitLabel="chronic.save" onCancel={onCancel} embedded
        onSubmit={(targets, every, idem) => enrolChronic(organizationId, patientId, siteId, programme, otherName, targets, every, idem).then(onSaved)} />
    </div>
  );
}

/** Suggested targets when a programme is chosen; the doctor changes them. Not clinical advice: Kintsugi to confirm (TD-094). */
const SUGGESTED: Partial<Record<Programme, { systolic?: string; diastolic?: string; glucose?: string; every: string }>> = {
  hypertension: { systolic: "140", diastolic: "90", every: "30" },
  diabetes: { glucose: "7", every: "30" },
};

function TargetsForm({ initial, programme, submitLabel, onSubmit, onCancel, embedded }: {
  initial?: ChronicFollowup; programme: Programme; submitLabel: TranslationKey; embedded?: boolean;
  onSubmit: (targets: ChronicTargets, everyDays: number, idempotencyKey: string) => Promise<void>; onCancel: () => void;
}) {
  const { t, locale } = useI18n();
  const s = initial ? undefined : SUGGESTED[programme];
  const decimal = (n: number | null) => n === null ? "" : new Intl.NumberFormat(locale === "fr" ? "fr-CM" : "en-GB", { maximumFractionDigits: 1 }).format(n);
  const [systolic, setSystolic] = useState(initial ? (initial.systolicMax?.toString() ?? "") : (s?.systolic ?? ""));
  const [diastolic, setDiastolic] = useState(initial ? (initial.diastolicMax?.toString() ?? "") : (s?.diastolic ?? ""));
  const [glucose, setGlucose] = useState(initial ? decimal(initial.glucoseMax) : (s?.glucose ?? ""));
  const [every, setEvery] = useState(initial ? String(initial.reviewEveryDays) : (s?.every ?? "90"));
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  const parse = (text: string) => text.trim() === "" ? null : Number(text.trim().replace(",", "."));
  async function submit(event: FormEvent) {
    event.preventDefault();
    const targets = { systolicMax: parse(systolic), diastolicMax: parse(diastolic), glucoseMax: parse(glucose) };
    if (Object.values(targets).some((v) => v !== null && !Number.isFinite(v))) { setError("error.INVALID_TARGET"); return; }
    const days = Number(every);
    if (!Number.isInteger(days)) { setError("error.INVALID_INTERVAL"); return; }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(targets, days, requestKey);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t(initial ? "chronic.change" : "chronic.enrol")}
      className={`flex flex-col gap-3 ${embedded ? "" : "rounded-lg bg-canvas p-3"}`}>
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("chronic.systolicMax")} hint={t("chronic.bpHint")} inputMode="numeric" value={systolic} maxLength={3}
          onChange={(e) => setSystolic(e.target.value)} />
        <TextField label={t("chronic.diastolicMax")} inputMode="numeric" value={diastolic} maxLength={3} onChange={(e) => setDiastolic(e.target.value)} />
        <TextField label={t("chronic.glucoseMax")} hint={t("chronic.glucoseHint")} inputMode="decimal" value={glucose} maxLength={4}
          onChange={(e) => setGlucose(e.target.value)} />
        <TextField label={t("chronic.reviewEvery")} hint={t("chronic.reviewHint")} inputMode="numeric" value={every} maxLength={3} required
          onChange={(e) => setEvery(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t(submitLabel)}</Button>
      </div>
    </form>
  );
}

/** 05.15 (closes TD-085): diagnoses of signed consultations, newest first. */
export function PastDiagnoses({ clinical }: { clinical: Clinical }) {
  const { t } = useI18n();
  const d = useDates();
  const [all, setAll] = useState(false);
  const list = all ? clinical.diagnoses : clinical.diagnoses.slice(0, 5);
  return (
    <section aria-labelledby="past-dx-title" className="flex flex-col gap-2" data-testid="past-diagnoses">
      {/* UAT-34: an empty part is one line. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id="past-dx-title" className="font-bold">{t("pastDx.title")}</h3>
        {clinical.diagnoses.length === 0 && <span className="text-muted">{t("pastDx.none")}</span>}
      </div>
      {list.length > 0 && (
        <ul className="flex flex-col">
          {list.map((x, i) => (
            <li key={`${x.visitId}-${i}`} className="flex flex-wrap justify-between gap-2 border-t border-line-soft py-1.5 first:border-t-0">
              <span>
                {x.code && <span className="font-mono text-sm text-muted">{x.code} </span>}
                <span className={x.main ? "font-semibold" : ""}>{x.label}</span>
                {x.certainty === "provisional" && <span className="text-muted"> · {t("pastDx.provisional")}</span>}
              </span>
              <Link to={`/visits/${x.visitId}/notes`} className="text-sm text-brand-hover underline">{d.day(x.ticketDate)}</Link>
            </li>
          ))}
        </ul>
      )}
      {clinical.diagnoses.length > 5 && !all && (
        <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline" onClick={() => setAll(true)}>
          {t("pastDx.showAll", { count: clinical.diagnoses.length })}
        </button>
      )}
    </section>
  );
}
