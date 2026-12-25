import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useWhen } from "@/features/finance/helpers";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { loadSetup, parseQuantity, type Item } from "./api";
import { useQuantity } from "./helpers";
import { loadReagents, saveReagents, type ReagentTest, type Shortfall } from "./moves-api";
import { StockTabs } from "./StockTabs";

/** 08.09: what one lab test uses; used when its first result is saved. Missing stock is listed, never blocks the lab. */
export function ReagentsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const p = clinic?.permissions;
  const allowed = !!p && (p.has("lab.catalog.manage") || p.has("procurement.manage") || p.has("stock.read"));
  const opsReady = useI18nArea("ops");
  const [data, setData] = useState<{ canEdit: boolean; tests: ReagentTest[]; shortfalls: Shortfall[] } | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await loadReagents(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then((s) => setItems(s.items.filter((i) => !i.archived)), () => setItems([]));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [organizationId, allowed, refresh]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("reagents.intro")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {opsReady && data && data.tests.some((x) => x.reagents.length === 0) && (
        <Alert tone="info">{t("reagents.missingTests", { count: data.tests.filter((x) => x.reagents.length === 0).length })}</Alert>
      )}
      {data && data.shortfalls.length > 0 && <Shortfalls rows={data.shortfalls} />}
      {data && data.tests.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("reagents.noTests")}</p>}
      {data && organizationId && data.tests.length > 0 && (
        <Card className="p-0">
          <ul className="flex flex-col">
            {data.tests.map((test) => (
              <TestRow key={test.testId} organizationId={organizationId} test={test} items={items} canEdit={data.canEdit}
                onSaved={() => void refresh()} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function TestRow({ organizationId, test, items, canEdit, onSaved }: {
  organizationId: string; test: ReagentTest; items: Item[]; canEdit: boolean; onSaved: () => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<{ itemId: string; quantity: string }[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  function edit() {
    setRows(test.reagents.length > 0
      ? test.reagents.map((r) => ({ itemId: r.itemId, quantity: String(r.quantity).replace(".", ",") }))
      : [{ itemId: "", quantity: "" }]);
    setError(null);
    setEditing(true);
  }

  async function save() {
    const filled = rows.filter((r) => r.itemId || r.quantity.trim());
    const parsed = filled.map((r) => ({ itemId: r.itemId, quantity: parseQuantity(r.quantity) }));
    if (parsed.some((r) => !r.itemId)) return setError("stock.itemRequired");
    if (parsed.some((r) => r.quantity === null)) return setError("stock.quantityRequired");
    if (new Set(parsed.map((r) => r.itemId)).size !== parsed.length) return setError("reagents.twice");
    setBusy(true);
    setError(null);
    try {
      await saveReagents(organizationId, test.testId, parsed.map((r) => ({ itemId: r.itemId, quantity: r.quantity! })), newIdempotencyKey());
      setEditing(false);
      onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-3 border-t border-line-soft p-4 first:border-t-0" data-testid="reagent-test">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-bold">{test.testName}{test.code && <span className="ml-2 font-mono text-sm text-muted">{test.code}</span>}</h2>
          {!editing && (test.reagents.length === 0
            ? <p className="text-sm text-muted"><Badge tone="danger">{t("reagents.noneBadge")}</Badge> {t("reagents.none")}</p>
            : <p className="text-sm">{test.reagents.map((r) => `${r.itemName} × ${qty(r.quantity, r.unit)}`).join(" · ")}</p>)}
        </div>
        {canEdit && !editing && <Button size="sm" variant="secondary" onClick={edit}
          aria-label={t("reagents.editFor", { test: test.testName })}>{t("reagents.edit")}</Button>}
      </div>
      {editing && (
        <div className="flex flex-col gap-3">
          {rows.map((r, index) => (
            <div key={index} className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t("stock.item")}
                <select className="h-11 w-72 rounded-lg border border-line bg-surface px-3 font-normal" value={r.itemId}
                  onChange={(e) => setRows(rows.map((x, i) => (i === index ? { ...x, itemId: e.target.value } : x)))}>
                  <option value="">{t("expense.choose")}</option>
                  {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t("reagents.perTest")}
                <input className="h-11 w-28 rounded-lg border border-line bg-surface px-3 text-right font-normal" inputMode="decimal"
                  value={r.quantity} onChange={(e) => setRows(rows.map((x, i) => (i === index ? { ...x, quantity: e.target.value } : x)))} />
              </label>
              <Button size="sm" variant="secondary" onClick={() => setRows(rows.filter((_, i) => i !== index))}>{t("reagents.remove")}</Button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {rows.length < 20 && <Button size="sm" variant="secondary" onClick={() => setRows([...rows, { itemId: "", quantity: "" }])}>
              {t("reagents.add")}</Button>}
            <Button size="sm" disabled={busy} onClick={() => void save()}>{t("reagents.save")}</Button>
            <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>{t("common.cancel")}</Button>
          </div>
          {error && <Alert>{t(error)}</Alert>}
        </div>
      )}
    </li>
  );
}

function Shortfalls({ rows }: { rows: Shortfall[] }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const when = useWhen();
  return (
    <section className="flex flex-col gap-2" aria-label={t("reagents.shortfalls")}>
      <h2 className="text-lg font-bold">{t("reagents.shortfalls")}</h2>
      <p className="text-sm text-muted">{t("reagents.shortfallsIntro")}</p>
      <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
        <table className="w-full text-left text-[15px]" data-testid="shortfalls">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th className="px-4 py-2 font-semibold">{t("journal.date")}</th>
              <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
              <th className="px-4 py-2 text-right font-semibold">{t("reagents.missing")}</th>
              <th className="px-4 py-2 font-semibold">{t("reagents.test")}</th>
              <th className="px-4 py-2 font-semibold">{t("stock.location")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-b border-line-soft">
                <td className="px-4 py-2 whitespace-nowrap text-sm">{when(s.occurredAt, s.timezone)}</td>
                <th scope="row" className="px-4 py-2 text-left font-semibold">{s.itemName}</th>
                <td className="px-4 py-2 text-right whitespace-nowrap text-danger">{qty(s.quantity, s.unit)}</td>
                <td className="px-4 py-2">{s.testName ?? "—"}</td>
                <td className="px-4 py-2">{s.locationName ?? t("reagents.noLab")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
