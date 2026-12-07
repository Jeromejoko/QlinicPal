import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  addBackgroundItem, ALLERGY_TYPES, confirmNoKnownAllergies, getPatientClinical, removeBackgroundItem, SEVERITIES, STATUSES,
  updateBackgroundItem, type AllergyType, type BackgroundItem, type BackgroundKind, type Clinical, type ItemFields, type Severity,
} from "./api";
import { ChronicSection, PastDiagnoses } from "./ChronicSection";
import { TrendCharts } from "./TrendCharts";
import { VitalsSection } from "./VitalsSection";

/** 05.01-05.03, 05.15: allergies first, then medicines, history, chronic follow-up, past diagnoses, vital signs and their
 * trends. Nurses and doctors only; opening is audited. */
export function ClinicalCard({ organizationId, patientId, ageYears, activeVisit, canWrite, canRecordVitals, canManageChronic,
  startOnVitals }: {
  organizationId: string; patientId: string; ageYears: number | null; activeVisit: { id: string; ticketNumber: number } | null;
  canWrite: boolean; canRecordVitals: boolean; canManageChronic: boolean; startOnVitals: boolean;
}) {
  const { t } = useI18n();
  const [clinical, setClinical] = useState<Clinical | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    getPatientClinical(organizationId, patientId).then(setClinical, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, patientId]);

  useEffect(() => {
    if (clinical && startOnVitals) document.getElementById("vitals")?.scrollIntoView({ block: "start" });
  }, [clinical, startOnVitals]);

  return (
    <Card className="flex flex-col gap-5 p-5" data-testid="clinical-card" id="clinical">
      <div>
        <h2 className="text-lg font-bold">{t("clinical.title")}</h2>
        <p className="text-sm text-muted">{t("clinical.intro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {!clinical && !error && <p className="text-muted">{t("common.loading")}</p>}
      {clinical && (
        <>
          <Allergies organizationId={organizationId} patientId={patientId} clinical={clinical} canWrite={canWrite} onChange={setClinical} />
          <ItemList organizationId={organizationId} patientId={patientId} kinds={["medication"]} title="clinical.medications"
            empty="clinical.noMedications" clinical={clinical} canWrite={canWrite} onChange={setClinical} />
          <ItemList organizationId={organizationId} patientId={patientId} kinds={["condition", "surgery", "family"]} title="clinical.history"
            empty="clinical.noHistory" clinical={clinical} canWrite={canWrite} onChange={setClinical} />
          <ChronicSection organizationId={organizationId} patientId={patientId} clinical={clinical} canManage={canManageChronic}
            onChange={setClinical} />
          <PastDiagnoses clinical={clinical} />
          <VitalsSection organizationId={organizationId} clinical={clinical} ageYears={ageYears} activeVisit={activeVisit}
            canRecord={canRecordVitals} startOpen={startOnVitals} onChange={setClinical} />
          <TrendCharts vitals={clinical.vitals} targets={chartTargets(clinical)} />
        </>
      )}
    </Card>
  );
}

/** The targets drawn on the charts: those of the open follow-ups (the lowest when several set one). */
function chartTargets(c: Clinical) {
  const open = c.chronic.filter((f) => !f.endedAt);
  const min = (values: (number | null)[]) => {
    const set = values.filter((v): v is number => v !== null);
    return set.length ? Math.min(...set) : null;
  };
  return { systolicMax: min(open.map((f) => f.systolicMax)), diastolicMax: min(open.map((f) => f.diastolicMax)),
    glucoseMax: min(open.map((f) => f.glucoseMax)) };
}

function Allergies({ organizationId, patientId, clinical, canWrite, onChange }: {
  organizationId: string; patientId: string; clinical: Clinical; canWrite: boolean; onChange: (c: Clinical) => void;
}) {
  const { t, locale } = useI18n();
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const allergies = clinical.items.filter((i) => i.kind === "allergy");
  const nka = clinical.noKnownAllergies;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      onChange(await confirmNoKnownAllergies(organizationId, patientId, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby="allergies-title"
      className={`flex flex-col gap-2 rounded-lg border-2 p-3 ${allergies.length ? "border-danger bg-danger-soft" : "border-line"}`}>
      <h3 id="allergies-title" className={`font-bold ${allergies.length ? "text-danger" : ""}`}>{t("clinical.allergies")}</h3>
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      {allergies.length === 0 && (
        nka ? (
          <p data-testid="no-known-allergies">
            <span className="font-semibold">{t("clinical.nka")}</span>
            <span className="text-sm text-muted"> · {t("clinical.confirmedBy", { name: nka.confirmedByName,
              date: new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium" }).format(new Date(nka.confirmedAt)) })}</span>
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-danger">{t("clinical.notAsked")}</span>
            {canWrite && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void confirm()}>{t("clinical.confirmNka")}</Button>}
          </div>
        )
      )}
      <ItemRows organizationId={organizationId} items={allergies} canWrite={canWrite} onChange={onChange} />
      {canWrite && <AddItem organizationId={organizationId} patientId={patientId} kinds={["allergy"]} onChange={onChange} />}
    </section>
  );
}

function ItemList({ organizationId, patientId, kinds, title, empty, clinical, canWrite, onChange }: {
  organizationId: string; patientId: string; kinds: BackgroundKind[]; title: TranslationKey; empty: TranslationKey;
  clinical: Clinical; canWrite: boolean; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const order = (i: BackgroundItem) => kinds.indexOf(i.kind) * 10 + (i.status === "stopped" || i.status === "past" ? 1 : 0);
  const items = clinical.items.filter((i) => kinds.includes(i.kind)).sort((a, b) => order(a) - order(b));
  const id = `${kinds[0]}-title`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="font-bold">{t(title)}</h3>
      {items.length === 0 && <p className="text-muted">{t(empty)}</p>}
      <ItemRows organizationId={organizationId} items={items} canWrite={canWrite} onChange={onChange} />
      {canWrite && <AddItem organizationId={organizationId} patientId={patientId} kinds={kinds} onChange={onChange} />}
    </section>
  );
}

function ItemRows({ organizationId, items, canWrite, onChange }: {
  organizationId: string; items: BackgroundItem[]; canWrite: boolean; onChange: (c: Clinical) => void;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-col">
      {items.map((i) => <ItemRow key={`${i.id}-${i.rowVersion}`} organizationId={organizationId} item={i} canWrite={canWrite} onChange={onChange} />)}
    </ul>
  );
}

function ItemRow({ organizationId, item, canWrite, onChange }: {
  organizationId: string; item: BackgroundItem; canWrite: boolean; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"edit" | "remove" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const inactive = item.status === "stopped" || item.status === "past";

  async function remove(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await removeBackgroundItem(organizationId, item, reason, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 border-t border-line-soft py-2 first:border-t-0" data-testid={`item-${item.kind}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className={inactive ? "text-muted" : ""}>
          <span className="font-semibold">{item.label}</span>
          {item.kind !== "allergy" && item.kind !== "medication" && <span className="text-muted"> · {t(`clinicalKind.${item.kind}`)}</span>}
          {item.year && <span className="text-muted"> · {item.year}</span>}
          {item.allergyType && <span className="text-muted"> · {t(`allergyType.${item.allergyType}`)}</span>}
          {item.detail && <span> · {item.detail}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {item.severity && item.severity !== "unknown" && (
            <Badge tone={item.severity === "severe" ? "danger" : "neutral"}>{t(`severity.${item.severity}`)}</Badge>
          )}
          {item.status && item.kind !== "allergy" && <Badge tone={inactive ? "neutral" : "brand"}>{t(`itemStatus.${item.status}` as TranslationKey)}</Badge>}
          {canWrite && mode === null && (
            <>
              <Button variant="secondary" size="sm" onClick={() => setMode("edit")}>{t("edit.edit")}</Button>
              <Button variant="secondary" size="sm" onClick={() => setMode("remove")}>{t("clinical.remove")}</Button>
            </>
          )}
        </span>
      </div>
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      {mode === "edit" && (
        <ItemForm kind={item.kind} initial={item} submitLabel="common.save" onCancel={() => setMode(null)}
          onSubmit={(f, idem) => updateBackgroundItem(organizationId, item, f, idem).then(onChange)} />
      )}
      {mode === "remove" && (
        <form onSubmit={(e) => void remove(e)} aria-label={t("clinical.remove")} className="flex flex-wrap items-end gap-2 rounded-lg bg-canvas p-3">
          <div className="min-w-60 flex-1">
            <TextField label={t("clinical.removeReason")} hint={t("clinical.removeHint")} value={reason} maxLength={200} required
              onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button variant="secondary" size="sm" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" size="sm" disabled={busy}>{t("clinical.confirmRemove")}</Button>
        </form>
      )}
    </li>
  );
}

function AddItem({ organizationId, patientId, kinds, onChange }: {
  organizationId: string; patientId: string; kinds: BackgroundKind[]; onChange: (c: Clinical) => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<BackgroundKind | null>(null);
  if (kind) {
    return (
      <ItemForm key={kind} kind={kind} submitLabel="clinical.add" onCancel={() => setKind(null)}
        onSubmit={(f, idem) => addBackgroundItem(organizationId, patientId, kind, f, idem).then((c) => { onChange(c); setKind(null); })} />
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {kinds.map((k) => (
        <Button key={k} variant="secondary" size="sm" onClick={() => setKind(k)}>{t(`clinical.add.${k}`)}</Button>
      ))}
    </div>
  );
}

const DETAIL_LABEL: Record<BackgroundKind, TranslationKey> = {
  allergy: "clinical.field.reaction", medication: "clinical.field.howTaken", condition: "clinical.field.note",
  surgery: "clinical.field.note", family: "clinical.field.note",
};
const LABEL_LABEL: Record<BackgroundKind, TranslationKey> = {
  allergy: "clinical.field.allergen", medication: "clinical.field.medicine", condition: "clinical.field.illness",
  surgery: "clinical.field.operation", family: "clinical.field.family",
};

function ItemForm({ kind, initial, submitLabel, onSubmit, onCancel }: {
  kind: BackgroundKind; initial?: BackgroundItem; submitLabel: TranslationKey;
  onSubmit: (f: ItemFields, idempotencyKey: string) => Promise<void>; onCancel: () => void;
}) {
  const { t } = useI18n();
  const statuses = STATUSES[kind];
  const [label, setLabel] = useState(initial?.label ?? "");
  const [detail, setDetail] = useState(initial?.detail ?? "");
  const [year, setYear] = useState(initial?.year ? String(initial.year) : "");
  const [status, setStatus] = useState(initial?.status ?? statuses?.[0] ?? null);
  const [allergyType, setAllergyType] = useState<AllergyType>(initial?.allergyType ?? "drug");
  const [severity, setSeverity] = useState<Severity>(initial?.severity ?? "unknown");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const withYear = kind === "condition" || kind === "surgery" || kind === "medication";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const y = year.trim() ? Number(year) : null;
    if (y !== null && !Number.isInteger(y)) { setError("error.INVALID_YEAR"); return; }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ label, detail, year: y, status: kind === "allergy" ? null : status,
        allergyType: kind === "allergy" ? allergyType : null, severity: kind === "allergy" ? severity : null }, requestKey);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t(initial ? "edit.edit" : `clinical.add.${kind}`)}
      className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t(LABEL_LABEL[kind])} value={label} maxLength={200} required onChange={(e) => setLabel(e.target.value)} />
        <TextField label={t(DETAIL_LABEL[kind])} value={detail} maxLength={300} onChange={(e) => setDetail(e.target.value)} />
        {kind === "allergy" && (
          <>
            <SelectField label={t("clinical.field.allergyType")} value={allergyType} onChange={(e) => setAllergyType(e.target.value as AllergyType)}>
              {ALLERGY_TYPES.map((a) => <option key={a} value={a}>{t(`allergyType.${a}`)}</option>)}
            </SelectField>
            <SelectField label={t("clinical.field.severity")} value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
              {SEVERITIES.map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}
            </SelectField>
          </>
        )}
        {withYear && (
          <TextField label={t("clinical.field.year")} inputMode="numeric" value={year} maxLength={4} onChange={(e) => setYear(e.target.value)} />
        )}
        {statuses && (
          <SelectField label={t("clinical.field.status")} value={status ?? ""} onChange={(e) => setStatus(e.target.value)}>
            {statuses.map((s) => <option key={s} value={s}>{t(`itemStatus.${s}` as TranslationKey)}</option>)}
          </SelectField>
        )}
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t(submitLabel)}</Button>
      </div>
    </form>
  );
}
