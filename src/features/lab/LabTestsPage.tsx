import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { NoMatch, SearchField } from "@/components/ui/Search";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  canSeeLab, canSetLabPrices, createLabTest, listLabServicesWithoutTest, listLabTests, SECTIONS, setLabTestPrice, type LabTest,
  type UnlinkedLabService,
} from "./api";
import { LabTabs } from "./LabTabs";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import { LAB_STARTER, starterDefinition, type StarterTest } from "./lab-starter";

const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** 06.01 / 06.02: the catalogue in Settings → Lab tests. */
export function LabTestsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  if (clinic && !canSeeLab(clinic.permissions) && !canSetLabPrices(clinic.permissions)) return <Navigate to="/today" replace />;
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      <LabCatalogue base="/settings/lab-tests" />
    </div>
  );
}

/** Lab redesign: the same catalogue as a tab of the Laboratory, so the lab works without Settings. */
export function LabCatalogPage() {
  const { clinic } = useClinic();
  const ready = useI18nArea("ops");
  if (clinic && !canSeeLab(clinic.permissions) && !canSetLabPrices(clinic.permissions)) return <Navigate to="/today" replace />;
  if (!ready) return null;
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <LabTabs />
      <LabCatalogue base="/lab/catalog" />
    </div>
  );
}

