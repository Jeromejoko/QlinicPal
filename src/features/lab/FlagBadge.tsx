import { Badge } from "@/components/ui/Badge";
import { useI18n } from "@/lib/i18n/context";
import type { ResultFlag, ValueFlag } from "./orders-api";

/** 06.10: a test's overall flag. Normal results get no badge, so the abnormal ones stand out. */
export function FlagBadge({ flag }: { flag: ResultFlag | null }) {
  const { t } = useI18n();
  if (flag === "critical") return <Badge tone="danger">⚠ {t("labResult.flag.critical")}</Badge>;
  if (flag === "abnormal") return <Badge tone="danger">{t("labResult.flag.abnormal")}</Badge>;
  return null;
}

/** 06.10: one value's flag, in words (never colour alone). */
export function ValueFlagText({ flag }: { flag: ValueFlag | null }) {
  const { t } = useI18n();
  if (!flag || flag === "normal") return null;
  const critical = flag === "critical_low" || flag === "critical_high";
  return (
    <span className={`text-sm font-semibold text-danger ${critical ? "uppercase" : ""}`}>
      {critical && "⚠ "}{t(`labResult.value.${flag}`)}
    </span>
  );
}
