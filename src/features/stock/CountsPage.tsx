import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { isoDay, useWhen } from "@/features/finance/helpers";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { loadSetup, type Setup } from "./api";
import { STATUS_TONE, useDay, useQuantity } from "./helpers";
import { cancelCount, decideCount, listCounts, saveCount, startCount, type StockCount } from "./moves-api";
import { StockTabs } from "./StockTabs";

/** 08.13: count a location's shelves; the owner approves and the differences are posted. */
export function CountsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const p = clinic?.permissions;
  const canCount = p?.has("stock.adjust.request") ?? false;
  const allowed = canCount || (p?.has("stock.adjust.approve") ?? false);
  const today = new Date();
  const [from] = useState(isoDay(new Date(today.getFullYear(), today.getMonth() - 2, 1)));
  const [to] = useState(isoDay(today));
  const [counts, setCounts] = useState<StockCount[] | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setCounts(await listCounts(organizationId, from, to));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, from, to]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    if (canCount) loadSetup(organizationId).then(setSetup, () => setSetup(null));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [organizationId, allowed, canCount, refresh]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  const active = counts?.filter((c) => c.status === "open" || c.status === "submitted") ?? [];
  const past = counts?.filter((c) => c.status !== "open" && c.status !== "submitted") ?? [];
  const busyLocations = new Set(active.map((c) => c.locationId));
  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("stockCount.intro")}</p>
      {canCount && setup && organizationId && (
        <StartForm organizationId={organizationId} setup={setup} busyLocations={busyLocations} onDone={() => void refresh()} />
      )}
      {error && <Alert>{t(error)}</Alert>}
      {counts && active.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("stockCount.noneActive")}</p>}
      {organizationId && active.map((c) => (
        <ActiveCount key={`${c.id}-${c.rowVersion}`} organizationId={organizationId} count={c} onDone={() => void refresh()} />
      ))}
      {past.length > 0 && <Past counts={past} />}
    </div>
  );
}

function StartForm({ organizationId, setup, busyLocations, onDone }: {
  organizationId: string; setup: Setup; busyLocations: Set<string>; onDone: () => void;
}) {
  const { t } = useI18n();
  const locations = setup.locations.filter((l) => !l.archived && !busyLocations.has(l.id));
  const [locationId, setLocationId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!locationId) return setError("stock.locationRequired");
    setBusy(true);
    setError(null);
    try {
      await startCount(organizationId, locationId, "", newIdempotencyKey());
      setLocationId("");
      onDone();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-3" aria-label={t("stockCount.start")}>
        <div className="w-72">
          <SelectField label={t("stock.location")} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">{t("expense.choose")}</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
        </div>
        <Button type="submit" disabled={busy}>{t("stockCount.start")}</Button>
        {error && <div className="w-full"><Alert>{t(error)}</Alert></div>}
      </form>
    </Card>
  );
}