/** The laboratory's tests by section, with price. The lab, owner and admin change them; Lab prices sets prices. */
function LabCatalogue({ base }: { base: string }) {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const canManage = clinic?.permissions.has("lab.catalog.manage") ?? false;
  const canPrice = canSetLabPrices(clinic?.permissions);
  const ops = useI18nArea("ops");
  const [pricing, setPricing] = useState<string | null>(null);
  const [tests, setTests] = useState<LabTest[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [filter, setFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [showStarter, setShowStarter] = useState(false);
  const [unlinked, setUnlinked] = useState<UnlinkedLabService[]>([]);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      const [list, services] = await Promise.all([listLabTests(organizationId, true), listLabServicesWithoutTest(organizationId)]);
      setTests(list);
      setUnlinked(services);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  const query = fold(filter.trim());
  const active = (tests ?? []).filter((x) => !x.archived && (!query || fold(`${x.name} ${x.code ?? ""}`).includes(query)));
  const archived = (tests ?? []).filter((x) => x.archived);
  const fmt = locale === "fr" ? "fr-CM" : "en-CM";
  const price = (x: { amountMinor: number | null; currency: string | null }) => x.amountMinor === null ? null
    : x.amountMinor === 0 ? t("lab.tests.free")
    : format(money(x.amountMinor, (x.currency ?? clinic?.defaultCurrency ?? "XAF") as "XAF"), fmt);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">{t("lab.tests.title")}</h2>
          <p className="text-muted">{t(canManage ? "lab.tests.intro" : "lab.tests.introReadOnly")}</p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setShowStarter(!showStarter)}>{t("lab.tests.fromStarter")}</Button>
            <Link to={`${base}/new`} className={buttonClass(base === "/lab/catalog" ? "secondary" : "primary", "md")}>
              {t("lab.tests.add")}
            </Link>
          </div>
        )}
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {ops && unlinked.length > 0 && organizationId && (
        <UnlinkedServices organizationId={organizationId} base={base} services={unlinked} canManage={canManage} price={price}
          onAdded={() => void refresh()} />
      )}
      {showStarter && organizationId && tests && (
        <StarterList organizationId={organizationId} tests={tests} onAdded={(x) => setTests([...(tests ?? []), x])} />
      )}
      {!tests && !error && <p className="text-muted">{t("common.loading")}</p>}
      {tests && tests.length === 0 && (
        <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t(canManage ? "lab.tests.emptyManage" : "lab.tests.empty")}</p>
      )}
      {tests && tests.length > 0 && (
        <>
          <div className="max-w-sm">
            <SearchField label={t("lab.tests.search")} value={filter} maxLength={80} onChange={(e) => setFilter(e.target.value)} />
          </div>
          {SECTIONS.map((section) => {
            const rows = active.filter((x) => x.section === section);
            if (rows.length === 0) return null;
            return (
              <section key={section} aria-labelledby={`section-${section}`} className="flex flex-col gap-2">
                <h2 id={`section-${section}`} className="text-lg font-bold">{t(`lab.section.${section}`)}</h2>
                <Card className="p-0">
                  <ul>
                    {rows.map((x) => (
                      <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft px-4 py-3 first:border-t-0"
                        data-testid="lab-test">
                        <div>
                          <Link to={`${base}/${x.id}`} className="font-semibold text-brand-hover underline">{x.name}</Link>
                          {x.code && <span className="font-mono text-sm text-muted"> {x.code}</span>}
                          <div className="text-sm text-muted">
                            {t(`lab.sample.${x.sampleType}`)} · {t("lab.tests.results", { count: x.parameters.length })}
                            {x.turnaroundHours && <> · {t("lab.tests.hours", { hours: x.turnaroundHours })}</>}
                          </div>
                          {ops && !x.orderable && <div className="text-sm text-danger" data-testid="lab-test-not-orderable">{t("lab.tests.notOrderable")}</div>}
                        </div>
                        <span className="flex flex-wrap items-center gap-2">
                          {price(x) ? <span className="font-semibold tabular-nums">{price(x)}</span> : (
                            <Badge tone="warning">{t("lab.tests.noPrice")}</Badge>
                          )}
                          {canPrice && ops && organizationId && pricing !== x.id && (
                            <Button size="sm" variant="secondary" aria-label={t("labx.setPriceOf", { name: x.name })}
                              onClick={() => setPricing(x.id)}>{t("labx.setPrice")}</Button>
                          )}
                        </span>
                        {pricing === x.id && organizationId && (
                          <PriceForm organizationId={organizationId} test={x} onCancel={() => setPricing(null)}
                            onSaved={(saved) => { setPricing(null); setTests((tests ?? []).map((v) => (v.id === saved.id ? saved : v))); }} />
                        )}
                      </li>
                    ))}
                  </ul>
                </Card>
              </section>
            );
          })}
          {query && active.length === 0 && <NoMatch>{t("lab.tests.noMatch")}</NoMatch>}
          {archived.length > 0 && (
            showArchived ? (
              <section aria-labelledby="archived-tests" className="flex flex-col gap-2">
                <h2 id="archived-tests" className="text-lg font-bold">{t("lab.tests.archived")}</h2>
                <ul className="flex flex-col gap-1">
                  {archived.map((x) => (
                    <li key={x.id}><Link to={`${base}/${x.id}`} className="text-muted underline">{x.name}</Link></li>
                  ))}
                </ul>
              </section>
            ) : (
              <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline" onClick={() => setShowArchived(true)}>
                {t("lab.tests.showArchived", { count: archived.length })}
              </button>
            )
          )}
        </>
      )}
    </>
  );
}

/** Lab redesign: a test's price from now on, in whole francs (XAF has no decimals). */
function PriceForm({ organizationId, test, onSaved, onCancel }: {
  organizationId: string; test: LabTest; onSaved: (t: LabTest) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [amount, setAmount] = useState(test.amountMinor === null ? "" : String(test.amountMinor));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const n = Number(amount.replace(/\s/g, ""));
    if (!/^\d{1,12}$/.test(amount.replace(/\s/g, "")) || !Number.isSafeInteger(n)) { setError("error.INVALID_AMOUNT"); return; }
    setBusy(true);
    setError(null);
    try {
      onSaved(await setLabTestPrice(organizationId, test.id, n, requestKey));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("labx.setPriceOf", { name: test.name })}
      className="flex w-full flex-wrap items-end gap-2 rounded-lg bg-canvas p-3">
      {error && <p className="w-full text-[13px] text-danger" role="alert">{t(error)}</p>}
      <div className="w-48">
        <TextField label={t("labx.newPrice")} inputMode="numeric" value={amount} maxLength={14} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
      <Button type="submit" size="sm" disabled={busy}>{t("labx.savePrice")}</Button>
    </form>
  );
}

