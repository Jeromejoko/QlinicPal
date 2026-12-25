import { useState } from "react";
import { TextField } from "@/components/ui/Field";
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
      <TextField label={t("picker.search")} value={query} maxLength={80} autoComplete="off" onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          const first = offered.find((x) => x.orderable || allowUnpriced);
          if (query.trim() && first) add(first.id);
        }} />
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold text-muted">{t(query.trim() ? "picker.matches" : "picker.popular")}</h3>
        {offered.length === 0 && <p className="text-sm text-muted">{t("picker.none")}</p>}
        <ul className="flex flex-wrap gap-2" data-testid={`${testIdPrefix}-options`}>
          {offered.map((x) => {
            const blocked = !x.orderable && !allowUnpriced;
            return (
              <li key={x.id}>
                <button type="button" disabled={blocked} onClick={() => add(x.id)} title={blocked ? t("picker.needsPrice") : undefined}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border-2 border-line-strong bg-surface px-3 text-left text-sm hover:border-brand disabled:cursor-not-allowed disabled:opacity-60">
                  <span className="font-semibold">{x.name}</span>
                  <span className="text-muted tabular-nums">{price(x)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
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
