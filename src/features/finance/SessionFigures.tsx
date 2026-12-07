import { Badge } from "@/components/ui/Badge";
import { useMoney } from "@/features/billing/format";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CashSession } from "./cash-api";


/** Short, over or balanced, as a badge. */
export function DifferenceBadge({ session }: { session: CashSession }) {
  const { t } = useI18n();
  const money = useMoney();
  const d = session.differenceMinor;
  if (d === null) return <span className="text-muted">—</span>;
  if (d === 0) return <Badge tone="success">{t("cash.balanced")}</Badge>;
  return <Badge tone="danger">{t(d < 0 ? "cash.short" : "cash.over", { amount: money(Math.abs(d), session.currency) })}</Badge>;
}


/** Starting cash, cash in and out, expected, counted, difference; other methods for information. */
export function SessionFigures({ session }: { session: CashSession }) {
  const { t } = useI18n();
  const money = useMoney();
  const m = (v: number | null) => (v === null ? "—" : money(v, session.currency));
  const rows: [TranslationKey, string][] = [
    ["cash.float", m(session.openingFloatMinor)],
    ["cash.cashIn", m(session.cashInMinor)],
    ["cash.cashOut", session.cashOutMinor ? `− ${m(session.cashOutMinor)}` : m(session.cashOutMinor)],
    ["cash.expected", m(session.expectedMinor)],
    ["cash.counted", m(session.countedMinor)],
  ];
  const others = Object.entries(session.otherMethods ?? {});
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 text-[15px]" data-testid="cash-figures">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className={label === "cash.expected" ? "font-semibold" : "text-muted"}>{t(label)}</dt>
            <dd className={`text-right tabular-nums ${label === "cash.expected" ? "font-semibold" : ""}`}>{value}</dd>
          </div>
        ))}
        <dt className="font-semibold">{t("cash.difference")}</dt>
        <dd className="text-right"><DifferenceBadge session={session} /></dd>
      </dl>
      {others.length > 0 && (
        <p className="text-sm text-muted">
          {t("cash.otherMethods")} {others.map(([method, amount]) =>
            `${t(`paymentMethod.${method}` as TranslationKey)} ${money(amount, session.currency)}`).join(" · ")}
        </p>
      )}
    </div>
  );
}
