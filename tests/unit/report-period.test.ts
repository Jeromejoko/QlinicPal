import { describe, expect, it } from "vitest";
import { allowedReports, canOpenReportsMenu } from "@/features/reports/api";
import { daysBetween, periodProblem, presetRange } from "@/features/reports/period";

describe("report periods (09.13)", () => {
  const now = new Date(2026, 2, 3, 15, 0); // 3 March 2026

  it("gives the quick periods as calendar days", () => {
    expect(presetRange("today", now)).toEqual({ from: "2026-03-03", to: "2026-03-03" });
    expect(presetRange("last7", now)).toEqual({ from: "2026-02-25", to: "2026-03-03" });
    expect(presetRange("thisMonth", now)).toEqual({ from: "2026-03-01", to: "2026-03-03" });
    expect(presetRange("lastMonth", now)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("thisYear", now)).toEqual({ from: "2026-01-01", to: "2026-03-03" });
    expect(presetRange("lastMonth", new Date(2026, 0, 15))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });

  it("refuses an empty, reversed or too long period", () => {
    expect(daysBetween("2026-01-01", "2026-12-31")).toBe(364);
    expect(periodProblem("2026-01-01", "2026-12-31")).toBeNull();
    expect(periodProblem("2026-03-03", "2026-03-02")).toBe("reports.badDates");
    expect(periodProblem("", "2026-03-02")).toBe("reports.badDates");
    expect(periodProblem("2025-01-01", "2026-03-02")).toBe("reports.tooLong");
  });

  it("shows each role only its own reports", () => {
    const set = (...k: string[]) => new Set(k);
    expect(allowedReports(set("reports.operational.read", "clinic.settings.manage", "finance.reports.read", "visit.assign")))
      .toEqual(["patients", "volume", "money", "revenue", "expenses", "outstanding", "consultations", "laboratory", "inventory"]);
    // Finance only: the money reports, without the Patients report (which needs the full operational view).
    expect(allowedReports(set("finance.reports.read"))).toEqual(["money", "revenue", "expenses", "outstanding"]);
    expect(allowedReports(set("reports.operational.read", "visit.checkin"))).toEqual(["volume"]);
    expect(allowedReports(set("reports.operational.read", "visit.checkin", "clinical.write", "stock.read"))).toEqual(["consultations"]);
    expect(allowedReports(set("reports.operational.read", "lab.worklist.read", "stock.read"))).toEqual(["laboratory"]);
    expect(allowedReports(set("reports.operational.read", "procurement.manage", "stock.read"))).toEqual(["inventory"]);
    expect(allowedReports(set("cash_session.open"))).toEqual([]);
  });

  it("puts Reports in the menu for the owner and the clinic admin only", () => {
    const set = (...k: string[]) => new Set(k);
    expect(canOpenReportsMenu(set("reports.operational.read", "clinic.settings.manage"))).toBe(true);
    expect(canOpenReportsMenu(set("finance.reports.read"))).toBe(true);
    expect(canOpenReportsMenu(set("reports.operational.read", "lab.worklist.read"))).toBe(false);
    expect(canOpenReportsMenu(set("clinic.settings.manage"))).toBe(false);
    expect(canOpenReportsMenu(undefined)).toBe(false);
  });
});
