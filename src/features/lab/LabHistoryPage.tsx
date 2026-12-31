import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { SearchField } from "@/components/ui/Search";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { LabTabs } from "./LabTabs";
import { LabRequestCard, SitePicker } from "./LabWorklistPage";
import { useLabSite } from "./lab-helpers";
import { listLabHistory, type WorklistOrder } from "./orders-api";

const WAIT_MS = 300;

/** Lab redesign: finished requests of the site, searched by patient, test, request number or dates; reprint the report. */
export function LabHistoryPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.worklist.read") ?? false;
  const { sites, siteId, choose, timezone, error: siteError } = useLabSite();
  const [query, setQuery] = useState("");
  // Home opens it on today (09.15).
  const [params] = useSearchParams();
  const [from, setFrom] = useState(() => params.get("from") ?? "");
  const [to, setTo] = useState(() => params.get("to") ?? "");
  const [rows, setRows] = useState<WorklistOrder[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<TranslationKey | null>(null);
  const latest = useRef(0);

  const load = useCallback(async (offset: number) => {
    if (!organizationId || !siteId) return;
    const request = ++latest.current;
    try {
      const r = await listLabHistory(organizationId, siteId, { query, from, to, offset });
      if (request !== latest.current) return;
      setRows((old) => (offset === 0 ? r.orders : [...(old ?? []), ...r.orders]));
      setTotal(r.total);
      setError(null);
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId, query, from, to]);

  useEffect(() => {
    const timer = setTimeout(() => void load(0), WAIT_MS);
    return () => clearTimeout(timer);
  }, [load]);

  if (clinic && !allowed) return <Navigate to="/lab/catalog" replace />;
  if (!ready) return null;
  const shownError = error ?? siteError;

  return (
    <div className="flex flex-col gap-5">
      <LabTabs />
      <SitePicker sites={sites} siteId={siteId} choose={choose} />
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
        <SearchField label={t("labx.historySearch")} value={query} maxLength={100} onChange={(e) => setQuery(e.target.value)} />
        <TextField label={t("labx.from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField label={t("labx.to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {shownError && <Alert>{t(shownError)}</Alert>}
      {!rows && !shownError && <p className="text-muted">{t("common.loading")}</p>}
      {rows && (
        <section aria-label={t("labx.tabHistory")} className="flex flex-col gap-2">
          <p className="text-sm text-muted" aria-live="polite">{t("labx.historyCount", { count: total })}</p>
          {rows.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("labx.historyNone")}</p>}
          <ul className="flex flex-col gap-2">
            {rows.map((o) => (
              <li key={o.id}>
                <LabRequestCard order={o} timezone={timezone} extra={
                  <Link to={`/lab/orders/${o.id}/report`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">
                    {t("labx.reprint")}
                  </Link>} />
              </li>
            ))}
          </ul>
          {rows.length < total && (
            <div><Button variant="secondary" onClick={() => void load(rows.length)}>{t("labx.more")}</Button></div>
          )}
        </section>
      )}
    </div>
  );
}
