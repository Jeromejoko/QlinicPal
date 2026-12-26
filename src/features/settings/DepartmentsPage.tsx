import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  createDepartment, createSpecialty, loadDepartmentsAndSpecialties, updateDepartment, updateSpecialty, type LabelItem,
} from "./departments-api";
import { SettingsTabs } from "./SettingsTabs";

/** Suggestions shown as one-click additions, in the language of the screen. Clinics type their own too. */
const DEPARTMENT_SUGGESTIONS: TranslationKey[] = [
  "dept.suggest.reception", "dept.suggest.consultation", "dept.suggest.nursing", "dept.suggest.lab",
  "dept.suggest.pharmacy", "dept.suggest.maternity",
];
const SPECIALTY_SUGGESTIONS: TranslationKey[] = [
  "spec.suggest.general", "spec.suggest.pediatrics", "spec.suggest.gynecology", "spec.suggest.internal",
  "spec.suggest.surgery", "spec.suggest.ent", "spec.suggest.ophthalmology", "spec.suggest.dermatology",
];

/** 01.09: departments of each site and the clinic's specialties. Owners and clinic admins only. */
export function DepartmentsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const [data, setData] = useState<Awaited<ReturnType<typeof loadDepartmentsAndSpecialties>> | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await loadDepartmentsAndSpecialties(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !clinic.permissions.has("clinic.settings.manage")) return <Navigate to="/today" replace />;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {!data && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && organizationId && (
        <>
          {data.sites.map((site) => (
            <LabelList
              key={site.id}
              title={data.sites.length === 1 ? t("dept.title") : t("dept.titleForSite", { site: site.name })}
              intro={t("dept.intro")}
              addLabel={t("dept.add")}
              emptyText={t("dept.empty")}
              suggestions={DEPARTMENT_SUGGESTIONS}
              items={data.departments.filter((d) => d.facilityId === site.id)}
              onCreate={(name, key) => createDepartment(organizationId, site.id, name, key)}
              onUpdate={(item, name, archived, key) => updateDepartment(organizationId, item, name, archived, key)}
              onChanged={refresh}
            />
          ))}
          <LabelList
            title={t("spec.title")}
            intro={t("spec.intro")}
            addLabel={t("spec.add")}
            emptyText={t("spec.empty")}
            suggestions={SPECIALTY_SUGGESTIONS}
            items={data.specialties}
            onCreate={(name, key) => createSpecialty(organizationId, name, key)}
            onUpdate={(item, name, archived, key) => updateSpecialty(organizationId, item, name, archived, key)}
            onChanged={refresh}
          />
        </>
      )}
    </div>
  );
}

interface LabelListProps {
  title: string;
  intro: string;
  addLabel: string;
  emptyText: string;
  suggestions: TranslationKey[];
  items: LabelItem[];
  onCreate: (name: string, key: string) => Promise<void>;
  onUpdate: (item: LabelItem, name: string, archived: boolean, key: string) => Promise<void>;
  onChanged: () => Promise<void>;
}

function LabelList({ title, intro, addLabel, emptyText, suggestions, items, onCreate, onUpdate, onChanged }: LabelListProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const active = items.filter((i) => !i.archived);
  const archived = items.filter((i) => i.archived);
  const taken = new Set(active.map((i) => i.name.toLocaleLowerCase()));
  const offered = suggestions.map((k) => t(k)).filter((s) => !taken.has(s.toLocaleLowerCase()));

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChanged();
      return true;
    } catch (caught) {
      setError(errorMessageKey(caught));
      if (errorMessageKey(caught) === "error.CONFLICT") await onChanged();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(value: string) {
    if (value.trim().length < 2) return setError("error.INVALID_NAME");
    if (await act(() => onCreate(value, newIdempotencyKey()))) setName("");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void add(name);
  }

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      <p className="mt-1 text-sm text-muted">{intro}</p>
      {error && <div className="mt-4"><Alert>{t(error)}</Alert></div>}

      <ul className="mt-4 divide-y divide-line-soft border-y border-line-soft">
        {active.length === 0 && <li className="py-3 text-[15px] text-muted">{emptyText}</li>}
        {active.map((item) =>
          editing === item.id ? (
            <RenameRow key={item.id} item={item} busy={busy} onCancel={() => setEditing(null)}
              onSave={async (newName) => {
                if (await act(() => onUpdate(item, newName, false, newIdempotencyKey()))) setEditing(null);
              }} />
          ) : (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <span className="text-[15px]">{item.name}</span>
              <span className="flex gap-2">
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => setEditing(item.id)}
                  aria-label={`${t("common.rename")} ${item.name}`}>
                  {t("common.rename")}
                </Button>
                <Button variant="secondary" size="sm" disabled={busy}
                  aria-label={`${t("common.archive")} ${item.name}`}
                  onClick={() => void act(() => onUpdate(item, item.name, true, newIdempotencyKey()))}>
                  {t("common.archive")}
                </Button>
              </span>
            </li>
          ),
        )}
      </ul>

      <form onSubmit={submit} noValidate className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[1_1_16rem]">
          <TextField label={addLabel} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} disabled={busy} />
        </div>
        <Button type="submit" disabled={busy || !name.trim()}>{t("common.add")}</Button>
      </form>

      {offered.length > 0 && (
        <div className="mt-4">
          <p className="text-[13px] text-muted">{t("dept.suggestions")}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {offered.map((suggestion) => (
              <button key={suggestion} type="button" disabled={busy} onClick={() => void add(suggestion)}
                className="min-h-9 rounded-full border border-line-strong bg-surface px-3 text-[13px] hover:bg-brand-soft disabled:text-muted">
                + {suggestion}
              </button>
            ))}
          </div>
        </div>
      )}

      {archived.length > 0 && (
        <div className="mt-5">
          <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:text-brand-hover"
            aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
            {t("dept.archivedToggle", { count: archived.length })}
          </button>
          {showArchived && (
            <ul className="mt-2 divide-y divide-line-soft">
              {archived.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="text-[15px] text-muted">{item.name}</span>
                  <Button variant="secondary" size="sm" disabled={busy} aria-label={`${t("common.restore")} ${item.name}`}
                    onClick={() => void act(() => onUpdate(item, item.name, false, newIdempotencyKey()))}>
                    {t("common.restore")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

function RenameRow({ item, busy, onSave, onCancel }: {
  item: LabelItem; busy: boolean; onSave: (name: string) => Promise<void>; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(item.name);
  return (
    <li className="py-2.5">
      <form className="flex flex-wrap items-end gap-2" noValidate
        onSubmit={(e) => { e.preventDefault(); void onSave(value); }}>
        <div className="min-w-0 flex-[1_1_14rem]">
          <TextField label={t("common.newName", { name: item.name })} value={value} maxLength={100} autoFocus
            onChange={(e) => setValue(e.target.value)} disabled={busy} />
        </div>
        <Button type="submit" size="sm" disabled={busy || !value.trim()}>{t("common.save")}</Button>
        <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={busy}>{t("common.cancel")}</Button>
      </form>
    </li>
  );
}
