import { siteTime } from "@/features/appointments/api";
import { useMoney } from "@/features/billing/format";
import { dayText } from "@/features/board/calm-list";
import { useQuantity } from "@/features/stock/helpers";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { FollowUpKind, HomeItem } from "./follow-ups";

const ACTION: Record<FollowUpKind, TranslationKey> = {
  missed: "home.bookAgain", to_book: "home.book", note: "home.do.sign", lab_result: "home.do.open", urgent: "home.do.open", lab_waiting: "home.do.open",
  reorder: "home.do.open", register: "home.do.close", bill: "home.do.pay", cash: "home.do.check", approvals: "home.do.open",
};
const ALERT = { critical: "home.alert.critical", abnormal: "home.alert.abnormal", urgent: "home.alert.urgent", out: "home.alert.out" } as const;

/** What each line of "To follow up" says: who or what, what is wrong, in red what is late or urgent, and the word of the fix. */
export function useWording(timeZone: string, today: string) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const qty = useQuantity();
  const day = (d: string) => dayText(d, today, locale);
  /** "08:15" today, "Tue 29 Dec" before. */
  const since = (i: HomeItem) => (i.at && i.day === today ? siteTime(i.at, timeZone) : day(i.day!));
  const amount = (i: HomeItem) => money(Math.abs(i.amount!.minor), i.amount!.currency);
  const what: Record<FollowUpKind, (i: HomeItem) => string> = {
    missed: (i) => t("home.missed", { day: day(i.day!) }),
    to_book: (i) => (i.day ? t("home.toBook", { day: day(i.day) }) : t("home.toBookNoDay")),
    note: (i) => t("home.w.note", { day: day(i.day!) }),
    lab_result: (i) => t("home.w.lab_result", { since: since(i) }),
    urgent: (i) => t("home.w.waiting", { since: since(i) }),
    lab_waiting: (i) => `${i.detail ? `${i.detail} · ` : ""}${t("home.w.waiting", { since: since(i) })}`,
    reorder: (i) => `${t("home.w.reorder", { left: qty(i.stock!.usable, i.stock!.unit), min: qty(i.stock!.min) })}${i.detail ? ` · ${i.detail}` : ""}`,
    register: (i) => t("home.w.register", { day: day(i.day!) }),
    bill: (i) => t("home.w.bill", { amount: amount(i), day: day(i.day!) }),
    cash: (i) => t(i.amount!.minor < 0 ? "home.w.short" : "home.w.over", { amount: amount(i), day: day(i.day!) }),
    approvals: (i) => t(i.count === 1 ? "home.w.approvals.one" : "home.w.approvals.other", { n: i.count! }),
  };
  return (i: HomeItem) => ({
    name: i.name || t(i.kind === "register" ? "home.w.myRegister" : i.kind === "approvals" ? "home.a.approvals" : "home.w.noName"),
    what: what[i.kind](i),
    alert: i.alert ? t(ALERT[i.alert])
      : (i.kind === "to_book" || i.kind === "bill") && i.daysLate > 0 ? t(i.daysLate === 1 ? "backlog.late.one" : "backlog.late.other", { n: i.daysLate }) : null,
    // Only its own cashier closes a register; the others look at it.
    action: t(i.kind === "register" && i.name ? "home.do.check" : ACTION[i.kind]),
  });
}
