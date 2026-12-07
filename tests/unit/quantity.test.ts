import { describe, expect, it } from "vitest";
import { parseQuantity } from "@/features/stock/api";

describe("parseQuantity (08.04, 08.05)", () => {
  it("accepts whole numbers and up to 3 decimals with a comma or a dot", () => {
    expect(parseQuantity("12")).toBe(12);
    expect(parseQuantity(" 2,5 ")).toBe(2.5);
    expect(parseQuantity("0.125")).toBe(0.125);
    expect(parseQuantity("1 000")).toBe(1000);
  });
  it("refuses zero, negatives, too many decimals and text", () => {
    for (const bad of ["0", "-1", "1.2345", "abc", "", "1e3"]) expect(parseQuantity(bad)).toBeNull();
  });
});
