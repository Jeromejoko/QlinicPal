import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { listLabTests, type LabTest } from "@/features/lab/api";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { canManageGovReports } from "./access";
import { archiveForm, COUNTERS, getForm, RULE_VISIT_TYPES, saveForm, type Counter, type Form } from "./api";
import { emptyDraft, ruleSummary, toDraft, toLine, toRule, type DraftLine } from "./rules";

/** 11.12: one reporting form: its name, its DHIS2 data set, and its lines with how each is counted. */
export function FormEditorPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const { formId = "" } = useParams();
  const organizationId = clinic?.organizationId;
  const [form, setForm] = useState<Form | null>(null);
  const [name, setName] = useState("");
  const [dataSet, setDataSet] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [tests, setTests] = useState<LabTest[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const show = useCallback((f: Form) => {
    setForm(f);
    setName(f.name);
    setDataSet(f.data_set_uid ?? "");
    setLines(f.lines.map(toDraft));
  }, []);
  useEffect(() => {
    if (!organizationId) return;
    getForm(organizationId, formId).then(show, (caught: unknown) => setError(errorMessageKey(caught)));
    listLabTests(organizationId).then(setTests, () => setTests([]));
  }, [organizationId, formId, show]);

  if (clinic && !canManageGovReports(clinic.permissions)) return <Navigate to="/settings" replace />;

  const change = (key: string, patch: Partial<DraftLine>) => {
    setSaved(false);
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };
  const move = (index: number, by: number) => {
    setSaved(false);
    setLines((all) => {
      const copy = [...all];
      copy.splice(index + by, 0, ...copy.splice(index, 1));
      return copy;
    });
  };

  async function save() {
    if (!organizationId || !form) return;
    setBusy(true);
    setError(null);
    try {
      show(await saveForm(organizationId, form.id, form.row_version,
        { name: name.trim(), data_set_uid: dataSet.trim() || null, lines: lines.map(toLine) }, newIdempotencyKey()));
      setSaved(true);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }
  async function archive(archived: boolean) {
    if (!organizationId || !form) return;
    setBusy(true);
    setError(null);
    try {
      const f = await archiveForm(organizationId, form.id, form.row_version, archived, newIdempotencyKey());
      setForm(f);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      <Link to="/settings/government" className="text-brand-hover underline">{t("dhis2.form.back")}</Link>
      {!form && error && <Alert>{t(error)}</Alert>}
      {form && (
        <form className="flex max-w-4xl flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold">{t("dhis2.form.title")}</h2>
            {form.is_example && <Badge tone="warning">{t("dhis2.forms.exampleBadge")}</Badge>}
            {form.archived && <Badge tone="neutral">{t("dhis2.forms.archivedBadge")}</Badge>}
          </div>
          {form.is_example && <Alert tone="info">{t("dhis2.form.exampleNote")}</Alert>}
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("dhis2.form.name")} value={name} maxLength={120} required
              onChange={(e) => { setName(e.target.value); setSaved(false); }} />
            <TextField label={t("dhis2.form.dataSet")} value={dataSet} maxLength={11} spellCheck={false} autoComplete="off"
              onChange={(e) => { setDataSet(e.target.value); setSaved(false); }} />
          </div>
          <h3 className="text-lg font-bold">{t("dhis2.form.lines")}</h3>
          <p className="text-sm text-muted">{t("dhis2.form.pastReports")}</p>
          {lines.length === 0 && <p className="text-muted">{t("dhis2.form.noLines")}</p>}
          <ol className="flex flex-col gap-3">
            {lines.map((l, i) => (
              <li key={l.key}>
                <LineEditor line={l} index={i} count={lines.length} tests={tests} onChange={(p) => change(l.key, p)}
                  onMove={(by) => move(i, by)} onRemove={() => { setSaved(false); setLines((all) => all.filter((x) => x.key !== l.key)); }} />
              </li>
            ))}
          </ol>
          <div>
            <Button size="sm" variant="secondary" data-testid="add-line" disabled={lines.length >= 500}
              onClick={() => { setSaved(false); setLines((all) => [...all, emptyDraft()]); }}>
              {t("dhis2.form.addLine")}
            </Button>
          </div>
          {error && <Alert>{t(error)}</Alert>}
          {saved && <p role="status" className="text-success">{t("dhis2.form.saved")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy} data-testid="save-form">{t("dhis2.form.save")}</Button>
            <Button variant="secondary" disabled={busy} onClick={() => void archive(!form.archived)}>
              {form.archived ? t("dhis2.form.unarchive") : t("dhis2.form.archive")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function LineEditor({ line, index, count, tests, onChange, onMove, onRemove }: {
  line: DraftLine; index: number; count: number; tests: LabTest[];
  onChange: (patch: Partial<DraftLine>) => void; onMove: (by: number) => void; onRemove: () => void;
}) {
  const { t } = useI18n();
  let summary: string;
  try {
    summary = ruleSummary(toRule(line), t);
  } catch {
    summary = t("error.INVALID_RULE");
  }
  const toggle = <V extends string>(list: V[], value: V) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  const check = "size-5 accent-brand";
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="line">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1">
          <TextField label={t("dhis2.form.lineName", { n: index + 1 })} value={line.name} maxLength={200} required
            onChange={(e) => onChange({ name: e.target.value })} />
        </div>
        <Button size="sm" variant="secondary" disabled={index === 0} onClick={() => onMove(-1)} aria-label={t("dhis2.form.up")}>↑</Button>
        <Button size="sm" variant="secondary" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={t("dhis2.form.down")}>↓</Button>
        <Button size="sm" variant="secondary" onClick={onRemove}>{t("dhis2.form.remove")}</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("dhis2.form.de")} value={line.de} maxLength={11} spellCheck={false} autoComplete="off"
          onChange={(e) => onChange({ de: e.target.value })} />
        <TextField label={t("dhis2.form.coc")} value={line.coc} maxLength={11} spellCheck={false} autoComplete="off"
          onChange={(e) => onChange({ coc: e.target.value })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t("dhis2.rule.counter")} value={line.counter} data-testid="counter"
          onChange={(e) => onChange({ counter: e.target.value as Counter | "" })}>
          <option value="">{t("dhis2.rule.byHand")}</option>
          {COUNTERS.map((c) => <option key={c} value={c}>{t(`dhis2.counter.${c}`)}</option>)}
        </SelectField>
        {line.counter && (
          <SelectField label={t("dhis2.rule.sex")} value={line.sex} onChange={(e) => onChange({ sex: e.target.value as DraftLine["sex"] })}>
            <option value="">{t("dhis2.rule.sexAny")}</option>
            <option value="female">{t("patients.sex.female")}</option>
            <option value="male">{t("patients.sex.male")}</option>
          </SelectField>
        )}
      </div>
      {line.counter && (
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label={t("dhis2.rule.ageFrom")} inputMode="numeric" value={line.ageFrom} onChange={(e) => onChange({ ageFrom: e.target.value })} />
          <TextField label={t("dhis2.rule.ageTo")} inputMode="numeric" value={line.ageTo} onChange={(e) => onChange({ ageTo: e.target.value })} />
          <SelectField label={t("dhis2.rule.unit")} value={line.ageUnit} onChange={(e) => onChange({ ageUnit: e.target.value as DraftLine["ageUnit"] })}>
            <option value="years">{t("dhis2.rule.years")}</option>
            <option value="months">{t("dhis2.rule.months")}</option>
          </SelectField>
        </div>
      )}
      {line.counter === "visits" && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-semibold">{t("dhis2.rule.visitTypes")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {RULE_VISIT_TYPES.map((v) => (
              <label key={v} className="flex min-h-11 items-center gap-2 text-[15px]">
                <input type="checkbox" className={check} checked={line.visitTypes.includes(v)}
                  onChange={() => onChange({ visitTypes: toggle(line.visitTypes, v) })} />
                {t(`visitType.${v}`)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {line.counter === "diagnoses" && (
        <div className="flex flex-col gap-2">
          <TextField label={t("dhis2.rule.icd10")} value={line.icd10} spellCheck={false} onChange={(e) => onChange({ icd10: e.target.value })} />
          <label className="flex min-h-11 items-center gap-2 text-[15px]">
            <input type="checkbox" className={check} checked={line.confirmed} onChange={(e) => onChange({ confirmed: e.target.checked })} />
            {t("dhis2.rule.confirmed")}
          </label>
        </div>
      )}
      {line.counter === "lab_tests" && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-semibold">{t("dhis2.rule.tests")}</legend>
          {line.testIds.length === 0 && <p className="text-[13px] text-danger">{t("dhis2.rule.noTests")}</p>}
          <div className="flex max-h-56 flex-col overflow-y-auto">
            {tests.map((test) => (
              <label key={test.id} className="flex min-h-11 items-center gap-2 text-[15px]">
                <input type="checkbox" className={check} checked={line.testIds.includes(test.id)}
                  onChange={() => onChange({ testIds: toggle(line.testIds, test.id) })} />
                {test.name}{test.code ? ` (${test.code})` : ""}
              </label>
            ))}
          </div>
          <label className="flex min-h-11 items-center gap-2 text-[15px]">
            <input type="checkbox" className={check} checked={line.positive} onChange={(e) => onChange({ positive: e.target.checked })} />
            {t("dhis2.rule.positive")}
          </label>
        </fieldset>
      )}
      {line.counter === "referrals" && (
        <div className="flex flex-wrap gap-x-4">
          {(["referred", "transferred"] as const).map((o) => (
            <label key={o} className="flex min-h-11 items-center gap-2 text-[15px]">
              <input type="checkbox" className={check} checked={line.outcomes.includes(o)}
                onChange={() => onChange({ outcomes: toggle(line.outcomes, o) })} />
              {t(`dhis2.rule.${o}`)}
            </label>
          ))}
        </div>
      )}
      <p className="text-sm text-muted" data-testid="rule-summary">{summary}</p>
    </Card>
  );
}
