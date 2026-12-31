import { mayArrive } from "@/features/visits/board";
import type { dayCounts } from "@/features/today/day";
import type { TranslationKey } from "@/lib/i18n";
import type { FollowUpKind } from "./follow-ups";
import type { HomeRole } from "./roles";

type Has = (permission: string) => boolean;
export type NumberKey = keyof ReturnType<typeof dayCounts>;

/** A number and the page or filtered list it opens: the same count, under the same words. */
export const NUMBERS: Record<NumberKey, { label: TranslationKey; to: string }> = {
  expected: { label: "stage.expected", to: "/today?column=expected" },
  waiting: { label: "stage.waiting", to: "/today?column=waiting" },
  unpaid: { label: "checkIn.unpaid", to: "/today?column=waiting&owing=unpaid" },
};

/** An action opens the page that does it. Hidden without the permission; the server checks it again. */
export const ACTIONS = {
  check_in: { label: "board.next", to: "/today?arrive=walk-in", show: mayArrive },
  book: { label: "appt.bookFor", to: "/appointments/book", show: (has: Has) => has("appointment.manage") },
} satisfies Record<string, { label: TranslationKey; to: string; show: (has: Has) => boolean }>;
export type ActionKey = keyof typeof ACTIONS;

export interface HomeSetup {
  /** Three, in order. */
  numbers: readonly NumberKey[];
  /** The main one first, then two beside it; the rest are under "More". */
  actions: readonly ActionKey[];
  followUps: readonly FollowUpKind[];
}

/** One layout for every role: a role is only a row here. */
export const SETUPS: Record<HomeRole, HomeSetup> = {
  receptionist: { numbers: ["expected", "waiting", "unpaid"], actions: ["check_in", "book"], followUps: ["missed", "to_book"] },
};

/** The actions this person may use, split as they are shown. */
export function splitActions(keys: readonly ActionKey[], has: Has) {
  const [main, ...others] = keys.filter((k) => ACTIONS[k].show(has));
  return { main: main ?? null, beside: others.slice(0, 2), more: others.slice(2) };
}
