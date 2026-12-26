import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { listServices, type Service } from "@/features/billing/services-api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  canSeeLab, createLabTest, listLabTests, PARAMETER_KINDS, RANGE_SEXES, SAMPLE_TYPES, SECTIONS, updateLabTest,
  type LabParameter, type LabTest, type LabTestDefinition, type ParameterKind, type RangeSex, type SampleType, type Section,
} from "./api";
import { parameterKey } from "./lab-format";
import { convertValue, isListedUnit, roundForUnit, UNIT_GROUPS, unitsOf } from "./lab-units";

/** Form state: numbers are kept as typed (comma or point) until saving. Ages are shown in years. */
interface RangeDraft { sex: RangeSex; fromYears: string; toYears: string; low: string; high: string; criticalLow: string; criticalHigh: string }
interface ParamDraft { key: string; name: string; kind: ParameterKind; unit: string; decimals: string; ranges: RangeDraft[];
  choices: string; abnormal: string[] }

const YEAR = 365;
const show = (n: number | null) => (n === null ? "" : String(n));
const years = (days: number | null) => (days === null ? "" : String(Math.round((days / YEAR) * 10) / 10));
const toDraft = (p: LabParameter): ParamDraft => ({
  key: p.key, name: p.name, kind: p.kind, unit: p.unit ?? "", decimals: String(p.decimals ?? 0),
  ranges: (p.ranges ?? []).map((r) => ({ sex: r.sex, fromYears: r.ageFromDays ? years(r.ageFromDays) : "", toYears: years(r.ageToDays),
    low: show(r.low), high: show(r.high), criticalLow: show(r.criticalLow), criticalHigh: show(r.criticalHigh) })),
  choices: (p.choices ?? []).join(", "), abnormal: p.abnormal ?? [],
});
const splitChoices = (text: string) => [...new Set(text.split(",").map((c) => c.trim()).filter(Boolean))];

class FormError extends Error {
  constructor(readonly key: TranslationKey) { super(key); }
}
const parse = (text: string): number | null => {
  const v = text.trim().replace(",", ".");
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new FormError("error.INVALID_RANGE");
  return n;
};
const fromDraft = (p: ParamDraft): LabParameter => {
  if (p.kind === "number") {
    return { key: p.key, name: p.name.trim(), kind: "number", unit: p.unit.trim(), decimals: Number(p.decimals) || 0,
      ranges: p.ranges.map((r) => {
        const from = parse(r.fromYears);
        const to = parse(r.toYears);
        return { sex: r.sex, ageFromDays: from === null ? 0 : Math.round(from * YEAR), ageToDays: to === null ? null : Math.round(to * YEAR),
          low: parse(r.low), high: parse(r.high), criticalLow: parse(r.criticalLow), criticalHigh: parse(r.criticalHigh) };
      }) };
  }
  if (p.kind === "choice") {
    const choices = splitChoices(p.choices);
    return { key: p.key, name: p.name.trim(), kind: "choice", choices, abnormal: p.abnormal.filter((a) => choices.includes(a)) };
  }
  return { key: p.key, name: p.name.trim(), kind: "text" };
};

/** Results typed without leaving the name field get their key when saving. */
function withKeys(params: ParamDraft[]): ParamDraft[] {
  const taken = params.map((p) => p.key).filter(Boolean);
  return params.map((p) => {
    if (p.key) return p;
    const key = parameterKey(p.name, taken);
    taken.push(key);
    return { ...p, key };
  });
}

/** 06.01 / 06.02 / 06.09: add or change a test, what it measures, units, reference ranges and billing service. */
/** The list this editor belongs to: the Laboratory's catalogue tab or Settings → Lab tests. */
const useCatalogueBase = () => (useLocation().pathname.startsWith("/lab/catalog") ? "/lab/catalog" : "/settings/lab-tests");

