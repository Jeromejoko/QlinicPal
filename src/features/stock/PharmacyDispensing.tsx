import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { buttonClass, cardClass } from "@/components/ui/styles";
import type { PrescriptionItem } from "@/features/clinical/notes-api";
import { MedicineLine } from "@/features/clinical/PlanEditors";
import { patientAge, patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { formatPhone } from "@/lib/phone";
import { parseQuantity, stockOnHand, type Location, type OnHand } from "./api";
import { useDay, useQuantity } from "./helpers";
import {
  billPrescription, dispensePrescription, getPrescriptionDispensing, listBatchRecipients, listDispensations, listPharmacyQueue, returnDispensed,
  type Decision, type Dispensation, type LineState, type Recipient, type Rx, type SaleRecipient, type RxGiven, type RxLine, type RxPatient,
} from "./pharmacy-api";
import { AreaTexts } from "@/components/AreaTexts";

const STATE_TONE: Record<LineState, "brand" | "success" | "neutral" | "danger"> = {
  open: "brand", partial: "brand", done: "success", closed: "neutral",
};
type Choice = "later" | "full" | "partial" | "unavailable" | "declined";
const CHOICES: Choice[] = ["later", "full", "partial", "unavailable", "declined"];

function useWhen() {
  const { locale } = useI18n();
  return (iso: string, timeZone: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
}
function useMoney() {
  const { locale } = useI18n();
  return (minor: number, currency: string | null) =>
    format(money(minor, (currency ?? "XAF") as Parameters<typeof money>[1]), locale === "fr" ? "fr-CM" : "en-CM");
}

function PatientLine({ patient }: { patient: RxPatient }) {
  const { t } = useI18n();
  return (
    <span>
      <span className="font-semibold">{patientName(patient)}</span>
      <span className="text-sm text-muted">
        {" · "}{patient.patientNumber} · {t(`patients.sex.${patient.sex}` as TranslationKey)} · {patientAge(t, patient)}
      </span>
    </span>
  );
}

/** "To give out": the site's prescriptions with a line still to give, oldest first. */
export function DispenseQueue({ organizationId, location }: { organizationId: string; location: Location }) {
  const { t } = useI18n();
  const when = useWhen();
  const [rows, setRows] = useState<Rx[] | null>(null);
  // "?note=<id>" (the queue board's Pharmacy tag, 03.08c-queue-simplify.md) opens that prescription at once.
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(window.location.search).get("note"));
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    try {
      setRows(await listPharmacyQueue(organizationId, location.facilityId));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, location.facilityId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (open) {
    return <RxPanel organizationId={organizationId} location={location} noteId={open}
      onBack={() => { setOpen(null); void refresh(); }} />;
  }
  return (
    <div className="flex flex-col gap-3" data-testid="pharmacy-queue">
      {error && <Alert>{t(error)}</Alert>}
      {!rows && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="text-muted">{t("pharmacy.queueEmpty")}</p>}
      {rows?.map((rx) => (
        <div key={rx.noteId} className={`${cardClass} flex flex-col gap-2 p-4`} data-testid="pharmacy-rx">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PatientLine patient={rx.patient} />
            <Button variant={rx.state === "open" ? "primary" : "secondary"}
              aria-label={t("pharmacy.serveTitle", { name: patientName(rx.patient) })} onClick={() => setOpen(rx.noteId)}>
              {t("pharmacy.serve")}
            </Button>
          </div>
          <p className="text-sm text-muted">
            {rx.serviceLabel ? <span className="font-mono text-base font-bold text-ink" data-testid="pharmacy-number">{rx.serviceLabel}</span>
              : t("pharmacy.ticket", { n: rx.ticketNumber })} · {t("pharmacy.rxBy", { name: rx.doctorName ?? "—", when: when(rx.signedAt, rx.timezone) })}
          </p>
          <ul className="flex flex-wrap gap-2">
            {rx.lines.map((l) => (
              <li key={l.index}>
                <Badge tone={STATE_TONE[l.state]}>{l.item.medicine} · {t(`pharmacy.state.${l.state}`)}</Badge>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** One prescription: what was given, take back, and give out what is still open. */
export function RxPanel(props: { organizationId: string; location: Location; noteId: string; onBack: () => void }) {
  return <AreaTexts areas="queue"><RxPanelBody {...props} /></AreaTexts>;
}

function RxPanelBody({ organizationId, location, noteId, onBack }: {
  organizationId: string; location: Location; noteId: string; onBack: () => void;
}) {
  const { t } = useI18n();
  const when = useWhen();
  const [rx, setRx] = useState<Rx | null>(null);
  const [stock, setStock] = useState<OnHand[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);

  const reload = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([getPrescriptionDispensing(organizationId, noteId), stockOnHand(organizationId, null, location.id)]);
      setRx(r);
      setStock(s);
      setFormKey((k) => k + 1);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, noteId, location.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void reload();
  }, [reload]);

  return (
    <div className="flex flex-col gap-4" data-testid="pharmacy-rx-panel">
      <div>
        <button type="button" onClick={onBack} className={buttonClass("secondary", "md")}>{t("pharmacy.back")}</button>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {done && <Alert tone="info">{done}</Alert>}
      {!rx && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rx && (
        <>
          <div className="flex flex-col gap-1">
            <h2 className="text-lg"><PatientLine patient={rx.patient} /></h2>
            <p className="text-sm text-muted">
              {t("pharmacy.ticket", { n: rx.ticketNumber })} · {t("pharmacy.rxBy", { name: rx.doctorName ?? "—", when: when(rx.signedAt, rx.timezone) })}
              {rx.amended && <> · {t("file.amended")}</>}
            </p>
          </div>
          <DispenseForm key={formKey} organizationId={organizationId} location={location} rx={rx} stock={stock}
            onSaved={(next) => { setRx(next); setDone(t("pharmacy.saved")); setError(null); void reload(); }}
            onStale={() => void reload()} />
          <GivenHistory organizationId={organizationId} rx={rx}
            onReturned={(next, message) => { setRx(next); setDone(message); void reload(); }} />
        </>
      )}
    </div>
  );
}

interface LineDraft { choice: Choice; itemId: string; quantity: string; lotId: string }

function DispenseForm({ organizationId, location, rx, stock, onSaved, onStale }: {
  organizationId: string; location: Location; rx: Rx; stock: OnHand[]; onSaved: (rx: Rx) => void; onStale: () => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const fmt = useMoney();
  const openLines = rx.lines.filter((l) => l.state === "open" || l.state === "partial");
  const [drafts, setDrafts] = useState<Record<number, LineDraft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // One key per form: a retry after a lost connection gives out nothing twice.
  const [key] = useState(newIdempotencyKey);
  if (openLines.length === 0) return null;

  const usable = stock.filter((r) => !r.item.archived && r.lots.some((l) => !l.expired && l.quantity > 0));
  const draft = (i: number): LineDraft => drafts[i] ?? { choice: "later", itemId: "", quantity: "", lotId: "" };
  const set = (i: number, patch: Partial<LineDraft>) => setDrafts((d) => ({ ...d, [i]: { ...draft(i), ...patch } }));

  // Pay before service: the priced lines being given that have no bill yet, or a bill for another medicine or quantity.
  const toBill = rx.payFirst ? openLines.flatMap((l) => {
    const d = draft(l.index);
    const row = usable.find((r) => r.item.id === d.itemId);
    const amount = parseQuantity(d.quantity);
    if (!(d.choice === "full" || d.choice === "partial") || !row || row.item.priceMinor === null || amount === null) return [];
    const bill = rx.bills.find((b) => b.index === l.index);
    return bill && bill.itemId === d.itemId && bill.quantity >= amount ? [] : [{ index: l.index, itemId: d.itemId, quantity: amount }];
  }) : [];
  async function bill() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await billPrescription(organizationId, rx.noteId, toBill, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const decisions: Decision[] = [];
    for (const l of openLines) {
      const d = draft(l.index);
      if (d.choice === "later") continue;
      if (d.choice === "unavailable" || d.choice === "declined") { decisions.push({ index: l.index, outcome: d.choice }); continue; }
      const amount = parseQuantity(d.quantity);
      if (!d.itemId || amount === null) { setError("pharmacy.itemRequired"); return; }
      decisions.push({ index: l.index, outcome: d.choice, itemId: d.itemId, quantity: amount, lotId: d.lotId || null });
    }
    if (decisions.length === 0) { setError("pharmacy.nothingDecided"); return; }
    setBusy(true);
    setError(null);
    try {
      onSaved(await dispensePrescription(organizationId, rx.noteId, location.id, decisions, key));
    } catch (caught) {
      const k = errorMessageKey(caught);
      setError(k);
      setBusy(false);
      if (k === "error.ALREADY_DISPENSED") onStale();
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("pharmacy.serveTitle", { name: patientName(rx.patient) })}
      className={`${cardClass} flex flex-col gap-4 p-4`}>
      {error && <Alert>{t(error)}</Alert>}
      <ol className="flex flex-col gap-4">
        {openLines.map((l) => {
          const d = draft(l.index);
          const row = usable.find((r) => r.item.id === d.itemId);
          const giving = d.choice === "full" || d.choice === "partial";
          return (
            <li key={l.index} className="flex flex-col gap-2 border-b border-line-soft pb-4 last:border-b-0 last:pb-0" data-testid="dispense-line">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="flex flex-col text-[15px]"><MedicineLine t={t} item={l.item as PrescriptionItem} /></span>
                <Badge tone={STATE_TONE[l.state]}>{t(`pharmacy.state.${l.state}`)}</Badge>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-64">
                  <SelectField label={`${t("pharmacy.decision")} · ${l.item.medicine}`} value={d.choice}
                    onChange={(e) => set(l.index, { choice: e.target.value as Choice })}>
                    {CHOICES.map((c) => <option key={c} value={c}>{t(`pharmacy.decision.${c}`)}</option>)}
                  </SelectField>
                </div>
                {giving && (
                  <>
                    <div className="w-72">
                      <SelectField label={`${t("pharmacy.item")} · ${l.item.medicine}`} value={d.itemId}
                        onChange={(e) => set(l.index, { itemId: e.target.value, lotId: "" })}>
                        <option value="">{t("pharmacy.chooseItem")}</option>
                        {usable.map((r) => (
                          <option key={r.item.id} value={r.item.id}>
                            {r.item.name} · {qty(r.lots.filter((x) => !x.expired).reduce((a, x) => a + x.quantity, 0), r.item.unit)}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                    <div className="w-36">
                      <TextField label={`${t("pharmacy.quantity", { unit: row?.item.unit ?? "" })} · ${l.item.medicine}`}
                        inputMode="decimal" value={d.quantity} onChange={(e) => set(l.index, { quantity: e.target.value })} />
                    </div>
                    {row && row.item.tracksBatches && (
                      <div className="w-72">
                        <SelectField label={`${t("pharmacy.batch")} · ${l.item.medicine}`} value={d.lotId}
                          onChange={(e) => set(l.index, { lotId: e.target.value })}>
                          <option value="">{t("pharmacy.batchAuto")}</option>
                          {row.lots.filter((x) => !x.expired && x.quantity > 0).map((x) => (
                            <option key={x.lotId} value={x.lotId}>
                              {t("pharmacy.batchOption", { batch: x.batchNumber ?? "—", date: x.expiryDate ? day(x.expiryDate) : "—",
                                qty: qty(x.quantity, row.item.unit) })}
                            </option>
                          ))}
                        </SelectField>
                      </div>
                    )}
                  </>
                )}
              </div>
              {giving && row && (
                <p className="text-sm text-muted">
                  {row.item.priceMinor !== null
                    ? <>{t("pharmacy.price", { price: fmt(row.item.priceMinor, row.item.currency) })} {t("pharmacy.wholeUnits")}</>
                    : t("pharmacy.noPrice")}
                </p>
              )}
              {(() => {
                const b = rx.bills.find((x) => x.index === l.index);
                return rx.payFirst && b ? (
                  <p data-testid="rx-bill-state">
                    <Badge tone={b.settled ? "success" : "danger"}>
                      {b.settled ? t("pharmacy.rxBillPaid", { qty: b.quantity }) : t("pharmacy.rxBillUnpaid", { qty: b.quantity })}
                    </Badge>
                  </p>
                ) : null;
              })()}
            </li>
          );
        })}
      </ol>
      {rx.payFirst && <p className="text-sm text-muted">{t("pharmacy.payFirstHelp")}</p>}
      <div className="flex flex-wrap gap-2">
        {toBill.length > 0 && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void bill()} data-testid="rx-bill">
            {t("pharmacy.billFirst")}
          </Button>
        )}
        <Button type="submit" disabled={busy}>{t("pharmacy.confirm")}</Button>
      </div>
    </form>
  );
}

function GivenHistory({ organizationId, rx, onReturned }: {
  organizationId: string; rx: Rx; onReturned: (rx: Rx, message: string) => void;
}) {
  const { t } = useI18n();
  const lines = rx.lines.filter((l) => l.given.length > 0);
  const [taking, setTaking] = useState<string | null>(null);
  if (lines.length === 0) return null;
  return (
    <div className={`${cardClass} flex flex-col gap-3 p-4`} data-testid="pharmacy-given">
      <h3 className="font-bold">{t("pharmacy.tab.given")}</h3>
      <ul className="flex flex-col gap-3">
        {lines.map((l) => (
          <li key={l.index} className="flex flex-col gap-1">
            <span className="font-semibold">{l.item.medicine} <Badge tone={STATE_TONE[l.state]}>{t(`pharmacy.state.${l.state}`)}</Badge></span>
            <ul className="flex flex-col gap-2 pl-3">
              {l.given.map((g) => (
                <GivenRow key={g.lineId} g={g} line={l} timezone={rx.timezone} organizationId={organizationId}
                  taking={taking === g.lineId} onTake={() => setTaking(g.lineId)} onCancel={() => setTaking(null)}
                  onReturned={(next, message) => { setTaking(null); onReturned(next, message); }} />
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GivenRow({ g, line, timezone, organizationId, taking, onTake, onCancel, onReturned }: {
  g: RxGiven; line: RxLine; timezone: string; organizationId: string; taking: boolean;
  onTake: () => void; onCancel: () => void; onReturned: (rx: Rx, message: string) => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const when = useWhen();
  const left = (g.quantity ?? 0) - g.returned;
  const bill = g.invoiceStatus === null ? null : g.invoiceStatus === "draft" ? "pharmacy.billDraft"
    : g.invoiceStatus === "paid" ? "pharmacy.billPaid" : "pharmacy.billIssued";
  return (
    <li className="flex flex-col gap-1 text-[15px]" data-testid="pharmacy-given-row">
      <span>
        <Badge tone="neutral">{t(`pharmacy.outcome.${g.outcome}`)}</Badge>{" "}
        {g.itemName
          ? t("pharmacy.givenLine", { qty: qty(g.quantity ?? 0, g.unit ?? ""), item: g.itemName, when: when(g.dispensedAt, timezone),
            name: g.dispensedByName ?? "—" })
          : <span className="text-muted">{when(g.dispensedAt, timezone)} · {g.dispensedByName ?? "—"}</span>}
        {g.returned > 0 && <> · {t("pharmacy.returned", { qty: qty(g.returned, g.unit ?? "") })}</>}
        {bill && <> · <span className="text-muted">{t(bill as TranslationKey)}</span></>}
      </span>
      {g.batches.length > 0 && (
        <span className="text-sm text-muted">
          {t("pharmacy.batches", { list: g.batches.map((b) => `${b.batchNumber ?? "—"} (${qty(b.quantity)})`).join(", ") })}
        </span>
      )}
      {g.itemName && left > 0 && !taking && (
        <div>
          <Button variant="secondary" aria-label={t("pharmacy.takeBackTitle", { item: g.itemName })} onClick={onTake}>
            {t("pharmacy.takeBack")}
          </Button>
        </div>
      )}
      {taking && g.itemName && (
        <ReturnForm organizationId={organizationId} g={g} max={left} medicine={line.item.medicine}
          onCancel={onCancel} onReturned={onReturned} />
      )}
    </li>
  );
}

function ReturnForm({ organizationId, g, max, medicine, onCancel, onReturned }: {
  organizationId: string; g: RxGiven; max: number; medicine: string; onCancel: () => void;
  onReturned: (rx: Rx, message: string) => void;
}) {
  const { t } = useI18n();
  const fmt = useMoney();
  const [quantity, setQuantity] = useState("");
  const [restock, setRestock] = useState("yes");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [key] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = parseQuantity(quantity);
    if (amount === null) { setError("stock.quantityRequired"); return; }
    if (amount > max) { setError("error.RETURN_TOO_MUCH"); return; }
    if (reason.trim().length < 3) { setError("error.REASON_REQUIRED"); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await returnDispensed(organizationId, { lineId: g.lineId, quantity: amount, restock: restock === "yes", reason }, key);
      onReturned(r.rx, r.refundDueMinor > 0 ? t("pharmacy.refundDue", { amount: fmt(r.refundDueMinor, g.currency) })
        : r.creditedMinor > 0 ? t("pharmacy.credited", { amount: fmt(r.creditedMinor, g.currency) }) : t("pharmacy.returnDone"));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("pharmacy.takeBackTitle", { item: g.itemName ?? medicine })}
      className="flex flex-col gap-3 rounded-card bg-canvas p-3">
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40"><TextField label={t("pharmacy.returnQty", { unit: g.unit ?? "" })} inputMode="decimal" value={quantity}
          onChange={(e) => setQuantity(e.target.value)} required /></div>
        <div className="w-64">
          <SelectField label={t("stock.reason")} value={restock} onChange={(e) => setRestock(e.target.value)}>
            <option value="yes">{t("pharmacy.restock")}</option>
            <option value="no">{t("pharmacy.discard")}</option>
          </SelectField>
        </div>
        <div className="min-w-64 flex-1"><TextField label={t("pharmacy.returnReason")} hint={t("pharmacy.noteHint")} value={reason}
          onChange={(e) => setReason(e.target.value)} maxLength={300} required /></div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{t("pharmacy.takeBack")}</Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}

const localToday = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

/** "Given out": what the pharmacy gave on one day, to reopen a prescription and take medicine back. */
export function GivenOut({ organizationId, location }: { organizationId: string; location: Location }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const when = useWhen();
  const [dayIso, setDayIso] = useState(localToday);
  const [rows, setRows] = useState<Dispensation[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!dayIso) return;
    try {
      setRows(await listDispensations(organizationId, location.facilityId, dayIso, dayIso));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, location.facilityId, dayIso]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (open) {
    return <RxPanel organizationId={organizationId} location={location} noteId={open}
      onBack={() => { setOpen(null); void refresh(); }} />;
  }
  return (
    <div className="flex flex-col gap-3" data-testid="pharmacy-given-out">
      <div className="w-44"><TextField type="date" label={t("pharmacy.day")} value={dayIso} onChange={(e) => setDayIso(e.target.value)} /></div>
      {error && <Alert>{t(error)}</Alert>}
      {rows && rows.length === 0 && <p className="text-muted">{t("pharmacy.givenEmpty")}</p>}
      {rows?.map((d) => (
        <div key={d.id} className={`${cardClass} flex flex-col gap-2 p-4`} data-testid="pharmacy-dispensation">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PatientLine patient={d.patient} />
            <Button variant="secondary" aria-label={t("pharmacy.openRxTitle", { name: patientName(d.patient) })} onClick={() => setOpen(d.noteId)}>
              {t("pharmacy.openRx")}
            </Button>
          </div>
          <p className="text-sm text-muted">{when(d.dispensedAt, d.timezone)} · {d.byName ?? "—"} · {d.locationName}</p>
          <ul className="flex flex-col gap-1 text-[15px]">
            {d.lines.map((l) => (
              <li key={l.lineId}>
                <span className="font-semibold">{l.medicine}</span> · {t(`pharmacy.outcome.${l.outcome}`)}
                {l.itemName && l.quantity !== null && <> · {qty(l.quantity, l.unit ?? "")} {l.itemName}</>}
                {l.returned > 0 && <> · {t("pharmacy.returned", { qty: qty(l.returned, l.unit ?? "") })}</>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Batch recall: who received medicine from each batch of one item at this pharmacy. */
export function RecallPanel({ organizationId, row, onClose }: { organizationId: string; row: OnHand; onClose: () => void }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const [lotId, setLotId] = useState<string | null>(null);
  const [rows, setRows] = useState<{ patients: Recipient[]; sales: SaleRecipient[] } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const lots = row.lots.filter((l) => l.batchNumber);

  async function show(id: string) {
    setLotId(id);
    setRows(null);
    try {
      setRows(await listBatchRecipients(organizationId, id));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }
  const lot = lots.find((l) => l.lotId === lotId);
  return (
    <div className="flex flex-col gap-3" data-testid="pharmacy-recall">
      <div className="flex flex-wrap gap-2">
        {lots.map((l) => (
          <Button key={l.lotId} size="sm" variant={l.lotId === lotId ? "primary" : "secondary"} onClick={() => void show(l.lotId)}>
            {l.batchNumber}{l.expiryDate ? ` · ${day(l.expiryDate)}` : ""}
          </Button>
        ))}
        <Button size="sm" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {lot && rows && (
        <div>
          <p className="font-semibold">{t("pharmacy.recallTitle", { batch: lot.batchNumber ?? "—" })}</p>
          {rows.patients.length === 0 && rows.sales.length === 0 && <p className="text-muted">{t("pharmacy.recallEmpty")}</p>}
          <ul className="flex flex-col gap-1">
            {rows.patients.map((r, i) => (
              <li key={i}>
                <PatientLine patient={r.patient} />
                {" · "}{t("pharmacy.recallLine", { qty: qty(r.quantity, row.item.unit), when: day(r.dispensedAt.slice(0, 10)) })}
              </li>
            ))}
            {rows.sales.map((r, i) => (
              <li key={`sale-${i}`} data-testid="recall-sale">
                <span className="font-semibold">{t("counter.sale")}</span>
                <span className="text-sm text-muted">
                  {" · "}<span className="font-mono">{r.invoiceNumber}</span>
                  {" · "}{r.buyerName ?? t("counter.noBuyer")}{r.buyerPhone ? ` · ${formatPhone(r.buyerPhone)}` : ""}
                </span>
                {" · "}{t("pharmacy.recallLine", { qty: qty(r.quantity, row.item.unit), when: day(r.handedOverAt.slice(0, 10)) })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
