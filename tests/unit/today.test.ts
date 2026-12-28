import { describe, expect, it } from "vitest";
import { ticketLabels, type TicketLabel } from "@/features/board/Board";
import { toCounts, toSummary } from "@/features/dashboard/api";
import { needsAction } from "@/features/today/needs";
import { ticketPath } from "@/features/today/ticket-view";

// Today (docs/feature-specs/screen-standard-phase-2.md). Synthetic data only.
describe("a ticket's labels", () => {
  const l = (key: string, tone: TicketLabel["tone"]): TicketLabel => ({ key, text: key, tone });
  it("shows at most two, the red ones first", () => {
    expect(ticketLabels([l("a", "info"), l("b", "ready"), l("c", "info")]).map((x) => x.key)).toEqual(["a", "b"]);
    expect(ticketLabels([l("a", "info"), l("b", "ready"), l("urgent", "alert")]).map((x) => x.key)).toEqual(["urgent", "a"]);
  });
  it("never hides Urgent or Critical", () => {
    expect(ticketLabels([l("a", "info"), l("urgent", "alert"), l("critical", "alert"), l("b", "info")]).map((x) => x.key))
      .toEqual(["urgent", "critical"]);
  });
});

describe("the Needs action line", () => {
  it("keeps only what waits, each with its page; nothing when all is clear", () => {
    const summary = toSummary({ sites: 1, clinical: { my_lab_ready: 2 }, approvals: { billing: 1, expenses: 0 } });
    const counts = toCounts({ my_to_close: 3, stock_low: 0, pharmacy: { has_pharmacy: true, to_dispense: "4" } });
    expect(needsAction(counts, summary, 1).map((n) => [n.key, n.count, n.to])).toEqual([
      ["labConfirm", 1, "/lab/confirm"], ["billing", 1, "/finance/invoices?view=approvals"], ["labReview", 2, null],
      ["myToClose", 3, "/today?view=backlog"], ["dispense", 4, "/pharmacy"]]);
    expect(needsAction(null, null, 0)).toEqual([]);
  });
  it("leaves out what the server does not send, and medicines where the site has no pharmacy", () => {
    expect(toCounts({ pharmacy: { has_pharmacy: false, to_dispense: 4 } })).toEqual({});
  });
});

it("a ticket's page has its own address, walk-ins too", () => {
  expect(ticketPath("walk-in:abc")).toBe("/today/tickets/walk-in%3Aabc");
});
