import type { useI18n } from "@/lib/i18n/context";
import type { Certificate } from "./notes-api";

type T = ReturnType<typeof useI18n>["t"];

const shortDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

/** "Sick leave · 3 days from 07/12/2026", "Fitness · playing football", "Attendance". */
export function certificateLine(t: T, c: Certificate): string {
  const head = t(`notes.cert.kind.${c.kind}`);
  if (c.kind === "sick_leave") return `${head} · ${t("notes.cert.daysFrom", { n: c.days ?? 0, date: shortDate(c.start_on ?? "") })}`;
  if (c.kind === "fitness") return `${head} · ${c.purpose ?? ""}`;
  return head;
}
