import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { patientAge, patientName } from "@/features/patients/format";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { listLabTests, type LabTest } from "./api";
import { LabOrderCard } from "./LabOrderCard";
import { createLabOrder, listLabWorklist, type LabPatient, type WaitingVisit, type Worklist } from "./orders-api";

const REFRESH_MS = 30_000;
const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** 06.05: the site's open lab orders (urgent first, then oldest) and "lab only" visits waiting for a request. */
export function LabWorklistPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.worklist.read") ?? false;
  const canCancel = clinic?.permissions.has("lab.specimen.manage") ?? false;
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [list, setList] = useState<Worklist | null>(null);
  const [tests, setTests] = useState<LabTest[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [entering, setEntering] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((s) => { setSites(s); setSiteId(rememberedSite(organizationId, s)); },
      (caught: unknown) => setError(errorMessageKey(caught)));
    listLabTests(organizationId).then(setTests, () => setTests([]));
  }, [organizationId, allowed]);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId) return;
    const request = ++latest.current;
    try {
      const w = await listLabWorklist(organizationId, siteId);
      if (request === latest.current) { setList(w); setError(null); }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const timezone = sites?.find((s) => s.id === siteId)?.timezone ?? "Africa/Douala";

  // Laboratory is the worklist only (UX restructure PR 3); the catalogue keepers go to Settings → Lab tests.
  if (clinic && !allowed) {
    return <Navigate to={clinic.permissions.has("lab.catalog.manage") ? "/settings/lab-tests" : "/dashboard"} replace />;
  }

  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">{t("lab.title")}</h1>
      {sites && sites.length > 1 && (
        <div className="w-64">
          <SelectField label={t("checkin.site")} value={siteId}
            onChange={(e) => { setSiteId(e.target.value); if (organizationId) rememberSite(organizationId, e.target.value); }}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {!list && !error && <p className="text-muted">{t("common.loading")}</p>}
      {list && organizationId && (
        <>
          {list.waiting.length > 0 && (
            <section aria-labelledby="waiting-title" className="flex flex-col gap-2">
              <h2 id="waiting-title" className="text-lg font-bold">{t("worklist.waiting")}</h2>
              <ul className="flex flex-col gap-2">
                {list.waiting.map((v) => (
                  <li key={v.visitId} className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-4" data-testid="lab-waiting">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <PatientLine patient={v} extra={t("queue.ticket", { n: v.ticketNumber })} urgent={v.priority === "urgent"} />
                      {entering !== v.visitId && <Button size="sm" onClick={() => setEntering(v.visitId)}>{t("worklist.enter")}</Button>}
                    </div>
                    {entering === v.visitId && (
                      <RequestForm organizationId={organizationId} visit={v} tests={tests} onCancel={() => setEntering(null)}
                        onSaved={() => { setEntering(null); void refresh(); }} />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="orders-title" className="flex flex-col gap-2">
            <h2 id="orders-title" className="text-lg font-bold">{t("worklist.orders", { count: list.orders.length })}</h2>
            {list.orders.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("worklist.none")}</p>}
            <ul className="flex flex-col gap-2">
              {list.orders.map((o) => (
                <li key={o.id} className="rounded-card border-2 border-ink bg-surface p-4">
                  <LabOrderCard organizationId={organizationId} order={o} timezone={timezone} href={`/lab/orders/${o.id}`} canCancel={() => canCancel}
                    onChange={(changed) => setList({ ...list, orders: list.orders.map((x) => (x.id === changed.id ? { ...x, ...changed } : x)) })}>
                    <PatientLine patient={o} />
                  </LabOrderCard>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

export function PatientLine({ patient, extra, urgent }: { patient: LabPatient; extra?: string; urgent?: boolean }) {
  const { t } = useI18n();
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-semibold">{patientName(patient)}</span>
      <span className="text-sm text-muted">
        <span className="font-mono">{patient.patientNumber}</span> · {t(`patients.sex.${patient.sex}` as TranslationKey)} · {patientAge(t, patient)}
        {extra && <> · {extra}</>}
      </span>
      {urgent && <Badge tone="danger">{t("labOrder.urgent")}</Badge>}
    </span>
  );
}

/** 06.04: a walk-in or outside-prescription request for a "lab only" visit. */
function RequestForm({ organizationId, visit, tests, onSaved, onCancel }: {
  organizationId: string; visit: WaitingVisit; tests: LabTest[]; onSaved: () => void; onCancel: () => void;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [source, setSource] = useState<"walk_in" | "external">("external");
  const [prescriber, setPrescriber] = useState("");
  const [info, setInfo] = useState("");
  const [urgent, setUrgent] = useState(visit.priority === "urgent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const q = fold(query.trim());
  const shown = tests.filter((x) => picked.includes(x.id) || !q || fold(`${x.name} ${x.code ?? ""}`).includes(q));
  const price = (x: LabTest) => x.amountMinor === null ? t("lab.tests.noPrice")
    : format(money(x.amountMinor, x.currency ?? "XAF"), locale === "fr" ? "fr-CM" : "en-CM");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (picked.length === 0) { setError("error.INVALID_TESTS"); return; }
    setBusy(true);
    setError(null);
    try {
      await createLabOrder(organizationId, visit.visitId, { source, prescriber, clinicalInfo: info, urgent, testIds: picked }, requestKey);
      onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("worklist.enter")} className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-1 text-sm font-semibold">{t("worklist.source")}</legend>
        {(["external", "walk_in"] as const).map((s) => (
          <label key={s} className="flex items-center gap-2">
            <input type="radio" name={`source-${visit.visitId}`} className="size-5 accent-brand" checked={source === s} onChange={() => setSource(s)} />
            {t(`labOrder.source.${s}`)}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        {source === "external" && (
          <TextField label={t("worklist.prescriber")} hint={t("worklist.prescriberHint")} value={prescriber} maxLength={120} required
            onChange={(e) => setPrescriber(e.target.value)} />
        )}
        <TextField label={t("worklist.clinicalInfo")} value={info} maxLength={300} onChange={(e) => setInfo(e.target.value)} />
      </div>
      <label className="flex items-center gap-2 font-semibold">
        <input type="checkbox" className="size-5 accent-brand" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
        {t("labOrder.urgent")}
      </label>
      <div className="flex flex-col gap-2">
        <TextField label={t("worklist.searchTest")} value={query} onChange={(e) => setQuery(e.target.value)} />
        {tests.length === 0 && <p className="text-sm text-muted">{t("worklist.noCatalogue")}</p>}
        <fieldset className="grid max-h-72 gap-x-4 overflow-y-auto sm:grid-cols-2">
          <legend className="sr-only">{t("worklist.tests")}</legend>
          {shown.map((x) => (
            <label key={x.id} className="flex items-center justify-between gap-2 border-t border-line-soft py-1.5">
              <span className="flex items-center gap-2">
                <input type="checkbox" className="size-5 accent-brand" checked={picked.includes(x.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, x.id] : picked.filter((p) => p !== x.id))} />
                {x.name}
              </span>
              <span className="text-sm text-muted tabular-nums">{price(x)}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t("worklist.send", { count: picked.length })}</Button>
      </div>
    </form>
  );
}
