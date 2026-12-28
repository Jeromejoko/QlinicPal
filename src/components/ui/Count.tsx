import { useI18n } from "@/lib/i18n/context";

/** The small number beside a menu item or a tab: how many wait for this person. Nothing when none does. */
export function Count({ n, className = "" }: { n: number; className?: string }) {
  const { t } = useI18n();
  if (n <= 0) return null;
  return (
    <span className={`relative font-semibold tabular-nums text-muted ${className}`} data-testid="count">
      {n}<span className="sr-only"> {t("menu.waiting")}</span>
    </span>
  );
}
