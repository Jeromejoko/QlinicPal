import { describe, expect, it } from "vitest";
import { financeHome, financeSections } from "@/features/finance/sections";

const keys = (permissions: string[]) => financeSections(new Set(permissions)).map((s) => s.key);

describe("Finance tabs (UX restructure PR 2)", () => {
  it("shows each tab only to the people who may open one of its pages", () => {
    expect(keys(["invoice.read"])).toEqual([]);
    expect(keys(["invoice.read", "payment.record", "cash_session.open"])).toEqual(["cashier", "invoices"]);
    expect(keys(["expense.create"])).toEqual(["expenses"]);
    expect(keys(["data.export"])).toEqual(["revenue"]);
    expect(financeSections(new Set(["finance.reports.read"])).find((s) => s.key === "revenue")?.pages.map((p) => p.to))
      .toEqual(["/finance/reports", "/finance/transactions", "/finance/lab-revenue"]);
    expect(keys(["invoice.read", "invoice.void", "cash_session.reconcile", "finance.reports.read"]))
      .toEqual(["cashier", "invoices", "expenses", "revenue"]);
  });

  it("opens the first allowed page, or nothing when Finance has nothing for the person", () => {
    expect(financeHome(new Set(["invoice.read", "payment.record"]))).toBe("/finance/invoices");
    expect(financeHome(new Set(["cash_session.open"]))).toBe("/finance/cash");
    expect(financeHome(new Set(["data.export"]))).toBe("/finance/reports");
    expect(financeHome(new Set(["patient.read"]))).toBeNull();
    expect(financeHome(undefined)).toBeNull();
  });
});
