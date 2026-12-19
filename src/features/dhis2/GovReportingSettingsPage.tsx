import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { canManageGovReports } from "./access";
import { createExampleForm, getReporting, saveForm, setOrgUnit, type Reporting, type Site } from "./api";
import { DataSetError, parseDataSet } from "./dhis2";

const DATA_SET_PATH = "/api/dataSets/<id>.json?fields=id,name,periodType,dataSetElements[dataElement[id,name,categoryCombo[categoryOptionCombos[id,name]]]]";

/** 11.12: Settings → Government reporting. Each site's DHIS2 org unit id, and the reporting forms. */
export function GovReportingSettingsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const organizationId = clinic?.organizationId;
  const [reporting, setReporting] = useState<Reporting | null>(null);
  const [loadError, setLoadError] = useState<TranslationKey | null>(null);
  const [formError, setFormError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    if (!organizationId) return;
    getReporting(organizationId).then((r) => { setReporting(r); setLoadError(null); },
      (caught: unknown) => setLoadError(errorMessageKey(caught)));
  }, [organizationId]);
  useEffect(load, [load]);

  if (clinic && !canManageGovReports(clinic.permissions)) return <Navigate to="/settings" replace />;

  async function run(make: () => Promise<{ id: string }>) {
    setBusy(true);
    setFormError(null);
    try {
      const form = await make();
      navigate(`/settings/government/forms/${form.id}`);
    } catch (caught) {
      setFormError(caught instanceof DataSetError ? (`dhis2.load.${caught.code}` as TranslationKey) : errorMessageKey(caught));
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function loadFile(file: File | undefined) {
    if (!file || !organizationId) return;
    await run(async () => {
      const set = parseDataSet(await file.text());
      return saveForm(organizationId, null, null, {
        name: set.name, data_set_uid: set.data_set_uid,
        lines: set.lines.map((l) => ({ ...l, rule: null })),
      }, newIdempotencyKey());
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">{t("settings.title")}</h1>
      <SettingsTabs />
      <div>
        <h2 className="text-xl font-bold">{t("dhis2.title")}</h2>
        <p className="mt-1 max-w-3xl text-muted">{t("dhis2.intro")}</p>
      </div>
      {loadError && <Alert>{t(loadError)}</Alert>}

      {reporting && organizationId && (
        <Card className="flex max-w-3xl flex-col gap-3 p-5" data-testid="org-units">
          <h3 className="text-lg font-bold">{t("dhis2.units.title")}</h3>
          <p className="text-sm text-muted">{t("dhis2.units.intro")}</p>
          {reporting.sites.map((s) => <OrgUnit key={s.id} organizationId={organizationId} site={s} />)}
        </Card>
      )}

      {reporting && organizationId && (
        <Card className="flex max-w-3xl flex-col gap-3 p-5" data-testid="forms">
          <h3 className="text-lg font-bold">{t("dhis2.forms.title")}</h3>
          <p className="text-sm text-muted">{t("dhis2.forms.intro")}</p>
          {reporting.forms.length === 0 && <p className="text-muted">{t("dhis2.forms.none")}</p>}
          <ul className="flex flex-col divide-y divide-line">
            {reporting.forms.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="form-row">
                <div>
                  <span className="font-semibold">{f.name}</span>{" "}
                  {f.is_example && <Badge tone="warning">{t("dhis2.forms.exampleBadge")}</Badge>}{" "}
                  {f.archived && <Badge tone="neutral">{t("dhis2.forms.archivedBadge")}</Badge>}
                  <p className="text-sm text-muted">{t("dhis2.forms.covered", { covered: f.covered, lines: f.lines })}</p>
                </div>
                <Link className="text-brand-hover underline" to={`/settings/government/forms/${f.id}`}>{t("dhis2.forms.edit")}</Link>
              </li>
            ))}
          </ul>
          {formError && <Alert>{t(formError)}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy} data-testid="start-example"
              onClick={() => void run(() => createExampleForm(organizationId, newIdempotencyKey()))}>
              {t("dhis2.forms.example")}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} data-testid="new-form"
              onClick={() => void run(() => saveForm(organizationId, null, null,
                { name: t("dhis2.forms.newName"), data_set_uid: null, lines: [] }, newIdempotencyKey()))}>
              {t("dhis2.forms.new")}
            </Button>
          </div>
          <label className="flex flex-col gap-1.5 text-sm font-semibold">
            {t("dhis2.forms.load")}
            <input ref={fileInput} type="file" accept=".json,application/json" disabled={busy} data-testid="data-set-file"
              className="text-sm font-normal" onChange={(e) => void loadFile(e.target.files?.[0])} />
          </label>
          <p className="text-[13px] text-muted wrap-anywhere">{t("dhis2.forms.loadHint", { path: DATA_SET_PATH })}</p>
        </Card>
      )}
    </div>
  );
}

function OrgUnit({ organizationId, site }: { organizationId: string; site: Site }) {
  const { t } = useI18n();
  const [value, setValue] = useState(site.dhis2_org_unit ?? "");
  const [saved, setSaved] = useState(site.dhis2_org_unit ?? "");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const answer = await setOrgUnit(organizationId, site.id, value.trim() || null, newIdempotencyKey());
      setSaved(answer.dhis2_org_unit ?? "");
      setValue(answer.dhis2_org_unit ?? "");
      setDone(true);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid={`org-unit-${site.code}`}>
      <div className="min-w-64 flex-1">
        <TextField label={t("dhis2.units.label", { site: `${site.name} (${site.code})` })} value={value} maxLength={11}
          autoComplete="off" spellCheck={false} error={error ? t(error) : null}
          onChange={(e) => { setValue(e.target.value); setDone(false); }} />
      </div>
      <Button type="submit" size="sm" variant="secondary" disabled={busy || value.trim() === saved}>{t("common.save")}</Button>
      {done && <p role="status" className="text-sm text-success">{t("dhis2.units.saved")}</p>}
    </form>
  );
}
