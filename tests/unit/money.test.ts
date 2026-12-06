import { describe, expect, it } from "vitest";
import { add, format, money, MoneyError, parseMajor, subtract, sum } from "@/lib/money";

describe("money", () => {
  it("rejects non-integer minor units", () => {
    expect(() => money(10.5, "XAF")).toThrow(MoneyError);
  });

  it("adds and subtracts in the same currency", () => {
    expect(add(money(1500, "XAF"), money(500, "XAF")).amountMinor).toBe(2000);
    expect(subtract(money(1500, "XAF"), money(2000, "XAF")).amountMinor).toBe(-500);
  });

  it("refuses to mix currencies", () => {
    expect(() => add(money(1, "XAF"), money(1, "NGN"))).toThrow(MoneyError);
  });

  it("sums a list, starting from zero", () => {
    expect(sum([money(100, "XAF"), money(250, "XAF")], "XAF").amountMinor).toBe(350);
    expect(sum([], "XAF").amountMinor).toBe(0);
  });

  it("parses major units without floating point error", () => {
    expect(parseMajor("1\u202f500", "XAF").amountMinor).toBe(1500);
    expect(parseMajor("1 500", "XAF").amountMinor).toBe(1500);
    expect(parseMajor("12.50", "NGN").amountMinor).toBe(1250);
    expect(parseMajor("0,10", "KES").amountMinor).toBe(10);
    expect(parseMajor("-20", "XAF").amountMinor).toBe(-20);
  });

  it("rejects decimals the currency does not have", () => {
    expect(() => parseMajor("1500.5", "XAF")).toThrow(MoneyError);
    expect(() => parseMajor("1.005", "NGN")).toThrow(MoneyError);
    expect(() => parseMajor("abc", "XAF")).toThrow(MoneyError);
  });

  it("formats XAF with no decimals", () => {
    const text = format(money(1500, "XAF"), "fr-CM");
    expect(text).toMatch(/1\s?500/);
    expect(text).not.toMatch(/[.,]\d{2}\b/);
  });
});
