import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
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
import { LabTestPicker } from "./LabTestPicker";
import { newIdempotencyKey } from "@/lib/supabase";
import { canSetLabPrices, listLabTests, type LabTest } from "./api";
import { FlagBadge } from "./FlagBadge";
import { LabTabs } from "./LabTabs";
import { BacklogList } from "@/features/board/Backlog";
import { LabBoard } from "@/features/board/LabBoard";
import { ToastBar } from "@/features/today/ToastBar";
import { needsDoctor, requesterLabel, useLabSite } from "./lab-helpers";
import { createLabOrder, type LabPatient, type WaitingVisit, type WorklistOrder } from "./orders-api";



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

/**
 * The site's requests on the Laboratory board (To pay → Take sample → Enter result → Check result → Ready) and, above it,
 * "lab only" patients checked in at reception who still wait for a request.
 */
export function LabWorklistPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const queue = useI18nArea("queue");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.worklist.read") ?? false;
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const { sites, siteId, choose, timezone, error: siteError } = useLabSite();
  const [tests, setTests] = useState<LabTest[]>([]);
  const [entering, setEntering] = useState<string | null>(null);
  const backlog = useSearchParams()[0].get("view") === "backlog";
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "warn"; at: number } | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listLabTests(organizationId).then(setTests, () => setTests([]));
  }, [organizationId, allowed]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3_000);
    return () => clearTimeout(timer);
  }, [toast]);
  const say = useCallback((text: string, tone: "ok" | "warn" = "ok") => setToast({ text, tone, at: Date.now() }), []);

  // Catalogue keepers and lab price setters without the worklist go to the catalogue.
  if (clinic && !allowed) {
    return <Navigate to={clinic.permissions.has("lab.catalog.manage") || canSetLabPrices(clinic.permissions) ? "/lab/catalog" : "/today"} replace />;
  }
  if (!ready || !queue) return null;

  return (
    <div className="flex flex-col gap-5">
      <LabTabs />
      <SitePicker sites={sites} siteId={siteId} choose={choose} />
      {siteError && <Alert>{t(siteError)}</Alert>}
      {/* Requests of earlier days still to pay (they were in Today's Backlog before phase 5). */}
      {backlog && organizationId && siteId && (
        <BacklogList key={siteId} board="lab" organizationId={organizationId} siteId={siteId} timeZone={timezone} has={has}
          onChanged={(text) => { if (text) say(text); }} />
      )}
      {!backlog && organizationId && siteId && (
        <LabBoard organizationId={organizationId} siteId={siteId} timeZone={timezone} currency={clinic?.defaultCurrency ?? "XAF"} has={has}
          say={say} waiting={(list, refresh) => list.waiting.length > 0 && (
            <section aria-labelledby="waiting-title" className="flex flex-col gap-2">
              <h2 id="waiting-title" className="text-lg font-bold">{t("worklist.waiting")}</h2>
              <ul className="flex flex-col gap-2">
                {list.waiting.map((v) => (
                  <li key={v.visitId} className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-3.5" data-testid="lab-waiting">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <PatientLine patient={v} extra={v.serviceLabel ?? t("queue.ticket", { n: v.ticketNumber })} urgent={v.priority === "urgent"} />
                      {entering !== v.visitId && <Button size="sm" variant="soft" onClick={() => setEntering(v.visitId)}>{t("worklist.enter")}</Button>}
                    </div>
                    {entering === v.visitId && (
                      <RequestForm organizationId={organizationId} visit={v} tests={tests} onCancel={() => setEntering(null)}
                        onSaved={() => { setEntering(null); refresh(); }} />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )} />
      )}
      <ToastBar toast={toast} />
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
    <div className="relative flex flex-col gap-2 rounded-[14px] border border-line bg-surface p-4 hover:border-line-strong" data-testid="lab-order">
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
  const { t } = useI18n();
  const [picked, setPicked] = useState<string[]>([]);
  const [source, setSource] = useState<"walk_in" | "external">("external");
  const [prescriber, setPrescriber] = useState("");
  const [info, setInfo] = useState("");
  const [urgent, setUrgent] = useState(visit.priority === "urgent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const { clinic } = useClinic();
  const currency = clinic?.defaultCurrency ?? "XAF";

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
      <section className="flex flex-col gap-2" aria-label={t("worklist.tests")}>
        {tests.length === 0 && <p className="text-sm text-muted">{t("worklist.noCatalogue")}</p>}
        <LabTestPicker tests={tests} selected={picked} onChange={setPicked} currency={currency} allowUnpriced={urgent}
          testIdPrefix={`request-${visit.visitId}`} />
      </section>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t("worklist.send", { count: picked.length })}</Button>
      </div>
    </form>
  );
}
