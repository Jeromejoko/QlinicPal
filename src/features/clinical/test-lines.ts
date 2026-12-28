import type { LabOrder, LabOrderItem, ValidatedResult } from "@/features/lab/orders-api";
import type { ExamRequest } from "./notes-api";

/** A test on the page: asked for in this note, sent to the lab, or both. */
export interface Line {
  key: string; name: string;
  /** Its place in the note, when this note asked for it. */
  index: number | null; request: ExamRequest | null;
  order: LabOrder | null; item: LabOrderItem | null; result: ValidatedResult | null;
}

export function toLines(requests: ExamRequest[], orders: LabOrder[]): Line[] {
  const sent = orders.flatMap((order) => order.items.map((item) => ({ order, item })));
  const used = new Set<string>();
  const result = (order: LabOrder, item: LabOrderItem) => order.results.find((r) => r.itemId === item.id) ?? null;
  const asked = requests.map((request, index): Line => {
    const mine = request.test_id ? sent.filter((s) => s.item.testId === request.test_id && !used.has(s.item.id)) : [];
    // A test taken off and asked again has a cancelled line and a live one: the live one counts.
    const hit = mine.find((s) => s.item.status !== "cancelled") ?? mine.find((s) => s.item.cancelReason !== "amended") ?? null;
    if (hit) used.add(hit.item.id);
    return { key: `asked-${index}-${request.test}`, name: request.test, index, request, order: hit?.order ?? null, item: hit?.item ?? null,
      result: hit ? result(hit.order, hit.item) : null };
  });
  const others = sent.filter((s) => !used.has(s.item.id) && s.item.cancelReason !== "amended").map(({ order, item }): Line => ({
    key: item.id, name: item.testName, index: null, request: null, order, item, result: result(order, item) }));
  return [...asked, ...others];
}

/** Results to wait for, or tests not sent yet: what "Tests today" needs. */
export const hasTestsToDo = (requests: ExamRequest[], orders: LabOrder[]) =>
  toLines(requests, orders).some((l) => (l.item ? l.item.status !== "cancelled" && l.item.status !== "validated" : !!l.request?.test_id));
