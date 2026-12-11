import { useCallback, useEffect, useState } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { canSeeLab, createLabTest, listLabTests, SECTIONS, type LabTest } from "./api";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import { LAB_STARTER, starterDefinition, type StarterTest } from "./lab-starter";

const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** 06.01 / 06.02: the laboratory's tests by section, with price. The lab, owner and admin change them. */
export function LabTestsPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const canManage = clinic?.permissions.has("lab.catalog.manage") ?? false;
  const [tests, setTests] = useState<LabTest[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [filter, setFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [showStarter, setShowStarter] = useState(false);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setTests(await listLabTests(organizationId, true));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !canSeeLab(clinic.permissions)) return <Navigate to="/dashboard" replace />;
  const query = fold(filter.trim());
  const active = (tests ?? []).filter((x) => !x.archived && (!query || fold(`${x.name} ${x.code ?? ""}`).includes(query)));
  const archived = (tests ?? []).filter((x) => x.archived);
  const price = (x: LabTest) => x.amountMinor === null ? null
    : format(money(x.amountMinor, x.currency ?? clinic?.defaultCurrency ?? "XAF"), locale === "fr" ? "fr-CM" : "en-CM");

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <h1 className="text-[26px] font-bold">{t("settings.title")}</h1>
      <SettingsTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">{t("lab.tests.title")}</h2>
          <p className="text-muted">{t(canManage ? "lab.tests.intro" : "lab.tests.introReadOnly")}</p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setShowStarter(!showStarter)}>{t("lab.tests.fromStarter")}</Button>
            <Link to="/settings/lab-tests/new" className={buttonClass("primary", "md")}>
              {t("lab.tests.add")}
            </Link>
          </div>
        )}
      </div>
      {error && <Alert>{t(error)}</Alert>}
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
            <TextField label={t("lab.tests.search")} value={filter} onChange={(e) => setFilter(e.target.value)} />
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
                          <Link to={`/settings/lab-tests/${x.id}`} className="font-semibold text-brand-hover underline">{x.name}</Link>
                          {x.code && <span className="font-mono text-sm text-muted"> {x.code}</span>}
                          <div className="text-sm text-muted">
                            {t(`lab.sample.${x.sampleType}`)} · {t("lab.tests.results", { count: x.parameters.length })}
                            {x.turnaroundHours && <> · {t("lab.tests.hours", { hours: x.turnaroundHours })}</>}
                          </div>
                        </div>
                        {price(x) ? <span className="font-semibold tabular-nums">{price(x)}</span> : <Badge tone="neutral">{t("lab.tests.noPrice")}</Badge>}
                      </li>
                    ))}
                  </ul>
                </Card>
              </section>
            );
          })}
          {query && active.length === 0 && <p className="text-muted">{t("lab.tests.noMatch")}</p>}
          {archived.length > 0 && (
            showArchived ? (
              <section aria-labelledby="archived-tests" className="flex flex-col gap-2">
                <h2 id="archived-tests" className="text-lg font-bold">{t("lab.tests.archived")}</h2>
                <ul className="flex flex-col gap-1">
                  {archived.map((x) => (
                    <li key={x.id}><Link to={`/settings/lab-tests/${x.id}`} className="text-muted underline">{x.name}</Link></li>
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
    </div>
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
