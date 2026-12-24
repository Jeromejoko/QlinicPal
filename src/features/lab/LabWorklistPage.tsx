import { useRefresh } from "@/lib/use-refresh";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { patientAge, patientName } from "@/features/patients/format";
import type { Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { canSetLabPrices, listLabTests, type LabTest } from "./api";
import { FlagBadge } from "./FlagBadge";
import { LabTabs } from "./LabTabs";
import { LAB_STEPS, labStepOf, needsDoctor, requesterLabel, useLabSite, type LabStep } from "./lab-helpers";
import { createLabOrder, listLabWorklist, type LabPatient, type WaitingVisit, type Worklist, type WorklistOrder } from "./orders-api";

/** UAT-13 / UAT-41: read again every 5 seconds and when the tab comes back, so a payment shows without a reload. */
const REFRESH_MS = 5_000;
const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** UAT-40 / UAT-41: the same steps as the request page (lab-helpers). */
const STAGES = LAB_STEPS;
type Stage = LabStep;
const stageOfCard = (o: WorklistOrder): Stage => labStepOf(o) as Stage;

export function SitePicker({ sites, siteId, choose }: { sites: Site[] | null; siteId: string; choose: (id: string) => void }) {
  const { t } = useI18n();
  if (!sites || sites.length < 2) return null;
  return (
    <div className="w-64">
      <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => choose(e.target.value)}>
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </SelectField>
    </div>
  );
}

/** 06.05 + lab redesign: the site's requests by stage (to sample, in progress, to validate, done), with counts, and
 * "lab only" visits checked in at reception that still wait for a request. */
export function LabWorklistPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.worklist.read") ?? false;
  const { sites, siteId, choose, timezone, error: siteError } = useLabSite();
  const [params, setParams] = useSearchParams();
  const stage: Stage = (STAGES as readonly string[]).includes(params.get("stage") ?? "") ? params.get("stage") as Stage : "to_sample";
  const [list, setList] = useState<Worklist | null>(null);
  const [tests, setTests] = useState<LabTest[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [entering, setEntering] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !allowed) return;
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

  const read = useCallback(() => void refresh(), [refresh]);
  useRefresh(read, REFRESH_MS);

  // Catalogue keepers and lab price setters without the worklist go to the catalogue.
  if (clinic && !allowed) {
    return <Navigate to={clinic.permissions.has("lab.catalog.manage") || canSetLabPrices(clinic.permissions) ? "/lab/catalog" : "/today"} replace />;
  }
  if (!ready) return null;
  const shown = (list?.orders ?? []).filter((o) => stageOfCard(o) === stage);
  const counts = Object.fromEntries(STAGES.map((s) => [s, (list?.orders ?? []).filter((o) => stageOfCard(o) === s).length]));
  const shownError = error ?? siteError;

  return (
    <div className="flex flex-col gap-5">
      <LabTabs />
      <SitePicker sites={sites} siteId={siteId} choose={choose} />
      {shownError && <Alert>{t(shownError)}</Alert>}
      {!list && !shownError && <p className="text-muted">{t("common.loading")}</p>}
      {list && organizationId && (
        <>
          {list.waiting.length > 0 && (
            <section aria-labelledby="waiting-title" className="flex flex-col gap-2">
              <h2 id="waiting-title" className="text-lg font-bold">{t("worklist.waiting")}</h2>
              <ul className="flex flex-col gap-2">
                {list.waiting.map((v) => (
                  <li key={v.visitId} className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-4" data-testid="lab-waiting">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <PatientLine patient={v} extra={v.serviceLabel ?? t("queue.ticket", { n: v.ticketNumber })} urgent={v.priority === "urgent"} />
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
          <div role="tablist" aria-label={t("labx.tabWorklist")} className="flex flex-wrap gap-2">
            {STAGES.map((s) => (
              <button key={s} type="button" role="tab" aria-selected={s === stage}
                className={`min-h-11 rounded-full border-2 px-4 text-[15px] font-semibold ${
                  s === stage ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-ink"}`}
                onClick={() => setParams(s === "to_sample" ? {} : { stage: s }, { replace: true })}>
                {t("labx.stageTab", { stage: t(`labx.stage.${s}`), count: s === "to_pay" || s === "to_sample" ? counts[s] ?? 0 : list.counts[s] })}
              </button>
            ))}
          </div>
          <section role="tabpanel" aria-label={t(`labx.stage.${stage}`)} className="flex flex-col gap-2">
            {shown.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("labx.stageEmpty")}</p>}
            <ul className="flex flex-col gap-2">
              {shown.map((o) => <li key={o.id}><LabRequestCard order={o} timezone={timezone} /></li>)}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

/** One request on the worklist or in the history: the whole card opens it. */
export function LabRequestCard({ order, timezone, extra }: { order: WorklistOrder; timezone: string; extra?: ReactNode }) {
  const { t, locale } = useI18n();
  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: timezone })
    .format(new Date(order.createdAt));
  const live = order.items.filter((i) => i.status !== "cancelled");
  const forDoctor = live.some((i) => i.status === "resulted" && needsDoctor(i.resultFlag));
  return (
    <div className="relative flex flex-col gap-2 rounded-card border-2 border-ink bg-surface p-4 hover:bg-brand-soft/40" data-testid="lab-order">
      {/* UAT-45: the patient is the headline; the request number is small. The whole card opens the request. */}
      <div className="flex flex-wrap items-center gap-2">
        <Link to={`/lab/orders/${order.id}`} aria-label={t("labx.openRequest", { number: order.orderNumber })}
          className="text-lg font-bold text-ink after:absolute after:inset-0 after:content-['']" data-testid="lab-order-patient">
          {patientName(order)}
        </Link>
        {order.serviceLabel && (
          <span className="font-mono text-lg font-bold" data-testid="lab-number">{order.serviceLabel}</span>
        )}
        {order.urgent && <Badge tone="danger">{t("labOrder.urgent")}</Badge>}
        {order.registeredAtLab && <Badge tone="neutral">{t("labx.registeredAtLab")}</Badge>}
        {order.payFirst && <Badge tone="danger">{t("labx.payFirst")}</Badge>}
        {forDoctor && <Badge tone="warning">{t("labx.waitingDoctor")}</Badge>}
        {order.deliveredAt && <Badge tone="success">{t("labx.given")}</Badge>}
      </div>
      <p className="flex flex-wrap gap-x-2 text-sm text-muted">
        <span className="font-mono">{order.patientNumber}</span>
        <span>· {t(`patients.sex.${order.sex}` as TranslationKey)} · {patientAge(t, order)}</span>
        <span>· <span className="font-mono" data-testid="lab-order-number">{order.orderNumber}</span></span>
        <span>· {requesterLabel(t, order)}</span>
        <span>· {when}</span>
      </p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {live.map((i) => (
          <li key={i.id} className="flex items-center gap-1.5" data-testid="lab-item">
            <span className="font-semibold">{i.testName}</span>
            <span className="text-muted">· {t(`labOrder.status.${i.status}`)}</span>
            <FlagBadge flag={i.resultFlag} />
          </li>
        ))}
      </ul>
      {extra && <div className="relative z-10">{extra}</div>}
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
      {patient.registeredAtLab && <Badge tone="neutral">{t("labx.registeredAtLab")}</Badge>}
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
