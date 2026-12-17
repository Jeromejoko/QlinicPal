import { describe, expect, it } from "vitest";
import { minutesSince, toJourney, waitTone } from "@/features/visits/journey";

// Queue v2 (docs/feature-specs/queue-v2.md): wait-time colours, columns, earlier days, the step after the doctor.
describe("wait time on the queue card", () => {
  const now = Date.parse("2026-12-15T10:00:00Z");
  it("counts minutes since check-in", () => {
    expect(minutesSince("2026-12-15T09:37:10Z", now)).toBe(22);
    expect(minutesSince("2026-12-15T10:05:00Z", now)).toBe(0);
  });
  it("is plain up to 30 minutes, amber above 30, red above 60", () => {
    const tone = (checkedIn: string) => waitTone(minutesSince(checkedIn, now));
    expect(tone("2026-12-15T09:37:00Z")).toBe("normal");   // 23 min
    expect(tone("2026-12-15T09:30:00Z")).toBe("normal");   // 30 min
    expect(tone("2026-12-15T09:29:00Z")).toBe("warning");  // 31 min
    expect(tone("2026-12-15T09:00:00Z")).toBe("warning");  // 60 min
    expect(tone("2026-12-15T08:59:00Z")).toBe("danger");   // 61 min
  });
});

describe("visit status", () => {
  it("reads an unknown status as done", () => {
    expect(toJourney("waiting_nurse")).toBe("waiting_nurse");
    expect(toJourney("cancelled")).toBe("done");
    expect(toJourney(undefined)).toBe("done");
  });
});
