import { useI18n } from "@/lib/i18n/context";
import { ValueFlagText } from "./FlagBadge";
import type { ResultValue } from "./orders-api";

/** 06.08/06.13: a test's values with units, the normal values used and each flag in words. */
export function ValuesTable({ values, normals }: { values: ResultValue[];
  /** UAT-53 (the printed report): the normal answers of choice results, by result key. */
  normals?: Record<string, string[]> }) {
  const { t } = useI18n();
  const show = useNumber();
  const range = (v: ResultValue) => {
    if (v.kind === "choice" && normals?.[v.key]?.length) return normals[v.key]!.join(", ");
    if (!v.range) return "";
    const { low, high } = v.range;
    if (low !== null && high !== null) return `${show(low)} – ${show(high)}`;
    return low !== null ? `≥ ${show(low)}` : `≤ ${show(high!)}`;
  };
  // 10.08: on a phone a long name or flag scrolls sideways inside the box instead of widening the page.
  return (
    <div className="overflow-x-auto print:overflow-visible">
    <table className="w-full text-left text-[15px]">
      <thead>
        <tr className="border-b border-line text-sm text-muted print:text-ink">
          <th className="py-1.5 pr-3 font-semibold">{t("labResult.colName")}</th>
          <th className="py-1.5 pr-3 font-semibold">{t("labResult.colValue")}</th>
          <th className="py-1.5 pr-3 font-semibold">{t("labResult.colRange")}</th>
          <th className="py-1.5 font-semibold"><span className="sr-only">{t("labResult.colFlag")}</span></th>
        </tr>
      </thead>
      <tbody>
        {values.map((v) => {
          const off = v.flag !== null && v.flag !== "normal";
          return (
            <tr key={v.key} className="border-b border-line-soft last:border-b-0">
              <td className="py-1.5 pr-3">{v.name}</td>
              <td className={`py-1.5 pr-3 tabular-nums ${off ? "font-bold text-danger" : "font-semibold"}`}>
                {v.value === null ? "—" : typeof v.value === "number" ? show(v.value) : v.value}
                {v.unit && v.value !== null && <span className="font-normal text-muted print:text-ink"> {v.unit}</span>}
              </td>
              <td className="py-1.5 pr-3 text-sm text-muted tabular-nums print:text-ink">{range(v)}{v.range && v.unit ? ` ${v.unit}` : ""}</td>
              <td className="py-1.5"><ValueFlagText flag={v.flag} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}

/** One value in a line: "0.92 g/L". */
export function ResultValueText({ value }: { value: ResultValue }) {
  const show = useNumber();
  return <>{value.value === null ? "—" : typeof value.value === "number" ? show(value.value) : value.value}{value.unit && value.value !== null && ` ${value.unit}`}</>;
}

function useNumber() {
  const { locale } = useI18n();
  const f = new Intl.NumberFormat(locale === "fr" ? "fr-CM" : "en-GB", { maximumFractionDigits: 3 });
  return (n: number) => f.format(n);
}

