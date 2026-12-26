import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { NoMatch, SearchField } from "@/components/ui/Search";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money, type CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { parseAmount } from "./amount";
import { CheckInBilling } from "./CheckInBilling";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import {
  SERVICE_CATEGORIES, canSeePrices, createService, listServicePrices, listServices, setServicePrice, updateService,
  type PriceChange, type Service, type ServiceCategory,
} from "./services-api";

const numberLocale = (locale: string) => (locale === "fr" ? "fr-CM" : "en-CM");

/** 04.01 / 04.02: the clinic's services and prices. Everyone in billing reads; owners and admins change. */
export function ServicesPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const currency = clinic?.defaultCurrency ?? "XAF";
  const canManage = clinic?.permissions.has("service.catalog.manage") ?? false;
  const canPrice = clinic?.permissions.has("price.manage") ?? false;
  const canSee = canSeePrices(clinic?.permissions);
  const [services, setServices] = useState<Service[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [filter, setFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setServices(await listServices(organizationId, true));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !canSee) return <Navigate to="/today" replace />;
  const price = (s: { amountMinor: number | null; currency: CurrencyCode | null }) =>
    s.amountMinor === null ? "—" : format(money(s.amountMinor, s.currency ?? currency), numberLocale(locale));
  const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const query = fold(filter.trim());
  const active = (services ?? []).filter((s) => !s.archived && (!query || fold(`${s.name} ${s.code ?? ""}`).includes(query)));
  const archived = (services ?? []).filter((s) => s.archived);

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold">{t("services.title")}</h2>
        <p className="text-muted">{t(canManage ? "services.intro" : "services.introReadOnly")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {canManage && canPrice && organizationId && (
        <AddService organizationId={organizationId} currency={currency} onAdded={refresh} />
      )}
      {!services && !error && <p className="text-muted">{t("common.loading")}</p>}
      {services && (
        <Card className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-lg font-bold">{t("services.listTitle", { count: services.filter((s) => !s.archived).length })}</h2>
            {services.some((s) => !s.archived) && (
              <div className="w-full sm:w-72">
                <SearchField label={t("services.filter")} value={filter} maxLength={80} onChange={(e) => setFilter(e.target.value)} />
              </div>
            )}
          </div>
          {active.length === 0 ? (
            services.some((s) => !s.archived) ? <NoMatch>{t("services.noMatch")}</NoMatch>
              : <p className="text-muted">{t("services.empty")}</p>
          ) : (
            SERVICE_CATEGORIES.filter((c) => active.some((s) => s.category === c)).map((category) => (
              <section key={category} className="flex flex-col">
                <h3 className="border-b border-line pb-1 text-[13px] font-semibold uppercase tracking-wide text-muted">
                  {t(`services.category.${category}`)}
                </h3>
                <ul className="divide-y divide-line-soft">
                  {active.filter((s) => s.category === category).map((s) => (
                    <ServiceRow key={s.id} service={s} organizationId={organizationId ?? ""} currency={currency}
                      canManage={canManage} canPrice={canPrice} price={price} onChanged={refresh} />
                  ))}
                </ul>
              </section>
            ))
          )}
          {canManage && archived.length > 0 && (
            <div>
              <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:text-brand-hover"
                aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
                {t("services.archivedToggle", { count: archived.length })}
              </button>
              {showArchived && (
                <ul className="mt-2 divide-y divide-line-soft">
                  {archived.map((s) => (
                    <ArchivedRow key={s.id} service={s} organizationId={organizationId ?? ""} onChanged={refresh} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>
      )}
      {services && organizationId && (
        <CheckInBilling organizationId={organizationId} services={services} canManage={canManage} price={price} />
      )}
    </div>
  );
}

function useAction(onChanged: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  async function run(action: (key: string) => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action(requestKey);
      setRequestKey(newIdempotencyKey());
      await onChanged();
      return true;
    } catch (caught) {
      const code = errorMessageKey(caught);
      setError(code === "error.CONFLICT" ? "services.conflict" : code);
      if (code === "error.CONFLICT") {
        setRequestKey(newIdempotencyKey());
        await onChanged();
      }
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

function AddService({ organizationId, currency, onAdded }: { organizationId: string; currency: CurrencyCode; onAdded: () => Promise<void> }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [category, setCategory] = useState<ServiceCategory | "">("");
  const [amount, setAmount] = useState("");
  const { busy, error, setError, run } = useAction(onAdded);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return setError("error.INVALID_NAME");
    if (!category) return setError("error.INVALID_SERVICE_CATEGORY");
    const amountMinor = parseAmount(amount, currency);
    if (amountMinor === null) return setError("error.INVALID_AMOUNT");
    if (await run((key) => createService(organizationId, { name, code, category, amountMinor }, key))) {
      setName("");
      setCode("");
      setAmount("");
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-lg font-bold">{t("services.add")}</h2>
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
          <TextField label={t("services.name")} hint={t("services.nameHint")} value={name} maxLength={120}
            onChange={(e) => setName(e.target.value)} />
          <TextField label={t("services.code")} hint={t("services.codeHint")} value={code} maxLength={20}
            autoCapitalize="characters" onChange={(e) => setCode(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t("services.categoryLabel")} value={category} onChange={(e) => setCategory(e.target.value as ServiceCategory | "")}>
            <option value="">—</option>
            {SERVICE_CATEGORIES.map((c) => <option key={c} value={c}>{t(`services.category.${c}`)}</option>)}
          </SelectField>
          <TextField label={t("services.price", { currency })} hint={t("services.priceHint")} value={amount} inputMode="decimal"
            onChange={(e) => setAmount(e.target.value)} />
        </div>
        {error && <Alert>{t(error)}</Alert>}
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("services.addButton")}</Button>
        </div>
      </form>
    </Card>
  );
}

type RowMode = null | "price" | "edit" | "history";

function ServiceRow({ service: s, organizationId, currency, canManage, canPrice, price, onChanged }: {
  service: Service; organizationId: string; currency: CurrencyCode; canManage: boolean; canPrice: boolean;
  price: (p: { amountMinor: number | null; currency: CurrencyCode | null }) => string; onChanged: () => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const [mode, setMode] = useState<RowMode>(null);
  const [amount, setAmount] = useState("");
  const [name, setName] = useState(s.name);
  const [code, setCode] = useState(s.code ?? "");
  const [category, setCategory] = useState<ServiceCategory>(s.category);
  const [history, setHistory] = useState<PriceChange[] | null>(null);
  const { busy, error, setError, run } = useAction(onChanged);
  const date = new Intl.DateTimeFormat(numberLocale(locale), { dateStyle: "medium" });

  function open(next: RowMode) {
    setError(null);
    setMode(mode === next ? null : next);
    if (next === "price") setAmount("");
    if (next === "edit") { setName(s.name); setCode(s.code ?? ""); setCategory(s.category); }
    if (next === "history" && mode !== "history") {
      setHistory(null);
      listServicePrices(organizationId, s.id).then(setHistory, (caught: unknown) => setError(errorMessageKey(caught)));
    }
  }

  async function savePrice(event: FormEvent) {
    event.preventDefault();
    const amountMinor = parseAmount(amount, currency);
    if (amountMinor === null) return setError("error.INVALID_AMOUNT");
    if (await run((key) => setServicePrice(organizationId, s, amountMinor, key))) setMode(null);
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (await run((key) => updateService(organizationId, s, { name, code, category, archived: false }, key))) setMode(null);
  }

  return (
    <li className="flex flex-col gap-3 py-3" data-testid="service">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{s.name}</span>
            {s.code && <Badge tone="neutral"><span className="font-mono">{s.code}</span></Badge>}
          </span>
          {s.priceSince && (
            <span className="text-[13px] text-muted">
              {t("services.priceSince", { date: date.format(new Date(s.priceSince)) })}{s.priceSetBy ? ` · ${s.priceSetBy}` : ""}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-28 text-right text-[17px] font-semibold tabular-nums" data-testid="service-price">{price(s)}</span>
          <Button variant="secondary" size="sm" aria-expanded={mode === "history"} onClick={() => open("history")}
            aria-label={`${t("services.history")} ${s.name}`}>{t("services.history")}</Button>
          {canPrice && (
            <Button variant="secondary" size="sm" onClick={() => open("price")} aria-label={`${t("services.changePrice")} ${s.name}`}>
              {t("services.changePrice")}
            </Button>
          )}
          {canManage && (
            <Button variant="secondary" size="sm" onClick={() => open("edit")} aria-label={`${t("services.edit")} ${s.name}`}>
              {t("services.edit")}
            </Button>
          )}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {mode === "price" && (
        <form onSubmit={(e) => void savePrice(e)} noValidate className="rounded-lg bg-canvas p-4">
          <TextField label={t("services.newPrice", { currency })} hint={t("services.newPriceHint", { price: price(s) })}
            value={amount} inputMode="decimal" autoFocus onChange={(e) => setAmount(e.target.value)} action={<>
              <Button type="submit" size="sm" disabled={busy}>{t("common.save")}</Button>
              <Button variant="secondary" size="sm" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
            </>} />
        </form>
      )}
      {mode === "edit" && (
        <form onSubmit={(e) => void saveEdit(e)} noValidate className="flex flex-col gap-3 rounded-lg bg-canvas p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField label={t("services.name")} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            <TextField label={t("services.code")} value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} />
            <SelectField label={t("services.categoryLabel")} value={category} onChange={(e) => setCategory(e.target.value as ServiceCategory)}>
              {SERVICE_CATEGORIES.map((c) => <option key={c} value={c}>{t(`services.category.${c}`)}</option>)}
            </SelectField>
          </div>
          <div className="flex flex-wrap justify-between gap-3">
            <Button variant="secondary" size="sm" disabled={busy}
              onClick={() => void run((key) => updateService(organizationId, s, { name: s.name, code: s.code, category: s.category, archived: true }, key))}>
              {t("services.archive")}
            </Button>
            <span className="flex gap-3">
              <Button variant="secondary" size="sm" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
              <Button type="submit" size="sm" disabled={busy}>{t("common.save")}</Button>
            </span>
          </div>
        </form>
      )}
      {mode === "history" && (
        <div className="rounded-lg bg-canvas p-4">
          {!history ? <p className="text-sm text-muted">{t("common.loading")}</p> : (
            <ol className="flex flex-col gap-1 text-sm" aria-label={t("services.history")}>
              {history.map((h, i) => (
                <li key={h.validFrom + i} className="flex flex-wrap justify-between gap-2">
                  <span className="font-semibold tabular-nums">{price(h)}</span>
                  <span className="text-muted">
                    {t(i === 0 ? "services.historyCurrent" : "services.historyFrom", { date: date.format(new Date(h.validFrom)) })}
                    {h.setBy ? ` · ${h.setBy}` : ""}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

function ArchivedRow({ service: s, organizationId, onChanged }: { service: Service; organizationId: string; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction(onChanged);
  return (
    <li className="flex flex-col gap-2 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[15px] text-muted">{s.name}</span>
        <Button variant="secondary" size="sm" disabled={busy} aria-label={`${t("common.restore")} ${s.name}`}
          onClick={() => void run((key) => updateService(organizationId, s, { name: s.name, code: s.code, category: s.category, archived: false }, key))}>
          {t("common.restore")}
        </Button>
      </div>
      {error && <Alert>{t(error)}</Alert>}
    </li>
  );
}
