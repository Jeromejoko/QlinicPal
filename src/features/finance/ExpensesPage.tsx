import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { FilterLine } from "@/components/FilterLine";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { parseAmount } from "@/features/billing/amount";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  cancelExpense, canUseExpenses, createExpense, decideExpense, isMyExpenseOf, listCategories, listExpenses, METHOD_ACCOUNTS, openExpenseReceipt, payExpense,
  type Category, type Expense, type ExpenseStatus, type Method,
} from "./expenses-api";
import { FinanceTabs } from "./FinanceTabs";
import { isoDay, usePeriod, useWhen } from "./helpers";
import { PeriodForm } from "./Period";

const STATUS_TONE: Record<ExpenseStatus, "brand" | "danger" | "success" | "neutral"> = {
  pending: "danger", approved: "brand", paid: "success", rejected: "neutral", cancelled: "neutral",
};

/** 07.03 / 07.04: record an expense, approve or reject it (someone else), then pay it. `?mine=1&from=<day>`: what I recorded that day. */
export function ExpensesPage() {
  // "Show all" starts the page again, with its own period.
  return <Expenses key={useLocation().search} />;
}

function Expenses() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canUseExpenses(clinic?.permissions);
  const canCreate = clinic?.permissions.has("expense.create") ?? false;
  const period = usePeriod(allowed ? organizationId : undefined);
  const [categories, setCategories] = useState<Category[]>([]);
  const mine = useSearchParams()[0].get("mine") === "1";
  const [read, setExpenses] = useState<Expense[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const { from, to, siteId } = period;
  const expenses = mine ? read?.filter((e) => isMyExpenseOf(e, from)) ?? null : read;

  const load = useCallback(async (event?: FormEvent) => {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setExpenses(await listExpenses(organizationId, siteId || null, from, to));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }, [organizationId, siteId, from, to]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listCategories(organizationId).then(setCategories, () => setCategories([]));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first list loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later lists load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;
  const replace = (e: Expense) => setExpenses((list) => list?.map((x) => (x.id === e.id ? e : x)) ?? null);
  const groups: [TranslationKey, Expense[]][] = [
    ["expense.toApprove", (expenses ?? []).filter((e) => e.status === "pending")],
    ["expense.toPay", (expenses ?? []).filter((e) => e.status === "approved")],
    ["expense.history", (expenses ?? []).filter((e) => !["pending", "approved"].includes(e.status))],
  ];

  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-muted">{t("expense.intro")}</p>
        {clinic?.permissions.has("clinic.settings.manage") && (
          <Link to="/finance/expenses/categories" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("expense.manageCategories")}</Link>
        )}
      </div>
      {canCreate && organizationId && (
        <NewExpense organizationId={organizationId} sites={period.sites} categories={categories.filter((c) => !c.archived)}
          currency={(clinic?.defaultCurrency ?? "XAF") as CurrencyCode}
          onCreated={(e) => setExpenses((list) => [e, ...(list ?? [])])} />
      )}
      {mine ? <FilterLine text="home.only.expenses" all="/finance/expenses" />
        : <PeriodForm period={period} busy={busy} onSubmit={(e) => void load(e)} />}
      {error && <Alert>{t(error)}</Alert>}
      {expenses && groups.map(([title, list]) => (
        <section key={title} className="flex flex-col gap-2" aria-label={t(title)}>
          <h2 className="font-bold">{t(title)} <span className="font-normal text-muted">({list.length})</span></h2>
          {list.length === 0 ? <p className="text-muted">{t("expense.none")}</p>
            : list.map((e) => <ExpenseCard key={e.id} organizationId={organizationId!} expense={e} onChange={replace} />)}
        </section>
      ))}
    </div>
  );
}