function ActiveCount({ organizationId, count, onDone }: { organizationId: string; count: StockCount; onDone: () => void }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const when = useWhen();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(count.lines.map((l) => [l.id, l.counted === null ? "" : String(l.counted).replace(".", ",")])));
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const open = count.status === "open";

  function parsed(): { lineId: string; counted: number | null }[] | null {
    const out: { lineId: string; counted: number | null }[] = [];
    for (const l of count.lines) {
      const raw = (values[l.id] ?? "").trim().replace(/\s/g, "").replace(",", ".");
      if (raw === "") { out.push({ lineId: l.id, counted: null }); continue; }
      if (!/^\d+(\.\d{1,3})?$/.test(raw)) return null;
      out.push({ lineId: l.id, counted: Number(raw) });
    }
    return out;
  }

  async function run(action: () => Promise<unknown>, done: TranslationKey | null = null) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
      onDone();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  function save(submit: boolean) {
    const lines = parsed();
    if (!lines) return setError("stockCount.invalid");
    if (submit && lines.some((l) => l.counted === null)) return setError("error.COUNT_INCOMPLETE");
    void run(() => saveCount(organizationId, count, lines, submit, newIdempotencyKey()), submit ? null : "stockCount.saved");
  }

  return (
    <Card className="flex flex-col gap-4 p-5" role="region" aria-label={t("stockCount.title", { location: count.locationName })}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">{t("stockCount.title", { location: count.locationName })}</h2>
          <p className="text-sm text-muted">
            {t("stockCount.startedBy", { name: count.startedByName ?? "?", date: when(count.startedAt, count.timezone) })}
            {count.submittedAt && ` · ${t("stockCount.submittedBy", { name: count.submittedByName ?? "?", date: when(count.submittedAt, count.timezone) })}`}
          </p>
        </div>
        <Badge tone={STATUS_TONE[count.status]}>{t(`stockCount.status.${count.status}`)}</Badge>
      </div>
      {open && <p className="text-sm">{t("stockCount.blind")}</p>}
      {count.lines.length === 0 && <p className="text-muted">{t("stockCount.empty")}</p>}
      {count.lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[15px]" data-testid="count-lines">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="py-2 pr-4 font-semibold">{t("stock.item")}</th>
                <th className="py-2 pr-4 font-semibold">{t("stock.batch")}</th>
                {!open && <th className="py-2 pr-4 text-right font-semibold">{t("stockCount.expected")}</th>}
                <th className="py-2 pr-4 text-right font-semibold">{t("stockCount.counted")}</th>
                {!open && <th className="py-2 text-right font-semibold">{t("stockCount.difference")}</th>}
              </tr>
            </thead>
            <tbody>
              {count.lines.map((l) => (
                <tr key={l.id} className="border-b border-line-soft">
                  <th scope="row" className="py-2 pr-4 text-left font-semibold">{l.itemName}</th>
                  <td className="py-2 pr-4 text-sm">
                    {l.batchNumber ? <span className="font-mono">{l.batchNumber}</span> : "—"}
                    {l.expiryDate && <span className="block text-muted">{day(l.expiryDate)}</span>}
                  </td>
                  {!open && <td className="py-2 pr-4 text-right whitespace-nowrap">{l.expected === null ? "—" : qty(l.expected, l.unit)}</td>}
                  <td className="py-2 pr-4 text-right whitespace-nowrap">
                    {open && count.canEnter ? (
                      <input aria-label={t("stockCount.countedFor", { item: l.itemName, batch: l.batchNumber ?? "" })} inputMode="decimal"
                        className="h-11 w-28 rounded-lg border border-line bg-surface px-3 text-right"
                        value={values[l.id] ?? ""} onChange={(e) => setValues({ ...values, [l.id]: e.target.value })} />
                    ) : l.counted === null ? "—" : qty(l.counted, l.unit)}
                  </td>
                  {!open && (
                    <td className={`py-2 text-right font-semibold whitespace-nowrap ${
                      (l.difference ?? 0) > 0 ? "text-success" : (l.difference ?? 0) < 0 ? "text-danger" : "text-muted"}`}>
                      {l.difference === null ? "—" : l.difference === 0 ? "0" : `${l.difference > 0 ? "+" : "−"}${qty(Math.abs(l.difference), l.unit)}`}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && count.canEnter && (
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" disabled={busy} onClick={() => save(false)}>{t("stockCount.save")}</Button>
          <Button disabled={busy} onClick={() => save(true)}>{t("stockCount.submit")}</Button>
          {count.canCancel && (
            <Button variant="secondary" disabled={busy}
              onClick={() => void run(() => cancelCount(organizationId, count, newIdempotencyKey()))}>{t("stockCount.cancel")}</Button>
          )}
        </div>
      )}
      {count.status === "submitted" && count.canDecide && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <TextField label={t("approvals.note")} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </div>
          <Button variant="danger" disabled={busy}
            onClick={() => (note.trim().length < 3 ? setError("stockAdjust.rejectWhy")
              : void run(() => decideCount(organizationId, count, false, note, newIdempotencyKey())))}>{t("approvals.reject")}</Button>
          <Button disabled={busy} onClick={() => void run(() => decideCount(organizationId, count, true, note, newIdempotencyKey()))}>
            {t("stockCount.approve")}</Button>
        </div>
      )}
      {count.status === "submitted" && !count.canDecide && <p className="text-sm text-muted">{t("stockCount.waits")}</p>}
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{t(notice)}</Alert>}
    </Card>
  );
}

function Past({ counts }: { counts: StockCount[] }) {
  const { t } = useI18n();
  const when = useWhen();
  return (
    <section className="flex flex-col gap-2" aria-label={t("stockCount.past")}>
      <h2 className="text-lg font-bold">{t("stockCount.past")}</h2>
      <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
        <table className="w-full text-left text-[15px]" data-testid="past-counts">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th className="px-4 py-2 font-semibold">{t("journal.date")}</th>
              <th className="px-4 py-2 font-semibold">{t("stock.location")}</th>
              <th className="px-4 py-2 font-semibold">{t("stockAdjust.status")}</th>
              <th className="px-4 py-2 font-semibold">{t("stockCount.differences")}</th>
              <th className="px-4 py-2 font-semibold">{t("stockAdjust.decision")}</th>
            </tr>
          </thead>
          <tbody>
            {counts.map((c) => (
              <tr key={c.id} className="border-b border-line-soft align-top">
                <td className="px-4 py-2 whitespace-nowrap text-sm">{when(c.startedAt, c.timezone)}</td>
                <th scope="row" className="px-4 py-2 text-left font-semibold">{c.locationName}</th>
                <td className="px-4 py-2"><Badge tone={STATUS_TONE[c.status]}>{t(`stockCount.status.${c.status}`)}</Badge></td>
                <td className="px-4 py-2 text-sm">
                  {c.status === "cancelled" ? "—"
                    : t("stockCount.linesDiffer", { n: c.lines.filter((l) => (l.difference ?? 0) !== 0).length, total: c.lines.length })}
                </td>
                <td className="px-4 py-2 text-sm">
                  {c.decidedByName ?? ""}
                  {c.decisionNote && <span className="block text-muted">{c.decisionNote}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