export function LabTestPage() {
  const { t } = useI18n();
  const base = useCatalogueBase();
  const { testId } = useParams();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const ready = useI18nArea("ops");
  const [test, setTest] = useState<LabTest | null | undefined>(testId ? undefined : null);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!organizationId) return;
    listServices(organizationId).then((list) => setServices(list.filter((s) => s.category === "laboratory")), () => setServices([]));
    if (testId) {
      listLabTests(organizationId, true).then((list) => {
        const found = list.find((x) => x.id === testId);
        if (found) setTest(found); else setError("error.NOT_FOUND");
      }, (caught: unknown) => setError(errorMessageKey(caught)));
    }
  }, [organizationId, testId]);

  if (clinic && !canSeeLab(clinic.permissions)) return <Navigate to="/today" replace />;
  // The unit list's texts (UAT-55) are with the lab's other texts.
  if (!ready) return null;
  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <Link to={base} className="inline-flex min-h-11 items-center self-start text-sm text-brand-hover underline">{t("lab.tests.back")}</Link>
      {error && <Alert>{t(error)}</Alert>}
      {test === undefined && !error && <p className="text-muted">{t("common.loading")}</p>}
      {test !== undefined && organizationId && (
        <TestForm key={test ? `${test.id}-${test.rowVersion}` : "new"} organizationId={organizationId} test={test} services={services}
          canManage={clinic?.permissions.has("lab.catalog.manage") ?? false} justSaved={justSaved}
          onSaved={(x) => { setTest(x); setJustSaved(true); }} />
      )}
    </div>
  );
}

