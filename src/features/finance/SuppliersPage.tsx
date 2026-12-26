import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { amountInput, parseAmount } from "@/features/billing/amount";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { canUseExpenses, listCategories, METHOD_ACCOUNTS, type Category, type Method } from "./expenses-api";
import { FinanceTabs } from "./FinanceTabs";
import { isoDay, usePeriod, useWhen } from "./helpers";
import {
  cancelBill, createBill, decideBill, listBills, listSuppliers, payBill, saveSupplier, type Bill, type BillStatus, type Supplier,
} from "./payables-api";
import { PeriodForm } from "./Period";

const STATUS_TONE: Record<BillStatus, "brand" | "danger" | "success" | "neutral"> = {
  pending: "danger", approved: "brand", partially_paid: "brand", paid: "success", rejected: "neutral", cancelled: "neutral",
};

/** 07.10 / 07.11: suppliers, their bills (approved by someone else) and the payments, in one or more parts. */
export function SuppliersPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canUseExpenses(clinic?.permissions);
  const canCreate = clinic?.permissions.has("expense.create") ?? false;
  const period = usePeriod(allowed ? organizationId : undefined);
  const currency = (clinic?.defaultCurrency ?? "XAF") as CurrencyCode;
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const { from, to, siteId } = period;

  const load = useCallback(async (event?: FormEvent) => {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setBills(await listBills(organizationId, siteId || null, from, to));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }, [organizationId, siteId, from, to]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listSuppliers(organizationId).then(setSuppliers, () => setSuppliers([]));
    listCategories(organizationId).then(setCategories, () => setCategories([]));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first list loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later lists load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;
  const replace = (b: Bill) => setBills((list) => list?.map((x) => (x.id === b.id ? b : x)) ?? null);
  const groups: [TranslationKey, Bill[]][] = [
    ["supplier.toApprove", (bills ?? []).filter((b) => b.status === "pending")],
    ["supplier.toPay", (bills ?? []).filter((b) => b.status === "approved" || b.status === "partially_paid")],
    ["supplier.history", (bills ?? []).filter((b) => ["paid", "rejected", "cancelled"].includes(b.status))],
  ];

  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <p className="text-muted">{t("supplier.intro")}</p>
      {canCreate && organizationId && (
        <div className="flex flex-col gap-3">
          <SupplierList organizationId={organizationId} suppliers={suppliers} onSaved={(s) =>
            setSuppliers((list) => (list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s]))} />
          <NewBill organizationId={organizationId} sites={period.sites} suppliers={suppliers.filter((s) => !s.archived)}
            categories={categories.filter((c) => !c.archived)} currency={currency}
            onCreated={(b) => setBills((list) => [b, ...(list ?? [])])} />
        </div>
      )}
      <PeriodForm period={period} busy={busy} onSubmit={(e) => void load(e)} />
      {error && <Alert>{t(error)}</Alert>}
      {bills && groups.map(([title, list]) => (
        <section key={title} className="flex flex-col gap-2" aria-label={t(title)}>
          <h2 className="font-bold">{t(title)} <span className="font-normal text-muted">({list.length})</span></h2>
          {list.length === 0 ? <p className="text-muted">{t("expense.none")}</p>
            : list.map((b) => <BillCard key={b.id} organizationId={organizationId!} bill={b} onChange={replace} />)}
        </section>
      ))}
    </div>
  );
}

