import { describe, expect, it } from "vitest";
import { toCsv } from "@/features/finance/payables-api";

describe("toCsv (07.14)", () => {
  it("uses the separator, quotes when needed and starts with a BOM", () => {
    const csv = toCsv(["number", "description", "amount"], [["KIN-BIL-2026-000001", "Gants; compresses", 12000],
      ["KIN-BIL-2026-000002", 'Dit "urgent"', 500], ["X", null, 0]], ";");
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).split("\r\n")).toEqual(["number;description;amount", 'KIN-BIL-2026-000001;"Gants; compresses";12000',
      'KIN-BIL-2026-000002;"Dit ""urgent""";500', "X;;0", ""]);
    expect(toCsv(["a"], [["x,y"]], ",")).toContain('"x,y"');
  });

  it("never lets a spreadsheet run text as a formula", () => {
    const csv = toCsv(["d"], [["=1+1"], ["+33"], ["-x"], ["@SUM(A1)"], [-5]], ",");
    expect(csv.slice(1).split("\r\n").slice(1, 6)).toEqual(["'=1+1", "'+33", "'-x", "'@SUM(A1)", "-5"]);
  });
});