function TestForm({ organizationId, test, services, canManage, justSaved, onSaved }: {
  organizationId: string; test: LabTest | null; services: Service[]; canManage: boolean; justSaved: boolean;
  onSaved: (t: LabTest) => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const base = useCatalogueBase();
  // UAT-48: "Create the test" from a priced lab service that has none comes with the service and its name.
  const [search] = useSearchParams();
  const [name, setName] = useState(test?.name ?? (search.get("name") ?? "").slice(0, 120));
  const [code, setCode] = useState(test?.code ?? "");
  const [section, setSection] = useState<Section>(test?.section ?? "haematology");
  const [sampleType, setSampleType] = useState<SampleType>(test?.sampleType ?? "blood");
  const [hours, setHours] = useState(test?.turnaroundHours ? String(test.turnaroundHours) : "");
  const [serviceId, setServiceId] = useState(test?.serviceId ?? (test ? "" : search.get("service") ?? ""));
  const [params, setParams] = useState<ParamDraft[]>(test?.parameters.map(toDraft) ?? []);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const [saved, setSaved] = useState(justSaved);
  const fmt = locale === "fr" ? "fr-CM" : "en-CM";
  const disabled = !canManage;

  function definition(): LabTestDefinition {
    const h = hours.trim() ? Number(hours) : null;
    if (h !== null && !Number.isInteger(h)) throw new FormError("error.INVALID_REQUEST");
    return { name, code: code.trim() || null, section, sampleType, turnaroundHours: h, serviceId: serviceId || null,
      parameters: withKeys(params).map(fromDraft) };
  }

  async function save(archived: boolean, event?: FormEvent) {
    event?.preventDefault();
    setError(null);
    setSaved(false);
    let d: LabTestDefinition;
    try {
      d = definition();
    } catch (caught) {
      setError(caught instanceof FormError ? caught.key : "error.INVALID_REQUEST");
      return;
    }
    setBusy(true);
    try {
      const result = test ? await updateLabTest(organizationId, test, d, archived, requestKey)
        : await createLabTest(organizationId, d, requestKey);
      setSaved(true);
      if (test) onSaved(result); else void navigate(`${base}/${result.id}`, { replace: true });
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  const change = (i: number, patch: Partial<ParamDraft>) => setParams(params.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const addParam = () => setParams([...params, { key: "", name: "", kind: "number", unit: "", decimals: "0", ranges: [], choices: "", abnormal: [] }]);
  const linked = services.find((s) => s.id === serviceId);

  return (
    <form onSubmit={(e) => void save(test?.archived ?? false, e)} aria-label={test ? test.name : t("lab.tests.add")} className="flex flex-col gap-5">
      <PageHeader title={test ? test.name : t("lab.tests.add")}>
        {test?.archived && <p className="w-full font-semibold text-danger">{t("lab.test.isArchived")}</p>}
        {!canManage && <p className="w-full text-muted">{t("lab.test.readOnly")}</p>}
      </PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {saved && <p role="status" className="font-semibold text-success">{t("lab.test.saved")}</p>}
      <fieldset disabled={disabled} className="contents">
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <TextField label={t("lab.test.name")} value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
          <TextField label={t("lab.test.code")} hint={t("lab.test.codeHint")} value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} />
          <SelectField label={t("lab.test.section")} value={section} onChange={(e) => setSection(e.target.value as Section)}>
            {SECTIONS.map((s) => <option key={s} value={s}>{t(`lab.section.${s}`)}</option>)}
          </SelectField>
          <SelectField label={t("lab.test.sample")} value={sampleType} onChange={(e) => setSampleType(e.target.value as SampleType)}>
            {SAMPLE_TYPES.map((s) => <option key={s} value={s}>{t(`lab.sample.${s}`)}</option>)}
          </SelectField>
          <TextField label={t("lab.test.hours")} hint={t("lab.test.hoursHint")} inputMode="numeric" value={hours} maxLength={3}
            onChange={(e) => setHours(e.target.value)} />
          <SelectField label={t("lab.test.service")} hint={t("lab.test.serviceHint")} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">{t("lab.test.noService")}</option>
            {services.filter((s) => !s.archived || s.id === serviceId).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}{s.amountMinor !== null ? ` · ${format(money(s.amountMinor, s.currency ?? "XAF"), fmt)}` : ""}
              </option>
            ))}
          </SelectField>
          {test?.serviceId && !linked && test.serviceName && (
            <p className="text-sm text-muted sm:col-span-2">{t("lab.test.linkedTo", { name: test.serviceName })}</p>
          )}
        </Card>

        <section aria-labelledby="results-title" className="flex flex-col gap-3">
          <div>
            <h2 id="results-title" className="text-lg font-bold">{t("lab.test.resultsTitle")}</h2>
            <p className="text-sm text-muted">{t("lab.test.resultsIntro")}</p>
          </div>
          {params.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("lab.test.noResults")}</p>}
          {params.map((p, i) => (
            <ParameterCard key={i} index={i} p={p} disabled={disabled}
              onChange={(patch) => change(i, patch)}
              onNameBlur={() => { if (!p.key && p.name.trim()) change(i, { key: parameterKey(p.name, params.map((x) => x.key)) }); }}
              onRemove={() => setParams(params.filter((_, j) => j !== i))} />
          ))}
          {canManage && params.length < 30 && (
            <Button variant="secondary" className="self-start" onClick={addParam}>{t("lab.test.addResult")}</Button>
          )}
        </section>
      </fieldset>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>{t(test ? "common.save" : "lab.test.create")}</Button>
          {test && (
            <Button variant="secondary" disabled={busy} onClick={() => void save(!test.archived)}>
              {t(test.archived ? "lab.test.restore" : "lab.test.archive")}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

function ParameterCard({ index, p, disabled, onChange, onNameBlur, onRemove }: {
  index: number; p: ParamDraft; disabled: boolean; onChange: (patch: Partial<ParamDraft>) => void; onNameBlur: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const choices = splitChoices(p.choices);
  const label = p.name.trim() || t("lab.test.resultN", { n: index + 1 });
  const setRange = (j: number, patch: Partial<RangeDraft>) => onChange({ ranges: p.ranges.map((r, k) => (k === j ? { ...r, ...patch } : r)) });
  const [unitNote, setUnitNote] = useState<{ from: string; to: string; converted: boolean } | null>(null);
  /** UAT-55: a new unit converts the normal and critical values with it, when the two units convert. */
  function changeUnit(to: string) {
    const from = p.unit;
    if (!from || !to || from === to || p.ranges.length === 0) { onChange({ unit: to }); setUnitNote(null); return; }
    let converted = true;
    const conv = (v: string) => {
      const n = Number(v.trim().replace(",", "."));
      if (v.trim() === "" || !Number.isFinite(n)) return v;
      const c = convertValue(n, from, to, `${p.key} ${p.name}`);
      if (c === null) { converted = false; return v; }
      return String(roundForUnit(c));
    };
    const ranges = p.ranges.map((r) => ({ ...r, low: conv(r.low), high: conv(r.high), criticalLow: conv(r.criticalLow), criticalHigh: conv(r.criticalHigh) }));
    onChange(converted ? { unit: to, ranges } : { unit: to });
    setUnitNote({ from, to, converted });
  }
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="lab-parameter" role="group" aria-label={label}>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_1fr]">
        <TextField label={t("lab.param.name")} value={p.name} maxLength={80} required onChange={(e) => onChange({ name: e.target.value })}
          onBlur={onNameBlur} />
        <SelectField label={t("lab.param.kind")} value={p.kind} onChange={(e) => onChange({ kind: e.target.value as ParameterKind })}>
          {PARAMETER_KINDS.map((k) => <option key={k} value={k}>{t(`lab.kind.${k}`)}</option>)}
        </SelectField>
        {p.kind === "number" && (
          <>
            <SelectField label={t("lab.param.unit")} value={p.unit} onChange={(e) => changeUnit(e.target.value)}>
              <option value="">{t("lab.param.unitNone")}</option>
              {!isListedUnit(p.unit) && <option value={p.unit}>{t("lab.param.unitOld", { unit: p.unit })}</option>}
              {UNIT_GROUPS.map((g) => (
                <optgroup key={g} label={t(`lab.param.unitGroup.${g}`)}>
                  {unitsOf(g).map((u) => <option key={u} value={u}>{u}</option>)}
                </optgroup>
              ))}
            </SelectField>
            <SelectField label={t("lab.param.decimals")} value={p.decimals} onChange={(e) => onChange({ decimals: e.target.value })}>
              {["0", "1", "2", "3"].map((d) => <option key={d} value={d}>{d}</option>)}
            </SelectField>
          </>
        )}
      </div>
      {p.kind === "choice" && (
        <div className="flex flex-col gap-2">
          <TextField label={t("lab.param.choices")} hint={t("lab.param.choicesHint")} value={p.choices}
            onChange={(e) => onChange({ choices: e.target.value })} />
          {choices.length > 0 && (
            <fieldset className="flex flex-wrap items-center gap-3 text-sm">
              <legend className="mb-1 font-semibold">{t("lab.param.abnormal")}</legend>
              {choices.map((c) => (
                <label key={c} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={p.abnormal.includes(c)}
                    onChange={(e) => onChange({ abnormal: e.target.checked ? [...p.abnormal, c] : p.abnormal.filter((a) => a !== c) })} />
                  {c}
                </label>
              ))}
            </fieldset>
          )}
        </div>
      )}
      {p.kind === "number" && unitNote && (
        <p className={`text-sm ${unitNote.converted ? "text-ink" : "text-danger"}`} role="status" data-testid="lab-unit-note">
          {t(unitNote.converted ? "lab.param.unitConverted" : "lab.param.unitNotConverted", { from: unitNote.from, to: unitNote.to })}
        </p>
      )}
      {p.kind === "number" && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("lab.range.title")}</h3>
          {p.ranges.length === 0 && <p className="text-sm text-muted">{t("lab.range.none")}</p>}
          {p.ranges.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="lab-ranges">
                <thead className="text-left text-muted">
                  <tr>
                    {(["sex", "fromYears", "toYears", "low", "high", "criticalLow", "criticalHigh"] as const).map((h) => (
                      <th key={h} className="px-1 py-1 font-medium">{t(`lab.range.${h}`)}</th>
                    ))}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {p.ranges.map((r, j) => (
                    <tr key={j}>
                      <td className="px-1 py-1">
                        <select aria-label={t("lab.range.sexOf", { n: j + 1 })} value={r.sex} className="min-h-10 rounded-[10px] border-2 border-line-strong bg-surface px-2"
                          onChange={(e) => setRange(j, { sex: e.target.value as RangeSex })}>
                          {RANGE_SEXES.map((s) => <option key={s} value={s}>{t(`lab.sex.${s}`)}</option>)}
                        </select>
                      </td>
                      {(["fromYears", "toYears", "low", "high", "criticalLow", "criticalHigh"] as const).map((f) => (
                        <td key={f} className="px-1 py-1">
                          <input aria-label={t(`lab.range.${f}Of`, { n: j + 1 })} inputMode="decimal" value={r[f]} maxLength={12}
                            className="min-h-10 w-20 rounded-[10px] border-2 border-line-strong bg-surface px-2 tabular-nums"
                            onChange={(e) => setRange(j, { [f]: e.target.value })} />
                        </td>
                      ))}
                      <td className="px-1 py-1">
                        {!disabled && (
                          <button type="button" className="text-danger underline" aria-label={t("lab.range.removeOf", { n: j + 1 })}
                            onClick={() => onChange({ ranges: p.ranges.filter((_, k) => k !== j) })}>{t("lab.range.remove")}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!disabled && p.ranges.length < 10 && (
            <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline"
              onClick={() => onChange({ ranges: [...p.ranges, { sex: "any", fromYears: "", toYears: "", low: "", high: "", criticalLow: "", criticalHigh: "" }] })}>
              {t("lab.range.add")}
            </button>
          )}
        </div>
      )}
      {!disabled && (
        <button type="button" className="self-end text-sm text-danger underline" onClick={onRemove}>{t("lab.param.remove", { name: label })}</button>
      )}
    </Card>
  );
}