/** UAT-48: lab services on the price list that no test stands behind, so they cannot be ordered from the lab. */
function UnlinkedServices({ organizationId, base, services, canManage, price, onAdded }: {
  organizationId: string; base: string; services: UnlinkedLabService[]; canManage: boolean;
  price: (x: { amountMinor: number | null; currency: string | null }) => string | null; onAdded: () => void;
}) {
  const { t, locale } = useI18n();
  const lang = locale === "fr" ? "fr" : "en";
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  // A service named like a starter test (or with its code) can get that test, measures and normal values included.
  const starterFor = (s: UnlinkedLabService) => LAB_STARTER.find((x) => s.code === x.code
    || [x.name.fr, x.name.en].some((n) => { const short = fold(n.replace(/\s*\(.*\)\s*$/, "")); return fold(s.name).includes(short); }));

  async function addStarter(s: UnlinkedLabService, x: StarterTest) {
    setBusy(s.id);
    setError(null);
    try {
      await createLabTest(organizationId, { ...starterDefinition(x, lang), serviceId: s.id }, newIdempotencyKey());
      onAdded();
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(null);
  }

  return (
    <Card className="flex flex-col gap-3 border-warning p-4" data-testid="lab-unlinked">
      <div>
        <h2 className="font-bold">{t("lab.tests.unlinkedTitle")}</h2>
        <p className="text-sm text-muted">{t("lab.tests.unlinkedIntro")}</p>
      </div>
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <ul className="flex flex-col">
        {services.map((s) => {
          const x = starterFor(s);
          return (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0">
              <span><span className="font-semibold">{s.name}</span> <span className="text-sm text-muted tabular-nums">· {price(s)}</span></span>
              {canManage && (
                <span className="flex flex-wrap gap-2">
                  {x && (
                    <Button size="sm" disabled={busy !== null} onClick={() => void addStarter(s, x)}>
                      {t("lab.tests.unlinkedStarter", { name: x.name[lang] })}
                    </Button>
                  )}
                  <Link to={`${base}/new?service=${encodeURIComponent(s.id)}&name=${encodeURIComponent(s.name)}`}
                    className={buttonClass("secondary", "sm")}>{t("lab.tests.unlinkedCreate", { name: s.name })}</Link>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function StarterList({ organizationId, tests, onAdded }: { organizationId: string; tests: LabTest[]; onAdded: (t: LabTest) => void }) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const lang = locale === "fr" ? "fr" : "en";
  const present = (s: StarterTest) => tests.some((x) => !x.archived && (x.code === s.code || fold(x.name) === fold(s.name[lang])));

  async function add(s: StarterTest) {
    setBusy(s.code);
    setError(null);
    try {
      onAdded(await createLabTest(organizationId, starterDefinition(s, lang), newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(null);
  }

  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="lab-starter">
      <div>
        <h2 className="font-bold">{t("lab.starter.title")}</h2>
        <p className="text-sm text-muted">{t("lab.starter.intro")}</p>
      </div>
      {error && <p className="text-[13px] text-danger" role="alert">{t(error)}</p>}
      <ul className="grid gap-x-4 sm:grid-cols-2">
        {LAB_STARTER.map((s) => (
          <li key={s.code} className="flex items-center justify-between gap-2 border-t border-line-soft py-2">
            <span>{s.name[lang]}</span>
            {present(s) ? <Badge tone="success">{t("lab.starter.added")}</Badge> : (
              <Button size="sm" variant="secondary" disabled={busy !== null} aria-label={t("lab.starter.addOne", { name: s.name[lang] })}
                onClick={() => void add(s)}>{t("lab.starter.add")}</Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
