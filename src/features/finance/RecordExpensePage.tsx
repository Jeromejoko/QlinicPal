import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { siteToday } from "@/features/appointments/api";
import { parseAmount } from "@/features/billing/amount";
import { useMoney } from "@/features/billing/format";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { addExpenseReceipt, listCategories, PAID_FROM, RECEIPT_ACCEPT, recordExpense, type Category, type Expense, type PaidFrom } from "./expenses-api";

/** What one expense keeps from one try to the next, so that a retry never records it, or its photo, twice. */
const newAttempt = () => ({ expense: newIdempotencyKey(), receiptId: crypto.randomUUID(), receipt: newIdempotencyKey() });
type Photo = "none" | "sent" | "failed";

/**
 * Record expense, the short form (docs/feature-specs/09.15-home.md): how much, what for, paid from what, and a photo of the receipt.
 * Spent today; it waits for approval like any other. The long form is on Finance → Expenses.
 */
export function RecordExpensePage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("expense.create") ?? false;
  const currency = (clinic?.defaultCurrency ?? "XAF") as CurrencyCode;
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [amount, setAmount] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [details, setDetails] = useState("");
  const [paidFrom, setPaidFrom] = useState<PaidFrom>("cash");
  const [photo, setPhoto] = useState<File | null>(null);
  const [attempt, setAttempt] = useState(newAttempt);
  const [saved, setSaved] = useState<{ expense: Expense; photo: Photo } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    Promise.all([loadSites(organizationId), listCategories(organizationId)]).then(([list, all]) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
      setCategories(all.filter((c) => !c.archived));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;

  function choosePhoto(file: File | undefined) {
    if (!file) return;
    const right = RECEIPT_ACCEPT.split(",").includes(file.type);
    setPhoto(right ? file : null);
    setError(right ? null : "record.photoWrong");
  }

  /** The expense stands whatever happens to its photo. */
  async function sendPhoto(expense: Expense) {
    if (!photo || expense.paidFrom === undefined) return setSaved({ expense, photo: "none" });
    try {
      setSaved({ expense: await addExpenseReceipt(organizationId!, expense.id, photo, { receiptId: attempt.receiptId, idempotencyKey: attempt.receipt }), photo: "sent" });
    } catch {
      setSaved({ expense, photo: "failed" });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const site = sites.find((s) => s.id === siteId);
    const category = categories?.find((c) => c.id === categoryId);
    const value = parseAmount(amount.trim(), currency);
    if (!amount.trim() || !value) return setError("expense.amountRequired");
    if (!category) return setError("expense.categoryRequired");
    // Without details, the category says what it is for.
    const description = details.trim() || category.name;
    if (description.length < 3) return setError("expense.descriptionRequired");
    if (!organizationId || !site) return;
    setBusy(true);
    setError(null);
    try {
      await sendPhoto(await recordExpense(organizationId, { facilityId: site.id, categoryId, description, amountMinor: value, paidFrom,
        today: siteToday(site.timezone) }, attempt.expense));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  async function again(expense: Expense) {
    setBusy(true);
    await sendPhoto(expense);
    setBusy(false);
  }

  function another() {
    setAmount("");
    setCategoryId("");
    setDetails("");
    setPhoto(null);
    setSaved(null);
    setAttempt(newAttempt());
  }

  return (
    <div className="flex max-w-xl flex-col gap-5">
      <PageHeader title={t("record.title")}
        back={<Link to="/home" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("nav.home")}</Link>}>
        <p className="text-[15px] text-muted">{t("record.intro")}</p>
      </PageHeader>
      {saved ? <Saved saved={saved} busy={busy} onPhoto={() => void again(saved.expense)} onAnother={another} /> : (
        <Card className="p-5">
          <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" aria-label={t("record.title")} noValidate>
            {sites.length > 1 && (
              <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </SelectField>
            )}
            <TextField label={t("expense.amount")} inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <SelectField label={t("record.what")} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">{t("expense.choose")}</option>
              {categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
            {categories?.length === 0 && <Alert tone="info">{t("record.noCategory")}</Alert>}
            <TextField label={t("record.details")} value={details} maxLength={300} onChange={(e) => setDetails(e.target.value)} />
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-semibold">{t("record.paidFrom")}</legend>
              <div className="grid grid-cols-3 gap-2">
                {PAID_FROM.map((m) => (
                  <label key={m} className={`flex min-h-11 cursor-pointer items-center justify-center rounded-[10px] border px-2 py-1 text-center text-[15px] font-semibold focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-brand ${
                    paidFrom === m ? "border-brand bg-brand-soft text-brand" : "border-line-strong bg-surface text-ink"}`}>
                    <input type="radio" name="paid-from" className="sr-only" value={m} checked={paidFrom === m} onChange={() => setPaidFrom(m)} />
                    {t(`record.from.${m}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold">{t("record.photo")}</span>
              <div className="flex flex-wrap items-center gap-x-4">
                <label className="inline-flex min-h-11 max-w-full cursor-pointer items-center rounded-[10px] border border-line-strong bg-surface px-4 text-[15px] font-semibold focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-brand hover:bg-canvas">
                  <span className="truncate">{photo ? photo.name : t("record.addPhoto")}</span>
                  <input type="file" accept={RECEIPT_ACCEPT} className="sr-only" data-testid="receipt-photo"
                    onChange={(e) => { choosePhoto(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
                {photo && <button type="button" onClick={() => setPhoto(null)}
                  className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t("record.removePhoto")}</button>}
              </div>
            </div>
            {error && <Alert>{t(error)}</Alert>}
            <Button type="submit" disabled={busy || !categories} className="max-sm:w-full sm:self-start">{t("record.save")}</Button>
          </form>
        </Card>
      )}
    </div>
  );
}

function Saved({ saved: { expense, photo }, busy, onPhoto, onAnother }: {
  saved: { expense: Expense; photo: Photo }; busy: boolean; onPhoto: () => void; onAnother: () => void;
}) {
  const { t } = useI18n();
  const money = useMoney();
  return (
    <Card className="flex flex-col gap-4 p-5" role="status" data-testid="expense-sent">
      <p className="text-[15px] font-semibold">{t("record.sent", { number: expense.expenseNumber, amount: money(expense.amountMinor, expense.currency) })}</p>
      {expense.paidFrom === undefined && <Alert tone="info">{t("record.notKept")}</Alert>}
      {photo === "failed" && <Alert>{t("record.photoFailed")}</Alert>}
      <div className="flex flex-wrap gap-3">
        {photo === "failed" && <Button disabled={busy} onClick={onPhoto}>{t("record.retryPhoto")}</Button>}
        <Button variant="secondary" disabled={busy} onClick={onAnother}>{t("record.another")}</Button>
      </div>
    </Card>
  );
}
