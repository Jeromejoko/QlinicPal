import { useState } from "react";
import { SearchField, type SearchOption } from "@/components/ui/Search";
import { useI18n } from "@/lib/i18n/context";
import { format, money, type CurrencyCode } from "@/lib/money";
import type { LabTest } from "./api";
import { rankLabTests, useLabPrice } from "./lab-picker";

/**
 * UAT-51: pick tests by typing (the lab walk-in and the request form). One click adds a test to the Selected list,
 * updates the total and clears the field; ✕ removes it. A test with no price cannot be chosen unless the request is
 * urgent (UAT-50: the server refuses it otherwise).
 */
export function LabTestPicker({ tests, selected, onChange, currency, allowUnpriced, testIdPrefix = "picker" }: {
  tests: LabTest[]; selected: string[]; onChange: (ids: string[]) => void; currency: CurrencyCode; allowUnpriced: boolean;
  testIdPrefix?: string;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const price = useLabPrice(currency);
  const offered = rankLabTests(tests, query, selected);
  const chosen = selected.map((id) => tests.find((x) => x.id === id)).filter((x): x is LabTest => !!x);
  const totalMinor = chosen.reduce((sum, x) => sum + (x.amountMinor ?? 0), 0);
  const add = (id: string) => { onChange([...selected, id]); setQuery(""); };
  return (
    <div className="flex flex-col gap-3">
      {/* UAT-52: Enter never adds a test by itself: click it, or the arrows then Enter. */}
      <SearchField label={t("picker.search")} value={query} maxLength={80} onChange={(e) => setQuery(e.target.value)}
        listLabel={t(query.trim() ? "picker.matches" : "picker.popular")} listTestId={`${testIdPrefix}-options`}
        status={(
          <>
            <h3 className="text-sm font-semibold text-muted">{t(query.trim() ? "picker.matches" : "picker.popular")}</h3>
            {offered.length === 0 && <p className="text-sm text-muted" data-testid="no-match">{t("picker.none")}</p>}
          </>
        )}
        options={offered.map((x): SearchOption => {
          const blocked = !x.orderable && !allowUnpriced;
          return {
            key: x.id, label: `${x.name} ${price(x)}`, disabled: blocked, title: blocked ? t("picker.needsPrice") : undefined,
            onPick: () => add(x.id),
            content: (
              <span className="flex w-full flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-semibold">{x.name}</span>
                <span className="text-muted tabular-nums">{price(x)}</span>
              </span>
            ),
          };
        })} />
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">{t("picker.selected", { count: chosen.length })}</h3>
        {chosen.length === 0 ? <p className="text-sm text-muted">{t("picker.nothing")}</p> : (
          <ul className="flex flex-col rounded-lg border border-line" data-testid={`${testIdPrefix}-selected`}>
            {chosen.map((x) => (
              <li key={x.id} className="flex min-h-11 items-center justify-between gap-3 border-t border-line-soft px-3 first:border-t-0">
                <span>{x.name}</span>
                <span className="flex items-center gap-2">
                  <span className="text-sm text-muted tabular-nums">{price(x)}</span>
                  <button type="button" aria-label={t("picker.remove", { name: x.name })}
                    className="inline-flex size-11 items-center justify-center rounded-full text-lg text-muted hover:bg-canvas hover:text-danger"
                    onClick={() => onChange(selected.filter((id) => id !== x.id))}>✕</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-lg font-bold" data-testid={`${testIdPrefix}-total`} aria-live="polite">
        {t("picker.total", { amount: format(money(totalMinor, currency), locale === "fr" ? "fr-CM" : "en-CM") })}
      </p>
    </div>
  );
}
