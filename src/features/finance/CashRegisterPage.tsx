import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { amountInput, parseAmount } from "@/features/billing/amount";
import { useMoney } from "@/features/billing/format";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { closeCashSession, getMyCashSession, openCashSession, XAF_DENOMINATIONS, type CashSession } from "./cash-api";
import { FinanceTabs } from "./FinanceTabs";
import { paymentsToday } from "./trends";
import { useWhen } from "./helpers";
import { SessionFigures } from "./SessionFigures";

/** 07.05 / 07.06: the cashier opens their register with the starting cash and closes it by counting the drawer. */
export function CashRegisterPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("cash_session.open") ?? false;
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [state, setState] = useState<{ open: CashSession | null; last: CashSession | null } | null>(null);
  const [justClosed, setJustClosed] = useState<CashSession | null>(null);
  const [payments, setPayments] = useState<number | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId) return;
    // How many, the same number as on Home (09.15); never how much before the count.
    paymentsToday(organizationId, siteId).then(setPayments, () => setPayments(null));
    try {
      setState(await getMyCashSession(organizationId, siteId));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;
  const currency = (clinic?.defaultCurrency ?? "XAF") as CurrencyCode;

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      {sites && sites.length > 1 && (
        <div className="w-64">
          <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => {
            setSiteId(e.target.value);
            if (organizationId) rememberSite(organizationId, e.target.value);
            setState(null);
            setJustClosed(null);
          }}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {!state && !error && <p className="text-muted">{t("common.loading")}</p>}
      {justClosed && (
        <Card role="region" className="flex flex-col gap-3 p-5" aria-label={t("cash.closedTitle")}>
          <h2 className="text-lg font-bold">{t("cash.closedTitle")}</h2>
          <SessionFigures session={justClosed} />
          {justClosed.closeNote && <p className="text-sm">{t("cash.closeNote")} : {justClosed.closeNote}</p>}
          <p className="text-sm text-muted">{t("cash.closedHint")}</p>
        </Card>
      )}
      {payments !== null && <p className="text-[15px] text-muted" data-testid="cash-payments-today">{t("cash.paymentsToday", { n: payments })}</p>}
      {state && organizationId && (state.open
        ? <OpenRegister organizationId={organizationId} session={state.open} currency={currency}
            onClosed={(s) => { setJustClosed(s); void refresh(); }} />
        : <OpenForm organizationId={organizationId} siteId={siteId} currency={currency}
            onOpened={() => { setJustClosed(null); void refresh(); }} />)}
      {state?.last && !state.open && !justClosed && (
        <Card role="region" className="flex flex-col gap-3 p-5" aria-label={t("cash.lastTitle")}>
          <h2 className="font-bold">{t("cash.lastTitle")}</h2>
          <SessionFigures session={state.last} />
        </Card>
      )}
    </div>
  );
}

function OpenForm({ organizationId, siteId, currency, onOpened }: {
  organizationId: string; siteId: string; currency: CurrencyCode; onOpened: () => void;
}) {
  const { t } = useI18n();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = parseAmount(amount.trim() || "0", currency);
    if (value === null) return setError("cash.invalidAmount");
    setBusy(true);
    setError(null);
    try {
      await openCashSession(organizationId, siteId, value, note, idem);
      onOpened();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("cash.openTitle")}>
        <h2 className="text-lg font-bold">{t("cash.openTitle")}</h2>
        <p className="text-muted">{t("cash.openIntro")}</p>
        <div className="w-56">
          <TextField label={t("cash.float")} inputMode="numeric" value={amount} placeholder="0"
            onChange={(e) => setAmount(e.target.value)} />
        </div>
        <TextAreaField label={t("cash.openNote")} value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("cash.open")}</Button></div>
      </form>
    </Card>
  );
}

function OpenRegister({ organizationId, session, currency, onClosed }: {
  organizationId: string; session: CashSession; currency: CurrencyCode; onClosed: (s: CashSession) => void;
}) {
  const { t } = useI18n();
  const money = useMoney();
  const when = useWhen();
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [helper, setHelper] = useState(false);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem] = useState(newIdempotencyKey);

  function setCount(denomination: number, value: string) {
    const next = { ...counts, [denomination]: value };
    setCounts(next);
    const total = XAF_DENOMINATIONS.reduce((sum, d) => sum + d * (Number.parseInt(next[d] ?? "", 10) || 0), 0);
    setCounted(amountInput(total, currency));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = parseAmount(counted.trim(), currency);
    if (!counted.trim() || value === null) return setError("cash.invalidAmount");
    setBusy(true);
    setError(null);
    try {
      onClosed(await closeCashSession(organizationId, session, value, note, idem));
    } catch (caught) {
      const code = errorMessageKey(caught);
      setError(code === "error.REASON_REQUIRED" ? "cash.noteRequired" : code === "error.INVALID_TRANSITION" ? "cash.alreadyDone" : code);
      setBusy(false);
    }
  }

  return (
    <Card role="region" className="flex flex-col gap-4 p-5" aria-label={t("cash.openRegister")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold">{t("cash.openRegister")}</h2>
        <p className="text-sm text-muted">{t("cash.openedAt", { date: when(session.openedAt, session.timezone) })}</p>
      </div>
      <p>
        {t("cash.float")} : <span className="font-semibold">{money(session.openingFloatMinor, session.currency)}</span>
        {" · "}{t("cash.receiptsCount", { n: session.receipts })}
      </p>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4 border-t border-line pt-4" aria-label={t("cash.closeTitle")}>
        <h3 className="font-bold">{t("cash.closeTitle")}</h3>
        <p className="text-muted">{t("cash.closeIntro")}</p>
        {currency === "XAF" && (
          <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline"
            onClick={() => setHelper(!helper)} aria-expanded={helper}>
            {t(helper ? "cash.helperHide" : "cash.helperShow")}
          </button>
        )}
        {helper && (
          <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="cash-helper">
            <legend className="sr-only">{t("cash.helperShow")}</legend>
            {XAF_DENOMINATIONS.map((d) => (
              <TextField key={d} label={t("cash.denomination", { amount: money(d, "XAF") })} inputMode="numeric"
                value={counts[d] ?? ""} onChange={(e) => setCount(d, e.target.value.replace(/\D/g, ""))} />
            ))}
          </fieldset>
        )}
        <div className="w-56">
          <TextField label={t("cash.counted")} inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value)} />
        </div>
        <TextAreaField label={t("cash.closeNote")} hint={t("cash.closeNoteHint")} value={note} maxLength={300} rows={2}
          onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("cash.close")}</Button></div>
      </form>
    </Card>
  );
}