function NewExpense({ organizationId, sites, categories, currency, onCreated }: {
  organizationId: string; sites: { id: string; name: string }[]; categories: Category[]; currency: CurrencyCode;
  onCreated: (e: Expense) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [siteId, setSiteId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [spentOn, setSpentOn] = useState(isoDay(new Date()));
  const [payee, setPayee] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdempotencyKey);
  const site = siteId || sites[0]?.id || "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = parseAmount(amount.trim(), currency);
    if (!categoryId) return setError("expense.categoryRequired");
    if (description.trim().length < 3) return setError("expense.descriptionRequired");
    if (!amount.trim() || !value) return setError("expense.amountRequired");
    setBusy(true);
    setError(null);
    try {
      onCreated(await createExpense(organizationId, { facilityId: site, categoryId, description, amountMinor: value, spentOn, payee }, idem));
      setDescription("");
      setAmount("");
      setPayee("");
      setIdem(newIdempotencyKey());
      setOpen(false);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <div><Button onClick={() => setOpen(true)}>{t("expense.new")}</Button></div>;
  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("expense.new")}>
        <h2 className="text-lg font-bold">{t("expense.new")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {sites.length > 1 && (
            <SelectField label={t("checkin.site")} value={site} onChange={(e) => setSiteId(e.target.value)}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          )}
          <SelectField label={t("expense.category")} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">{t("expense.choose")}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
          <TextField label={t("expense.amount")} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <TextField type="date" label={t("expense.spentOn")} value={spentOn} max={isoDay(new Date())}
            onChange={(e) => setSpentOn(e.target.value)} />
          <TextField label={t("expense.payee")} value={payee} maxLength={120} onChange={(e) => setPayee(e.target.value)} />
        </div>
        <TextAreaField label={t("expense.description")} value={description} maxLength={300} rows={2}
          onChange={(e) => setDescription(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div className="flex gap-3">
          <Button type="submit" disabled={busy}>{t("expense.save")}</Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
        </div>
      </form>
    </Card>
  );
}

function ExpenseCard({ organizationId, expense: e, onChange }: {
  organizationId: string; expense: Expense; onChange: (e: Expense) => void;
}) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const when = useWhen();
  const [mode, setMode] = useState<"reject" | "pay" | null>(null);
  const [note, setNote] = useState("");
  const [method, setMethod] = useState<Method>(e.paidFrom ?? "cash");
  const [provider, setProvider] = useState("mtn");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const day = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" })
    .format(new Date(`${e.spentOn}T00:00:00Z`));

  async function run(action: () => Promise<Expense>, mapReason?: TranslationKey) {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      setMode(null);
    } catch (caught) {
      const code = errorMessageKey(caught);
      setError(code === "error.REASON_REQUIRED" && mapReason ? mapReason
        : code === "error.INVALID_TRANSITION" ? "expense.alreadyDone" : code);
    } finally {
      setBusy(false);
    }
  }

  async function openReceipt() {
    // Open the tab now, while the click still counts, then send it to the photo.
    const tab = window.open("", "_blank");
    try {
      const url = await openExpenseReceipt(organizationId, e.id);
      if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
    } catch (caught) {
      tab?.close();
      setError(errorMessageKey(caught));
    }
  }

  return (
    <Card className="flex flex-col gap-2 p-4" role="article" aria-label={e.expenseNumber}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p>
          <span className="font-mono text-sm">{e.expenseNumber}</span> · <span className="font-semibold">{e.categoryName}</span>
          {" "}<Badge tone={STATUS_TONE[e.status]}>{t(`expense.status.${e.status}`)}</Badge>
        </p>
        <p className="text-lg font-bold tabular-nums">{money(e.amountMinor, e.currency)}</p>
      </div>
      <p>{e.description}</p>
      <p className="text-sm text-muted">
        {t("expense.spentOnShort", { date: day })}
        {e.payee && ` · ${t("expense.paidTo", { name: e.payee })}`}
        {" · "}{t("expense.askedBy", { name: e.requestedByName, date: when(e.requestedAt, e.timezone) })}
      </p>
      {(e.paidFrom || e.hasReceipt) && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
          {e.paidFrom && e.status !== "paid" && <span data-testid="expense-paid-from">{t("record.from", { method: t(`paymentMethod.${e.paidFrom}`) })}</span>}
          {e.hasReceipt && (
            <button type="button" onClick={() => void openReceipt()} data-testid="expense-receipt"
              className="inline-flex min-h-11 items-center font-semibold text-brand hover:underline">{t("record.openReceipt")}</button>
          )}
        </p>
      )}
      {e.decidedAt && e.status !== "cancelled" && (
        <p className="text-sm">
          {t(e.status === "rejected" ? "expense.rejectedBy" : "expense.approvedBy", { name: e.decidedByName ?? "—" })}
          {e.decisionNote && ` · ${e.decisionNote}`}
        </p>
      )}
      {e.paidAt && (
        <p className="text-sm">
          {t("expense.paidBy", { name: e.paidByName ?? "—", date: when(e.paidAt, e.timezone),
            method: t(`paymentMethod.${e.method ?? "cash"}`) })}
          {e.reference && ` · ${e.reference}`}
          {e.method === "cash" && ` · ${t(e.inRegister ? "expense.fromRegister" : "expense.outsideRegister")}`}
        </p>
      )}
      {e.status === "pending" && e.mine && !e.canDecide && <p className="text-sm text-muted">{t("expense.waitingOther")}</p>}
      {mode === null && (e.canDecide || e.canPay || e.canCancel) && (
        <div className="flex flex-wrap gap-2">
          {e.canDecide && <Button size="sm" disabled={busy}
            onClick={() => void run(() => decideExpense(organizationId, e, true, "", newIdempotencyKey()))}>{t("expense.approve")}</Button>}
          {e.canDecide && <Button size="sm" variant="danger" onClick={() => setMode("reject")}>{t("expense.reject")}</Button>}
          {e.canPay && <Button size="sm" onClick={() => setMode("pay")}>{t("expense.pay")}</Button>}
          {e.canCancel && <Button size="sm" variant="secondary" disabled={busy}
            onClick={() => void run(() => cancelExpense(organizationId, e, newIdempotencyKey()))}>{t("expense.withdraw")}</Button>}
        </div>
      )}
      {mode === "reject" && (
        <form className="flex flex-col gap-3" aria-label={t("expense.reject")} onSubmit={(ev) => {
          ev.preventDefault();
          if (note.trim().length < 3) return setError("expense.rejectNoteRequired");
          void run(() => decideExpense(organizationId, e, false, note, newIdempotencyKey()), "expense.rejectNoteRequired");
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
          void run(() => payExpense(organizationId, e, { method, provider, reference }, newIdempotencyKey()));
        }}>
          <div className="grid gap-3 sm:grid-cols-3">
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
          {method === "cash" && <p className="text-sm text-muted">{t("expense.cashHint")}</p>}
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
