import { listBacklog, type BacklogItem } from "@/features/board/api";
import { loadReceptionBoard, type ReceptionBoard, type VisitCard } from "@/features/visits/board";

/**
 * What Today reads and how it counts, in one place: Home (docs/feature-specs/09.15-home.md) shows the same numbers because it
 * uses the same functions.
 */
export interface Day { board: ReceptionBoard; dueToday: BacklogItem[] }

/** The follow-ups due today are cards for whoever plans; if they cannot be read, the board still shows. */
export async function loadDay(organizationId: string, siteId: string, mayPlan: boolean): Promise<Day> {
  const [board, dueToday] = await Promise.all([loadReceptionBoard(organizationId, siteId),
    mayPlan ? listBacklog(organizationId, siteId, "follow_up").then((x) => x.dueToday, () => []) : Promise.resolve([] as BacklogItem[])]);
  return { board, dueToday };
}

/** Today's patients. Lab-only patients are followed on Laboratory: nobody is on both. */
export const visitsOfDay = (b: Pick<ReceptionBoard, "visits" | "done"> | null): VisitCard[] =>
  [...(b?.visits ?? []), ...(b?.done ?? [])].filter((v) => v.board !== "lab");

export const isUnpaid = (v: Pick<VisitCard, "unpaidMinor">) => (v.unpaidMinor ?? 0) > 0;

/** The numbers of the lists Expected and Waiting, and of Waiting's Unpaid filter. */
export function dayCounts({ board, dueToday }: Day) {
  const waiting = visitsOfDay(board).filter((v) => v.stage === "waiting");
  return { expected: board.booked.length + dueToday.length, waiting: waiting.length, unpaid: waiting.filter(isUnpaid).length };
}
