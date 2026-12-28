import { describe, expect, it } from "vitest";
import type { ExamRequest } from "@/features/clinical/notes-api";
import { hasTestsToDo, toLines } from "@/features/clinical/test-lines";
import type { LabOrder } from "@/features/lab/orders-api";

// Screen standard, phase 3: the tests on the consultation page (synthetic data).
const ask = (test: string, test_id?: string): ExamRequest => ({ category: "lab", test, urgent: false, note: null, ...(test_id ? { test_id } : {}) });
const order = (...items: [id: string, testId: string, status: string, cancelReason?: string][]) => ({
  id: "o", results: [], items: items.map(([id, testId, status, cancelReason]) => ({ id, testId, testName: `Test ${testId}`, status, cancelReason: cancelReason ?? null })),
}) as unknown as LabOrder;

describe("tests on the consultation page", () => {
  it("shows a test asked for and sent once, and the visit's other tests after it", () => {
    const lines = toLines([ask("NFS", "t1")], [order(["i1", "t1", "requested"], ["i2", "t2", "validated"])]);
    expect(lines.map((l) => [l.name, l.index, l.item?.id])).toEqual([["NFS", 0, "i1"], ["Test t2", null, "i2"]]);
  });
  it("prefers the live test over one cancelled, and hides one taken off by a correction", () => {
    const lines = toLines([ask("NFS", "t1")], [order(["i1", "t1", "cancelled", "amended"], ["i2", "t1", "requested"])]);
    expect(lines.map((l) => l.item?.id)).toEqual(["i2"]);
  });
  it("Tests today needs a test for our lab that is not ready yet", () => {
    expect(hasTestsToDo([], [])).toBe(false);
    expect(hasTestsToDo([ask("Ferritine")], [])).toBe(false); // done elsewhere
    expect(hasTestsToDo([ask("NFS", "t1")], [])).toBe(true);
    expect(hasTestsToDo([ask("NFS", "t1")], [order(["i1", "t1", "validated"])])).toBe(false);
    expect(hasTestsToDo([ask("NFS", "t1")], [order(["i1", "t1", "cancelled", "Déjà fait"])])).toBe(false);
  });
});
