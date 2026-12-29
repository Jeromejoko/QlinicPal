import { PageHeader } from "@/components/ui/PageHeader";
import { lazy, Suspense, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { stepBack } from "@/features/board/api";
import { allowedOutcomes, labStageOf, labStepsBack } from "@/features/board/stages";
import { patientAge, patientName, titleCaseName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { ExtraUse } from "./ExtraUse";
import { FlagBadge } from "./FlagBadge";
import { ValuesTable } from "./ResultValues";
import { ToastBar } from "@/features/today/ToastBar";
import { useToast } from "@/features/today/use-toast";
import { useMoney } from "@/features/billing/format";
import type { CurrencyCode } from "@/lib/money";
import { mayTakeLabPayment, owedMinor } from "./check-in";
import { CancelPanel, DeliverPanel, Lifecycle } from "./LabOrderPanels";
import { useLabSteps } from "./use-lab-steps";
import { needsDoctor, requesterLabel, useLabSite } from "./lab-helpers";
import {
  collectLabSamples, enterLabResult, getLabOrder, rejectLabSample, validateLabResult,
  type ItemResult, type LabOrderDetail, type LabOrderItem, type Specimen,
} from "./orders-api";

const GateDialog = lazy(() => import("@/features/board/GateDialog").then((m) => ({ default: m.GateDialog })));
const ReasonDialog = lazy(() => import("@/features/board/ReasonDialog").then((m) => ({ default: m.ReasonDialog })));

const sampleKey = (type: string) => `lab.sample.${type}` as TranslationKey;

/** 06.06-06.08, 06.10: one order for the lab: take samples, print labels, reject a sample, enter results with flags. */
export function LabOrderPage() {
  const { orderId = "" } = useParams();
  const { t, locale } = useI18n();
  const ops = useI18nArea("ops");
  const queue = useI18nArea("queue");
  const ready = ops && queue;
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const canCollect = clinic?.permissions.has("lab.specimen.manage") ?? false;
  const canEnter = clinic?.permissions.has("lab.result.enter") ?? false;
  // UAT-46: the lab confirms normal results; a doctor (lab.result.confirm_abnormal) confirms any result.
  const isDoctor = clinic?.permissions.has("lab.result.confirm_abnormal") ?? false;
  const canValidate = (clinic?.permissions.has("lab.result.validate") ?? false) || isDoctor;
  const seesWorklist = clinic?.permissions.has("lab.worklist.read") ?? false;
  const [order, setOrder] = useState<LabOrderDetail | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { siteId: labSite } = useLabSite();
  const [dialog, setDialog] = useState<"gate" | "back" | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [receipts, setReceipts] = useState<string[]>([]);
  const { toast, say, hold, clear } = useToast();
  const money = useMoney();
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const reread = () => getLabOrder(organizationId ?? "", orderId).then((o) => { setOrder(o); setError(null); },
    (caught: unknown) => setError(errorMessageKey(caught)));
  const currency = order?.bill?.currency ?? clinic?.defaultCurrency ?? "XAF";
  const steps = useLabSteps({ organizationId: organizationId ?? "", siteId: labSite, currency, has, say, onChanged: () => void reread(),
    onReceipts: setReceipts });

  useEffect(() => {
    if (!organizationId) return;
    getLabOrder(organizationId, orderId).then(setOrder, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, orderId]);

  if (error && !order) return <Alert>{t(error)}</Alert>;
  if (!order || !organizationId || !ready) return <p className="text-muted">{t("common.loading")}</p>;

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const when = (iso: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone: order.timezone })
    .format(new Date(iso));
  const resultOf = (item: LabOrderItem) => order.entries.find((r) => r.itemId === item.id);
  const requested = order.items.filter((i) => i.status === "requested");
  const sampled = order.items.filter((i) => ["collected", "resulted", "validated"].includes(i.status));
  const live = order.specimens.filter((s) => !s.rejectedAt);
  const critical = order.items.some((i) => i.status !== "cancelled" && i.resultFlag === "critical");
  const canCancel = order.stage === "to_sample" && (canCollect || order.requestedByMe);

  // A ticket has one button; its page has the rest: payment at any time, free care or an invoice, and one step back (ADR 0018).
  const boardStage = labStageOf(order.boardStage);
  const owed = owedMinor(order);
  const allowed = allowedOutcomes(has, true);
  const freeAsked = order.waiver === "pending";
  const mayGate = boardStage === "requested" && owed > 0 && order.gateOutcome === null && !freeAsked && (allowed.free || allowed.invoiced);
  // An older database has no payment on its own: there, paying is what checks in.
  const mayPay = owed > 0 && !freeAsked && mayTakeLabPayment(has);
  const canBack = !!boardStage && labStepsBack(boardStage)
    && (has("lab.specimen.manage") || has("lab.result.enter") || has("visit.checkin") || has("payment.record"));
  const more = [
    ...(canBack ? [{ key: "back", label: t("stage.back"), onClick: () => setDialog("back") }] : []),
    ...(canCancel ? [{ key: "cancel", label: t("labx.cancelRequest"), danger: true, onClick: () => setCancelling(true) }] : []),
  ];

  return (
    <>
      <div className="flex flex-col gap-5 print:hidden">
        {error && <Alert>{t(error)}</Alert>}
        {seesWorklist || !isDoctor
          ? <Link to="/lab" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("labx.tabWorklist")}</Link>
          : <Link to="/lab/confirm" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("labx.backToConfirm")}</Link>}
        {/* UAT-45: the patient is the headline; the request number is small. Cancel is in ⋯ (UAT-42). */}
        <PageHeader title={<span data-testid="lab-order-patient">{patientName(order)}</span>}
          badges={(order.urgent || order.registeredAtLab) && (
            <>
              {order.urgent && <Badge tone="danger">{t("labOrder.urgent")}</Badge>}
              {order.registeredAtLab && <Badge tone="neutral">{t("labx.registeredAtLab")}</Badge>}
            </>
          )}
          action={more.length > 0 ? (
            <MoreMenu label={t("labx.moreActions", { number: order.orderNumber })} title={t("labx.moreShort")}
              items={more} />
          ) : undefined}>
          <p className="flex w-full flex-wrap gap-x-2 text-sm text-muted">
            <span className="font-mono">{order.patientNumber}</span>
            <span>· {t(`patients.sex.${order.sex}` as TranslationKey)} · {patientAge(t, order)}</span>
            <span>· <span className="font-mono" data-testid="lab-order-number">{order.orderNumber}</span></span>
            <span>· {requesterLabel(t, order)}</span>
            <span>· {when(order.createdAt)}</span>
          </p>
          {order.clinicalInfo && <p className="w-full text-sm"><span className="text-muted">{t("labOrder.clinicalInfo")} : </span>{order.clinicalInfo}</p>}
        </PageHeader>
        <Lifecycle order={order} />
        {critical && <Alert>{t("labResult.criticalAlert")}</Alert>}
        {boardStage === "requested" && allowed.pay_later && (
          <div><Button disabled={steps.busy === order.id} onClick={() => steps.checkIn(order)} data-testid="lab-check-in">
            {t(order.inClinic ? "checkIn.sendToSample" : "checkIn.action")}</Button></div>
        )}
        {(owed > 0 || receipts.length > 0) && (
          <section aria-labelledby="pay-title" className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-4" data-testid="lab-payment">
            <h2 id="pay-title" className="text-lg font-bold">{t("labx.payTitle")}</h2>
            {owed > 0 && (
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-warning" data-testid="badge-unpaid">{t("checkIn.unpaid")}</span>
                <span className="font-bold tabular-nums" data-testid="lab-due">{money(owed, currency as CurrencyCode)}</span>
              </p>
            )}
            {owed > 0 && freeAsked && <p className="text-sm text-muted">{t("gate.badge.free_requested")}</p>}
            {owed > 0 && !freeAsked && !mayTakeLabPayment(has) && <p className="text-sm text-muted">{t("labx.payAtCashier")}</p>}
            {(mayPay || mayGate) && (
              <div className="flex flex-wrap gap-2">
                {mayPay && <Button variant="soft" onClick={() => steps.pay(order)} data-testid="lab-pay">{t("stage.paymentAction")}</Button>}
                {mayGate && <Button variant="quiet" onClick={() => setDialog("gate")} data-testid="lab-gate">{t("checkIn.freeOrInvoice")}</Button>}
              </div>
            )}
            {receipts.length > 0 && (
              <ul role="status">
                {receipts.map((id) => (
                  <li key={id}><Link to={`/finance/invoices/receipts/${id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">
                    {t("labx.openReceipt")}</Link></li>
                ))}
              </ul>
            )}
          </section>
        )}

        {requested.length > 0 && (
          <section aria-labelledby="collect-title" className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-4">
            <h2 id="collect-title" className="text-lg font-bold">{t("labSample.toCollect")}</h2>
            {canCollect && !order.payFirst
              ? <CollectForm organizationId={organizationId} order={order} items={requested}
                  onSaved={(o) => { setOrder(o); steps.sampled(o); }} />
              : <ul>{requested.map((i) => <li key={i.id}>{i.testName}</li>)}</ul>}
          </section>
        )}

        {order.specimens.length > 0 && (
          <section aria-labelledby="samples-title" className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="samples-title" className="text-lg font-bold">{t("labSample.title")}</h2>
              {live.length > 0 && <Button variant="secondary" size="sm" onClick={() => window.print()}>{t("labSample.printLabels")}</Button>}
            </div>
            <ul className="flex flex-col">
              {order.specimens.map((s) => (
                <SpecimenRow key={`${s.id}-${s.rowVersion}`} organizationId={organizationId} order={order} specimen={s} when={when}
                  canReject={canCollect && !s.rejectedAt && order.items.every((i) => i.specimenId !== s.id || i.status === "collected")}
                  onChange={setOrder} />
              ))}
            </ul>
          </section>
        )}

        {sampled.length > 0 && (
          <section aria-labelledby="results-title" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="results-title" className="text-lg font-bold">{t("labResult.title")}</h2>
              {order.stage !== "done" && order.items.some((i) => i.validatedVersion > 0 && i.status !== "cancelled") && (
                <Link to={`/lab/orders/${order.id}/report`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">
                  {t("labReport.open")}
                </Link>
              )}
            </div>
            {sampled.map((i) => (
              <ResultBlock key={`${i.id}-${i.rowVersion}`} organizationId={organizationId} item={i} result={resultOf(i)}
                canEnter={canEnter && i.status !== "cancelled"} canValidate={canValidate} isDoctor={isDoctor} secondValidation={order.secondValidation}
                when={when} onSaved={setOrder}
                extra={canEnter && i.status !== "cancelled" ? <ExtraUse organizationId={organizationId} item={i} /> : null} />
            ))}
          </section>
        )}
        {order.stage === "done" && <DeliverPanel organizationId={organizationId} order={order} when={when} onDelivered={setOrder} />}
        {canCancel && cancelling && (
          <CancelPanel organizationId={organizationId} order={order} onCancelled={(o) => { setCancelling(false); setOrder(o); }}
            onClose={() => setCancelling(false)} />
        )}
      </div>
      <Labels order={order} when={when} />
      {steps.sheet}
      <ToastBar toast={toast} onHold={hold} onClear={clear} />
      <Suspense fallback={null}>
        {dialog === "gate" && (
          <GateDialog name={patientName(order)} target={{ visitId: order.visitId, labOrderId: order.id }} organizationId={organizationId}
            siteId={order.facilityId ?? labSite} timeZone={order.timezone} dueMinor={order.dueMinor}
            currency={currency} has={has} only={["free", "invoiced"]} onClose={() => setDialog(null)}
            onDecided={(r) => {
              setDialog(null);
              say(t(r.requested ? "gate.freeAsked" : "gate.decided", { name: titleCaseName(order) }));
              void reread();
            }} />
        )}
        {dialog === "back" && (
          <ReasonDialog title={t("stage.backTitle", { name: patientName(order) })} help={t("stage.backHelp")} confirm={t("stage.back")}
            onClose={() => setDialog(null)}
            onSubmit={async (reason) => {
              await stepBack(organizationId, { labOrderId: order.id, rowVersion: order.rowVersion }, reason, newIdempotencyKey());
              setDialog(null);
              await reread();
            }} />
        )}
      </Suspense>
    </>
  );
}

function CollectForm({ organizationId, order, items, onSaved }: {
  organizationId: string; order: LabOrderDetail; items: LabOrderItem[]; onSaved: (o: LabOrderDetail) => void;
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState(() => items.map((i) => i.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const type = (i: LabOrderItem) => order.entries.find((r) => r.itemId === i.id)?.sampleType ?? "other";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (picked.length === 0) { setError("error.INVALID_TESTS"); return; }
    setBusy(true);
    setError(null);
    try {
      onSaved(await collectLabSamples(organizationId, order.id, picked, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("labSample.toCollect")} className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t("labSample.hint")}</p>
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <fieldset className="flex flex-col">
        <legend className="sr-only">{t("worklist.tests")}</legend>
        {items.map((i) => (
          <label key={i.id} className="flex items-center gap-2 border-t border-line-soft py-1.5 first:border-t-0">
            <input type="checkbox" className="size-5 accent-brand" checked={picked.includes(i.id)}
              onChange={(e) => setPicked(e.target.checked ? [...picked, i.id] : picked.filter((p) => p !== i.id))} />
            <span className="font-semibold">{i.testName}</span>
            <span className="text-sm text-muted">· {t(sampleKey(type(i)))}</span>
            {i.note && <span className="text-sm text-muted">· {i.note}</span>}
          </label>
        ))}
      </fieldset>
      <div>
        <Button type="submit" size="sm" disabled={busy}>{t("labSample.collect", { count: picked.length })}</Button>
      </div>
    </form>
  );
}

function SpecimenRow({ organizationId, order, specimen, when, canReject, onChange }: {
  organizationId: string; order: LabOrderDetail; specimen: Specimen; when: (iso: string) => string; canReject: boolean;
  onChange: (o: LabOrderDetail) => void;
}) {
  const { t } = useI18n();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const names = specimen.itemIds.map((id) => order.items.find((i) => i.id === id)?.testName).filter(Boolean).join(", ");
  const rejected = specimen.rejectedAt !== null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) { setError("labSample.reasonRequired"); return; }
    setBusy(true);
    setError(null);
    try {
      onChange(await rejectLabSample(organizationId, specimen, reason, newIdempotencyKey()));
    } catch (caught) {
      const key = errorMessageKey(caught);
      setError(key === "error.REASON_REQUIRED" ? "labSample.reasonRequired" : key);
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 border-t border-line-soft py-2 first:border-t-0" data-testid="lab-specimen">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={rejected ? "text-muted line-through" : ""}>
          <span className="font-mono font-semibold">{specimen.specimenNumber}</span>
          <span> · {t(sampleKey(specimen.sampleType))} · {names}</span>
        </span>
        <span className="flex flex-wrap items-center gap-2 text-sm text-muted">
          {t("labSample.takenBy", { name: specimen.collectedByName, date: when(specimen.collectedAt) })}
          {canReject && !rejecting && (
            <Button variant="secondary" size="sm" aria-label={t("labSample.rejectOne", { number: specimen.specimenNumber })}
              onClick={() => setRejecting(true)}>{t("labSample.reject")}</Button>
          )}
        </span>
      </div>
      {rejected && <p className="text-sm text-danger">{t("labSample.rejectedBecause", { reason: specimen.rejectReason ?? "" })}</p>}
      {rejecting && (
        <form onSubmit={(e) => void submit(e)} aria-label={t("labSample.rejectOne", { number: specimen.specimenNumber })}
          className="flex flex-wrap items-end gap-2 rounded-lg bg-canvas p-3">
          {error && <p className="w-full text-[13px] text-danger" role="alert">{t(error)}</p>}
          <p className="w-full text-sm text-muted">{t("labSample.rejectHint")}</p>
          <div className="min-w-60 flex-1">
            <TextField label={t("labSample.rejectReason")} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button variant="secondary" size="sm" onClick={() => setRejecting(false)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="danger" size="sm" disabled={busy}>{t("labSample.confirmReject")}</Button>
        </form>
      )}
    </li>
  );
}

function ResultBlock({ organizationId, item, result, canEnter, canValidate, isDoctor, secondValidation, when, onSaved, extra }: {
  organizationId: string; item: LabOrderItem; result: ItemResult | undefined; canEnter: boolean; canValidate: boolean; isDoctor: boolean;
  extra?: ReactNode;
  secondValidation: boolean; when: (iso: string) => string; onSaved: (o: LabOrderDetail) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const saved = result?.values ? result : null;
  const open = canEnter && (editing || !saved);
  const validated = item.status === "validated";
  const waitingValidation = item.status === "resulted";
  const blockedBySelf = secondValidation && (result?.enteredByMe ?? false);
  // UAT-46: a result that is not normal waits for a doctor.
  const forDoctor = needsDoctor(item.resultFlag) && !isDoctor;

  async function validate() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await validateLabResult(organizationId, item, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <article className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-4" aria-label={item.testName} data-testid="lab-result">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">
          {item.testName}
          {item.specimenNumber && <span className="font-mono text-sm font-normal text-muted"> · {item.specimenNumber}</span>}
        </h3>
        <span className="flex items-center gap-2">
          <Badge tone={validated ? "success" : "brand"}>{t(`labOrder.status.${item.status}`)}</Badge>
          <FlagBadge flag={item.resultFlag} />
        </span>
      </div>
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      {saved && !open && (
        <>
          <ValuesTable values={saved.values!} />
          {saved.comment && <p className="text-sm"><span className="text-muted">{t("labResult.comment")} : </span>{saved.comment}</p>}
          {saved.correctionReason && (
            <p className="text-sm"><span className="text-muted">{t("labResult.correctionReason")} : </span>{saved.correctionReason}</p>
          )}
          <div className="flex flex-col gap-1 text-sm text-muted">
            <p>
              {t("labResult.enteredBy", { name: saved.enteredByName ?? "", date: when(saved.enteredAt!) })}
              {saved.version! > 1 && ` · ${t("labResult.version", { n: saved.version! })}`}
            </p>
            {validated && saved.validatedAt && (
              <p className="font-semibold text-success">{t("labResult.validatedBy", { name: saved.validatedByName ?? "", date: when(saved.validatedAt) })}</p>
            )}
            {waitingValidation && saved.validatedVersion > 0 && (
              <p>{t("labResult.correcting", { n: saved.validatedVersion })}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {waitingValidation && canValidate && !blockedBySelf && !forDoctor && (
              <Button size="sm" disabled={busy} onClick={() => void validate()}>{t("labResult.validate")}</Button>
            )}
            {waitingValidation && canValidate && forDoctor && (
              <p className="text-sm font-semibold text-warning" data-testid="lab-waiting-doctor">{t("labx.waitingDoctor")}</p>
            )}
            {waitingValidation && canValidate && blockedBySelf && !forDoctor && <p className="text-sm text-muted">{t("labResult.otherValidates")}</p>}
            {canEnter && <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{t("labResult.correct")}</Button>}
          </div>
        </>
      )}
      {!saved && !canEnter && <p className="text-sm text-muted">{t("labResult.waiting")}</p>}
      {open && result && (
        <ResultForm organizationId={organizationId} item={item} result={result} needsReason={item.validatedVersion > 0}
          onCancel={saved ? () => setEditing(false) : undefined} onSaved={onSaved} />
      )}
      {extra}
    </article>
  );
}

function ResultForm({ organizationId, item, result, needsReason, onCancel, onSaved }: {
  organizationId: string; item: LabOrderItem; result: ItemResult; needsReason: boolean; onCancel?: () => void;
  onSaved: (o: LabOrderDetail) => void;
}) {
  const { t, locale } = useI18n();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(result.parameters.map((p) => {
    const old = result.values?.find((v) => v.key === p.key)?.value;
    return [p.key, old === null || old === undefined ? "" : String(old).replace(".", locale === "fr" ? "," : ".")];
  })));
  const [comment, setComment] = useState(result.comment ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const out: Record<string, number | string | null> = {};
    for (const p of result.parameters) {
      const raw = (values[p.key] ?? "").trim();
      if (p.kind === "number") {
        const n = Number(raw.replace(",", "."));
        if (!raw || !Number.isFinite(n)) { setError("labResult.missing"); return; }
        out[p.key] = n;
      } else if (p.kind === "choice") {
        if (!raw) { setError("labResult.missing"); return; }
        out[p.key] = raw;
      } else out[p.key] = raw || null;
    }
    if (needsReason && reason.trim().length < 3) { setError("labResult.reasonRequired"); return; }
    setBusy(true);
    setError(null);
    try {
      onSaved(await enterLabResult(organizationId, item, out, comment, needsReason ? reason : null, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("labResult.formFor", { test: item.testName })} className="flex flex-col gap-3">
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {result.parameters.map((p) => {
          const label = p.unit ? `${p.name} (${p.unit})` : p.name;
          const set = (v: string) => setValues({ ...values, [p.key]: v });
          if (p.kind === "choice") {
            return (
              <SelectField key={p.key} label={label} value={values[p.key] ?? ""} onChange={(e) => set(e.target.value)}>
                <option value="">—</option>
                {(p.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
              </SelectField>
            );
          }
          return (
            <TextField key={p.key} label={label} value={values[p.key] ?? ""} maxLength={p.kind === "text" ? 300 : 20}
              inputMode={p.kind === "number" ? "decimal" : undefined} onChange={(e) => set(e.target.value)} />
          );
        })}
      </div>
      {needsReason && (
        <TextField label={t("labResult.correctionReason")} hint={t("labResult.correctionHint")} value={reason} maxLength={300}
          onChange={(e) => setReason(e.target.value)} />
      )}
      <TextAreaField label={t("labResult.commentOptional")} value={comment} maxLength={500} rows={2} onChange={(e) => setComment(e.target.value)} />
      <div className="flex gap-2">
        {onCancel && <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>}
        <Button type="submit" size="sm" disabled={busy}>{t("labResult.save")}</Button>
      </div>
    </form>
  );
}

/** Printed only: one label per sample that was not rejected. */
function Labels({ order, when }: { order: LabOrderDetail; when: (iso: string) => string }) {
  const { t } = useI18n();
  return (
    <div className="hidden flex-wrap gap-3 print:flex" data-testid="lab-labels">
      {order.specimens.filter((s) => !s.rejectedAt).map((s) => (
        <div key={s.id} className="flex w-[62mm] flex-col border border-ink p-2 text-[11px] leading-tight break-inside-avoid">
          <span className="font-mono text-[15px] font-bold">{s.specimenNumber}</span>
          <span className="font-semibold">{patientName(order)}</span>
          <span>{order.patientNumber} · {t(`patients.sex.${order.sex}` as TranslationKey)} · {patientAge(t, order)}</span>
          <span>{t(sampleKey(s.sampleType))} · {when(s.collectedAt)}</span>
          <span>{s.itemIds.map((id) => order.items.find((i) => i.id === id)?.testName).filter(Boolean).join(", ")}</span>
        </div>
      ))}
    </div>
  );
}
