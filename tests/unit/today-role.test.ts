import { describe, expect, it } from "vitest";
import { todayRole } from "@/features/dashboard/role";

describe("which Today a person sees (UX restructure PR 6)", () => {
  it("takes the first role that fits", () => {
    expect(todayRole(new Set(["clinic.settings.manage", "clinical.write"]))).toBe("manager");
    expect(todayRole(new Set(["clinical.write", "queue.manage"]))).toBe("doctor");
    expect(todayRole(new Set(["lab.worklist.read", "stock.read"]))).toBe("lab");
    expect(todayRole(new Set(["invoice.read", "payment.record"]))).toBe("cashier");
    expect(todayRole(new Set(["invoice.read", "queue.manage"]))).toBe("reception");
    expect(todayRole(new Set(["stock.movement.post"]))).toBe("stock");
    expect(todayRole(new Set(["staff.manage"]))).toBe("member");
    expect(todayRole(undefined)).toBe("member");
  });
});
