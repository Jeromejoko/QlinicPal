import { describe, expect, it } from "vitest";
import { amountInput, parseAmount } from "@/features/billing/amount";

describe("billing amounts", () => {
  it("shows minor units as an amount to type, and reads it back", () => {
    expect(amountInput(5000, "XAF")).toBe("5000");
    expect(amountInput(1250, "EUR")).toBe("12.50");
    expect(amountInput(7, "USD")).toBe("0.07");
    for (const [minor, currency] of [[5000, "XAF"], [1250, "EUR"], [7, "USD"]] as const) {
      expect(parseAmount(amountInput(minor, currency), currency)).toBe(minor);
    }
  });
});
