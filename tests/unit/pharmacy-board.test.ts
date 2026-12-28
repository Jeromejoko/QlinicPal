import { describe, expect, it } from "vitest";
import { rxStage, saleDigits, ticketCode } from "@/features/stock/pharmacy-board";
import type { Rx } from "@/features/stock/pharmacy-api";

// Screen standard, phase 4: the step of a prescription on the Pharmacy board (the same rule as private.rx_board_stage).
type Arg = Parameters<typeof rxStage>[0];
const rx = (payFirst: boolean, states: string[], bills: [number, boolean][] = []): Arg => ({ payFirst,
  lines: states.map((state, index) => ({ index, state, given: [], item: {} })) as unknown as Rx["lines"],
  bills: bills.map(([index, settled]) => ({ index, settled, itemId: "i", quantity: 1, unitPriceMinor: 100, currency: "XAF" as const })) });

describe("rxStage", () => {
  it("nothing billed yet: To pay, still to prepare", () => {
    expect(rxStage(rx(true, ["open", "open"]))).toEqual({ stage: "pay", prepared: false });
  });
  it("one unpaid bill keeps the prescription at To pay", () => {
    expect(rxStage(rx(true, ["open", "open"], [[0, true], [1, false]]))).toEqual({ stage: "pay", prepared: true });
  });
  it("paid: To give, also when a line has no bill (free medicine)", () => {
    expect(rxStage(rx(true, ["open", "open"], [[0, true]]))).toEqual({ stage: "give", prepared: true });
  });
  it("an emergency or a clinic without payment first: To give at once", () => {
    expect(rxStage(rx(false, ["open"], [[0, false]])).stage).toBe("give");
  });
  it("part given, the rest later: To give", () => {
    expect(rxStage(rx(true, ["partial"])).stage).toBe("give");
  });
  it("the bill of a line already given does not hold the others", () => {
    expect(rxStage(rx(true, ["done", "open"], [[0, false], [1, true]])).stage).toBe("give");
  });
  it("every line given or closed: Done", () => {
    expect(rxStage(rx(true, ["done", "closed"], [[0, false]])).stage).toBe("done");
  });
});

describe("the number on the ticket", () => {
  const t = ((key: string, p?: Record<string, string | number>) => `${key}:${p?.n}`) as unknown as Parameters<typeof ticketCode>[0];
  it("a sale: the last digits of its bill, at least three", () => {
    expect(saleDigits("KIN-INV-2026-000012")).toBe("012");
    expect(saleDigits("KIN-INV-2026-012345")).toBe("12345");
    expect(ticketCode(t, { kind: "sale", code: "KIN-INV-2026-000007", ticketNumber: null })).toBe("pharmacy.saleCode:007");
  });
  it("a prescription: the patient's number of the day, or the older ticket number", () => {
    expect(ticketCode(t, { kind: "rx", code: "C-009", ticketNumber: 9 })).toBe("C-009");
    expect(ticketCode(t, { kind: "rx", code: null, ticketNumber: 9 })).toBe("queue.ticket:9");
  });
});
