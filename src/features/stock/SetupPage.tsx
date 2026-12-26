import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { loadSites, type Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  ALL_KINDS, loadSetup, LOCATION_KINDS, parseQuantity, saveCategory, saveItem, saveLocation, type Item, type LocationKind, type Setup,
} from "./api";
import { canSetUpStock, useQuantity } from "./helpers";
import { StockTabs } from "./StockTabs";

/** 08.01-08.03: the items the clinic keeps, where it keeps them, and their categories. */
export function SetupPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canSetUpStock(clinic?.permissions);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then(setSetup, (caught: unknown) => setError(errorMessageKey(caught)));
    loadSites(organizationId).then(setSites, () => setSites([]));
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  const upsert = <T extends { id: string }>(list: T[], x: T) => (list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : [...list, x]);

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {setup && organizationId && (
        <>
          {/* Backlog task 13: the pharmacist and the lab technician see only their own kinds of item. */}
          {setup.kinds.length < ALL_KINDS.length && (
            <Alert tone="info">{t(setup.kinds.includes("medicine") ? "stock.scopeMedicine" : "stock.scopeLab")}</Alert>
          )}
          <Items organizationId={organizationId} setup={setup}
            onSaved={(i) => setSetup((s) => s && { ...s, items: upsert(s.items, i) })} />
          {setup.canManage && (
            <>
              <Locations organizationId={organizationId} setup={setup} sites={sites}
                onSaved={(l) => setSetup((s) => s && { ...s, locations: upsert(s.locations, l) })} />
              <Categories organizationId={organizationId} setup={setup}
                onSaved={(c) => setSetup((s) => s && { ...s, categories: upsert(s.categories, c) })} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function useSaver() {
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  async function run<T>(action: () => Promise<T>, after: (x: T) => void) {
    setBusy(true);
    setError(null);
    try {
      after(await action());
      return true;
    } catch (caught) {
      setError(errorMessageKey(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { error, setError, busy, run };
}

function Items({ organizationId, setup, onSaved }: { organizationId: string; setup: Setup; onSaved: (i: Item) => void }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const [editing, setEditing] = useState<Item | "new" | null>(null);
  return (
    <Card className="flex flex-col gap-4 p-5" role="region" aria-label={t("stock.itemsTitle")}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-lg font-bold">{t("stock.itemsTitle")}</h2>
        {editing === null && setup.addKinds.length > 0 &&
          <Button size="sm" onClick={() => setEditing("new")}>{t("stock.newItem")}</Button>}
      </div>
      {editing !== null && (
        <ItemForm key={editing === "new" ? "new" : editing.id} organizationId={organizationId} setup={setup}
          item={editing === "new" ? null : editing} onDone={(i) => { if (i) onSaved(i); setEditing(null); }} />
      )}
      {setup.items.length === 0 ? <p className="text-muted">{t("stock.noItemsYet")}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[15px]" data-testid="items">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="py-2 pr-3 font-semibold">{t("stock.item")}</th>
                <th className="py-2 pr-3 font-semibold">{t("stock.category")}</th>
                <th className="py-2 pr-3 font-semibold">{t("stock.unit")}</th>
                <th className="py-2 pr-3 font-semibold">{t("stock.batches")}</th>
                <th className="py-2 pr-3 text-right font-semibold">{t("stock.minLevel")}</th>
                <th className="py-2"><span className="sr-only">{t("stock.edit")}</span></th>
              </tr>
            </thead>
            <tbody>
              {setup.items.map((i) => (
                <tr key={i.id} className="border-b border-line-soft">
                  <th scope="row" className={`py-2 pr-3 text-left ${i.archived ? "font-normal text-muted" : "font-semibold"}`}>
                    {i.name}{i.code && <span className="ml-2 font-mono text-sm font-normal text-muted">{i.code}</span>}
                    {i.archived && <>{" "}<Badge tone="neutral">{t("expense.archived")}</Badge></>}
                  </th>
                  <td className="py-2 pr-3">{i.categoryName}</td>
                  <td className="py-2 pr-3">{i.unit}</td>
                  <td className="py-2 pr-3">{t(i.tracksBatches ? "stock.withBatches" : "stock.withoutBatches")}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{i.minLevel ? qty(i.minLevel) : "—"}</td>
                  <td className="py-2 text-right">
                    {setup.addKinds.includes(i.categoryKind) && (
                      <Button size="sm" variant="secondary" aria-label={`${t("stock.edit")} ${i.name}`} onClick={() => setEditing(i)}>
                        {t("stock.edit")}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function ItemForm({ organizationId, setup, item, onDone }: {
  organizationId: string; setup: Setup; item: Item | null; onDone: (i: Item | null) => void;
}) {
  const { t } = useI18n();
  const s = useSaver();
  const [name, setName] = useState(item?.name ?? "");
  const [code, setCode] = useState(item?.code ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? "");
  const [tracks, setTracks] = useState(item?.tracksBatches ?? true);
  const [minLevel, setMinLevel] = useState(item?.minLevel ? String(item.minLevel) : "");
  const [archived, setArchived] = useState(item?.archived ?? false);
  const categories = setup.categories.filter((c) => (!c.archived && setup.addKinds.includes(c.kind)) || c.id === item?.categoryId);
  // Backlog task 12: a new medicine needs a selling price, so it is added in Pharmacy → Stock (Add medicine).
  const newMedicine = !item && categories.find((c) => c.id === categoryId)?.kind === "medicine";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return s.setError("stock.nameRequired");
    if (!categoryId) return s.setError("expense.categoryRequired");
    if (!unit.trim()) return s.setError("stock.unitRequired");
    const min = minLevel.trim() ? parseQuantity(minLevel) : 0;
    if (min === null) return s.setError("stock.quantityRequired");
    void s.run(() => saveItem(organizationId, { id: item?.id, rowVersion: item?.rowVersion, categoryId, name, code, unit,
      tracksBatches: tracks, minLevel: min, archived }, newIdempotencyKey()), onDone);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border border-line p-4"
      aria-label={item ? t("stock.editItem") : t("stock.newItem")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField label={t("stock.itemName")} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        <TextField label={t("stock.code")} value={code} maxLength={30} onChange={(e) => setCode(e.target.value)} />
        <SelectField label={t("stock.category")} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">{t("expense.choose")}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </SelectField>
        <TextField label={t("stock.unitLabel")} value={unit} maxLength={20} onChange={(e) => setUnit(e.target.value)} />
        <TextField label={t("stock.minLevelLabel")} inputMode="decimal" value={minLevel} onChange={(e) => setMinLevel(e.target.value)} />
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="size-5 accent-brand" checked={tracks} onChange={(e) => setTracks(e.target.checked)} />
        {t("stock.tracksBatches")}
      </label>
      {item && (
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-5 accent-brand" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          {t("stock.archiveItem")}
        </label>
      )}
      {newMedicine && (
        <Alert tone="info">
          {t("stock.medicineInPharmacy")}{" "}
          <Link to="/pharmacy?tab=stock" className="font-semibold underline">{t("nav.pharmacy")}</Link>
        </Alert>
      )}
      {s.error && <Alert>{t(s.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={s.busy || newMedicine}>{t("stock.saveItem")}</Button>
        <Button variant="secondary" onClick={() => onDone(null)}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}

function Locations({ organizationId, setup, sites, onSaved }: {
  organizationId: string; setup: Setup; sites: Site[]; onSaved: (l: Setup["locations"][number]) => void;
}) {
  const { t } = useI18n();
  const s = useSaver();
  const [siteId, setSiteId] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<LocationKind>("store");
  const [departmentId, setDepartmentId] = useState("");
  const site = siteId || sites[0]?.id || "";

  function add(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return s.setError("stock.nameRequired");
    void s.run(() => saveLocation(organizationId, { facilityId: site, name, kind, departmentId: departmentId || null }, newIdempotencyKey()),
      (l) => { onSaved(l); setName(""); setDepartmentId(""); });
  }

  return (
    <Card className="flex flex-col gap-4 p-5" role="region" aria-label={t("stock.locationsTitle")}>
      <h2 className="text-lg font-bold">{t("stock.locationsTitle")}</h2>
      <form onSubmit={add} className="flex flex-wrap items-end gap-3" aria-label={t("stock.addLocation")}>
        {sites.length > 1 && (
          <div className="w-52">
            <SelectField label={t("checkin.site")} value={site} onChange={(e) => { setSiteId(e.target.value); setDepartmentId(""); }}>
              {sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </SelectField>
          </div>
        )}
        <div className="w-56"><TextField label={t("stock.locationName")} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></div>
        <div className="w-44">
          <SelectField label={t("stock.kind")} value={kind} onChange={(e) => setKind(e.target.value as LocationKind)}>
            {LOCATION_KINDS.map((k) => <option key={k} value={k}>{t(`stock.kind.${k}`)}</option>)}
          </SelectField>
        </div>
        <div className="w-52">
          <SelectField label={t("stock.departmentOptional")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">—</option>
            {setup.departments.filter((d) => d.facilityId === site).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </SelectField>
        </div>
        <Button type="submit" disabled={s.busy}>{t("stock.addLocation")}</Button>
      </form>
      {s.error && <Alert>{t(s.error)}</Alert>}
      {setup.locations.length === 0 ? <p className="text-muted">{t("stock.noLocationsYet")}</p> : (
        <ul className="divide-y divide-line-soft" data-testid="locations">
          {setup.locations.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 py-2">
              <p className={l.archived ? "text-muted" : ""}>
                <span className="font-semibold">{l.name}</span>
                <span className="text-muted"> · {t(`stock.kind.${l.kind}`)} · {l.siteName}{l.departmentName && ` · ${l.departmentName}`}</span>
                {l.archived && <>{" "}<Badge tone="neutral">{t("expense.archived")}</Badge></>}
              </p>
              <Button size="sm" variant="secondary" disabled={s.busy}
                aria-label={`${t(l.archived ? "expense.restore" : "expense.archive")} ${l.name}`}
                onClick={() => void s.run(() => saveLocation(organizationId, { ...l, archived: !l.archived }, newIdempotencyKey()), onSaved)}>
                {t(l.archived ? "expense.restore" : "expense.archive")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Categories({ organizationId, setup, onSaved }: {
  organizationId: string; setup: Setup; onSaved: (c: Setup["categories"][number]) => void;
}) {
  const { t } = useI18n();
  const s = useSaver();
  const [name, setName] = useState("");
  return (
    <Card className="flex flex-col gap-4 p-5" role="region" aria-label={t("stock.categoriesTitle")}>
      <h2 className="text-lg font-bold">{t("stock.categoriesTitle")}</h2>
      <form className="flex flex-wrap items-end gap-3" aria-label={t("stock.addCategory")} onSubmit={(e) => {
        e.preventDefault();
        if (name.trim().length < 2) return s.setError("stock.nameRequired");
        void s.run(() => saveCategory(organizationId, { name }, newIdempotencyKey()), (c) => { onSaved(c); setName(""); });
      }}>
        <div className="w-64"><TextField label={t("stock.categoryName")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
        <Button type="submit" disabled={s.busy}>{t("stock.addCategory")}</Button>
      </form>
      {s.error && <Alert>{t(s.error)}</Alert>}
      <ul className="flex flex-wrap gap-2" data-testid="stock-categories">
        {setup.categories.map((c) => (
          <li key={c.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-1.5">
            <span className={c.archived ? "text-muted line-through" : ""}>{c.name}</span>
            <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline disabled:text-muted" disabled={s.busy}
              aria-label={`${t(c.archived ? "expense.restore" : "expense.archive")} ${c.name}`}
              onClick={() => void s.run(() => saveCategory(organizationId, { ...c, archived: !c.archived }, newIdempotencyKey()), onSaved)}>
              {t(c.archived ? "expense.restore" : "expense.archive")}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
