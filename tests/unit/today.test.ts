import { describe, expect, it } from "vitest";
import { ticketLabels, type TicketLabel } from "@/features/board/Board";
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

it("a ticket's page has its own address, walk-ins too", () => {
  expect(ticketPath("walk-in:abc")).toBe("/today/tickets/walk-in%3Aabc");
});