function SupplierList({ organizationId, suppliers, onSaved }: {
  organizationId: string; suppliers: Supplier[]; onSaved: (s: Supplier) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(s: Parameters<typeof saveSupplier>[1]) {
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveSupplier(organizationId, s, newIdempotencyKey()));
      if (!s.id) { setName(""); setPhone(""); }
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return <div><Button variant="secondary" onClick={() => setOpen(true)}>{t("supplier.manage", { n: suppliers.length })}</Button></div>;
  }
  return (
    <Card className="flex flex-col gap-4 p-5" role="region" aria-label={t("supplier.listTitle")}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-bold">{t("supplier.listTitle")}</h2>
        <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>{t("supplier.close")}</Button>
      </div>
      <form className="flex flex-wrap items-end gap-3" aria-label={t("supplier.add")} onSubmit={(e) => {
        e.preventDefault();
        if (name.trim().length < 2) return setError("supplier.nameRequired");
        void save({ name, phone });
      }}>
        <div className="w-64"><TextField label={t("supplier.name")} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
        <div className="w-48"><TextField label={t("supplier.phone")} value={phone} maxLength={30} onChange={(e) => setPhone(e.target.value)} /></div>
        <Button type="submit" disabled={busy}>{t("supplier.add")}</Button>
      </form>
      {error && <Alert>{t(error)}</Alert>}
      {suppliers.length === 0 ? <p className="text-muted">{t("supplier.noSuppliers")}</p> : (
        <ul className="divide-y divide-line-soft" data-testid="suppliers">
          {suppliers.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 py-2">
              <p className={s.archived ? "text-muted" : "font-semibold"}>
                {s.name}{s.phone && <span className="font-normal text-muted"> · {s.phone}</span>}
                {" "}{s.archived && <Badge tone="neutral">{t("expense.archived")}</Badge>}
              </p>
              <Button size="sm" variant="secondary" disabled={busy}
                aria-label={`${t(s.archived ? "expense.restore" : "expense.archive")} ${s.name}`}
                onClick={() => void save({ id: s.id, rowVersion: s.rowVersion, name: s.name, phone: s.phone, note: s.note,
                  archived: !s.archived })}>
                {t(s.archived ? "expense.restore" : "expense.archive")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function NewBill({ organizationId, sites, suppliers, categories, currency, onCreated }: {
  organizationId: string; sites: { id: string; name: string }[]; suppliers: Supplier[]; categories: Category[];
  currency: CurrencyCode; onCreated: (b: Bill) => void;
}) {
  const { t } = useI18n();
  const today = isoDay(new Date());
  const [open, setOpen] = useState(false);
  const [siteId, setSiteId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [reference, setReference] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [billDate, setBillDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdempotencyKey);
  const site = siteId || sites[0]?.id || "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = parseAmount(amount.trim(), currency);
    if (!supplierId) return setError("supplier.supplierRequired");
    if (!categoryId) return setError("expense.categoryRequired");
    if (description.trim().length < 3) return setError("expense.descriptionRequired");
    if (!amount.trim() || !value) return setError("expense.amountRequired");
    if (dueDate < billDate) return setError("supplier.dueBeforeBill");
    setBusy(true);
    setError(null);
    try {
      onCreated(await createBill(organizationId, { facilityId: site, supplierId, supplierReference: reference, categoryId, description,
        amountMinor: value, billDate, dueDate }, idem));
      setDescription("");
      setAmount("");
      setReference("");
      setIdem(newIdempotencyKey());
      setOpen(false);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <div><Button onClick={() => setOpen(true)}>{t("supplier.newBill")}</Button></div>;
  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("supplier.newBill")}>
        <h2 className="text-lg font-bold">{t("supplier.newBill")}</h2>
        {suppliers.length === 0 && <p className="text-muted">{t("supplier.addFirst")}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          {sites.length > 1 && (
            <SelectField label={t("checkin.site")} value={site} onChange={(e) => setSiteId(e.target.value)}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          )}
          <SelectField label={t("supplier.supplier")} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">{t("expense.choose")}</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <TextField label={t("supplier.theirReference")} value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
          <SelectField label={t("expense.category")} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">{t("expense.choose")}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
          <TextField label={t("expense.amount")} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <TextField type="date" label={t("supplier.billDate")} value={billDate} max={today} onChange={(e) => setBillDate(e.target.value)} />
          <TextField type="date" label={t("supplier.dueDate")} value={dueDate} min={billDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <TextAreaField label={t("expense.description")} value={description} maxLength={300} rows={2}
          onChange={(e) => setDescription(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div className="flex gap-3">
          <Button type="submit" disabled={busy}>{t("supplier.saveBill")}</Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
        </div>
      </form>
    </Card>
  );
}

function BillCard({ organizationId, bill: b, onChange }: { organizationId: string; bill: Bill; onChange: (b: Bill) => void }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const when = useWhen();
  const [mode, setMode] = useState<"reject" | "pay" | null>(null);
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<Method>("cash");
  const [provider, setProvider] = useState("mtn");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const day = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" })
    .format(new Date(`${iso}T00:00:00Z`));
  const late = (b.status === "approved" || b.status === "partially_paid") && b.dueDate < isoDay(new Date());

  async function run(action: () => Promise<Bill>, mapReason?: TranslationKey) {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      setMode(null);
    } catch (caught) {
      const code = errorMessageKey(caught);
      setError(code === "error.REASON_REQUIRED" && mapReason ? mapReason
        : code === "error.INVALID_TRANSITION" ? "supplier.alreadyDone" : code);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-2 p-4" role="article" aria-label={b.billNumber}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p>
          <span className="font-mono text-sm">{b.billNumber}</span> · <span className="font-semibold">{b.supplierName}</span>
          {" "}<Badge tone={STATUS_TONE[b.status]}>{t(`supplier.status.${b.status}`)}</Badge>
          {late && <>{" "}<Badge tone="danger">{t("supplier.late")}</Badge></>}
        </p>
        <p className="text-lg font-bold tabular-nums">{money(b.amountMinor, b.currency)}</p>
      </div>
      <p>{b.description} <span className="text-sm text-muted">· {b.categoryName}{b.supplierReference && ` · ${b.supplierReference}`}</span></p>
      <p className="text-sm text-muted">
        {t("supplier.dates", { bill: day(b.billDate), due: day(b.dueDate) })}
        {" · "}{t("expense.askedBy", { name: b.requestedByName, date: when(b.requestedAt, b.timezone) })}
      </p>
      {b.decidedAt && b.status !== "cancelled" && (
        <p className="text-sm">
          {t(b.status === "rejected" ? "expense.rejectedBy" : "expense.approvedBy", { name: b.decidedByName ?? "—" })}
          {b.decisionNote && ` · ${b.decisionNote}`}
        </p>
      )}
      {b.payments.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-sm" aria-label={t("supplier.payments")}>
          {b.payments.map((p) => (
            <li key={p.id}>
              {t("supplier.paymentLine", { amount: money(p.amountMinor, b.currency), name: p.paidByName ?? "—",
                date: when(p.paidAt, b.timezone), method: t(`paymentMethod.${p.method}`) })}
              {p.reference && ` · ${p.reference}`}
              {p.method === "cash" && ` · ${t(p.inRegister ? "expense.fromRegister" : "expense.outsideRegister")}`}
            </li>
          ))}
        </ul>
      )}
      {b.paidMinor > 0 && b.dueMinor > 0 && (
        <p className="text-sm font-semibold">{t("supplier.left", { amount: money(b.dueMinor, b.currency) })}</p>
      )}
      {b.status === "pending" && b.mine && !b.canDecide && <p className="text-sm text-muted">{t("expense.waitingOther")}</p>}
      {mode === null && (b.canDecide || b.canPay || b.canCancel) && (
        <div className="flex flex-wrap gap-2">
          {b.canDecide && <Button size="sm" disabled={busy}
            onClick={() => void run(() => decideBill(organizationId, b, true, "", newIdempotencyKey()))}>{t("expense.approve")}</Button>}
          {b.canDecide && <Button size="sm" variant="danger" onClick={() => setMode("reject")}>{t("expense.reject")}</Button>}
          {b.canPay && <Button size="sm" onClick={() => { setAmount(amountInput(b.dueMinor, b.currency)); setMode("pay"); }}>
            {t("expense.pay")}</Button>}
          {b.canCancel && <Button size="sm" variant="secondary" disabled={busy}
            onClick={() => void run(() => cancelBill(organizationId, b, newIdempotencyKey()))}>{t("expense.withdraw")}</Button>}
        </div>
      )}
      {mode === "reject" && (
        <form className="flex flex-col gap-3" aria-label={t("expense.reject")} onSubmit={(ev) => {
          ev.preventDefault();
          if (note.trim().length < 3) return setError("expense.rejectNoteRequired");
          void run(() => decideBill(organizationId, b, false, note, newIdempotencyKey()), "expense.rejectNoteRequired");
        }}>
          <TextAreaField label={t("expense.rejectNote")} value={note} maxLength={300} rows={2} onChange={(ev) => setNote(ev.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" variant="danger" type="submit" disabled={busy}>{t("expense.confirmReject")}</Button>
            <Button size="sm" variant="secondary" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
          </div>
        </form>
      )}
      {mode === "pay" && (
        <form className="flex flex-col gap-3" aria-label={t("expense.pay")} onSubmit={(ev) => {
          ev.preventDefault();
          const value = parseAmount(amount.trim(), b.currency);
          if (!value) return setError("expense.amountRequired");
          if (value > b.dueMinor) return setError("supplier.tooMuch");
          void run(() => payBill(organizationId, b, { amountMinor: value, method, provider, reference }, newIdempotencyKey()));
        }}>
          <div className="grid gap-3 sm:grid-cols-4">
            <TextField label={t("supplier.payAmount")} inputMode="numeric" value={amount} onChange={(ev) => setAmount(ev.target.value)} />
            <SelectField label={t("expense.method")} value={method} onChange={(ev) => setMethod(ev.target.value as Method)}>
              {METHOD_ACCOUNTS.map((m) => <option key={m} value={m}>{t(`paymentMethod.${m}`)}</option>)}
            </SelectField>
            {method === "mobile_money" && (
              <SelectField label={t("expense.provider")} value={provider} onChange={(ev) => setProvider(ev.target.value)}>
                {["mtn", "orange", "other"].map((p) => <option key={p} value={p}>{t(`provider.${p}` as TranslationKey)}</option>)}
              </SelectField>
            )}
            {method !== "cash" && (
              <TextField label={t("expense.reference")} value={reference} maxLength={60} onChange={(ev) => setReference(ev.target.value)} />
            )}
          </div>
          <p className="text-sm text-muted">{t("supplier.partHint", { amount: money(b.dueMinor, b.currency) })}
            {method === "cash" && ` ${t("expense.cashHint")}`}</p>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={busy}>{t("expense.confirmPay")}</Button>
            <Button size="sm" variant="secondary" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
          </div>
        </form>
      )}
      {error && <Alert>{t(error)}</Alert>}
    </Card>
  );
}
