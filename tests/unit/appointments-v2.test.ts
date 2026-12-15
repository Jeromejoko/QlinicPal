import { afterEach, describe, expect, it } from "vitest";
import type { RangeAppointment, WalkIn } from "@/features/appointments/api";
import { closedOn, hourRange, layoutLanes, monthTotals, openingOn, personColour, walkInLook } from "@/features/appointments/grid";
import { ALL, pickWho, storedWho, storeWho } from "@/features/appointments/who";

// Appointments v2 (docs/feature-specs/appointments-v2.md): the doctor picker, Month totals, and the grid helpers.
const TZ = "Africa/Douala";
const appt = (id: string, membershipId: string, startsAt: string, status: RangeAppointment["status"] = "booked") =>
  ({ id, membershipId, startsAt, endsAt: startsAt, status }) as RangeAppointment;
const walkIn = (visitId: string, membershipId: string | null, checkedInAt: string): WalkIn => ({ visitId, ticketNumber: 1, checkedInAt,
  status: "checked_in", membershipId, clinicianName: null, patient: { patientNumber: "X-1", familyName: "Fictif", givenNames: "Test" } });

describe("the doctor picker", () => {
  const bookable = ["m-doctor", "m-eto"];
  it("keeps the URL's choice, else the remembered one", () => {
    expect(pickWho({ asked: "m-eto", stored: "m-doctor", bookable, mine: null })).toBe("m-eto");
    expect(pickWho({ asked: null, stored: "m-doctor", bookable, mine: null })).toBe("m-doctor");
    expect(pickWho({ asked: ALL, stored: "m-doctor", bookable, mine: "m-doctor" })).toBe(ALL);
  });
  it("first time: a doctor who can be booked sees their own schedule; others see all doctors", () => {
    expect(pickWho({ asked: null, stored: null, bookable, mine: "m-eto" })).toBe("m-eto");
    expect(pickWho({ asked: null, stored: null, bookable, mine: "m-reception" })).toBe(ALL);
    expect(pickWho({ asked: null, stored: null, bookable, mine: null })).toBe(ALL);
  });
  it("never picks someone who cannot be booked (no hours)", () => {
    expect(pickWho({ asked: "m-nurse", stored: "m-nurse", bookable, mine: "m-nurse" })).toBe(ALL);
  });

  describe("remembered per clinic", () => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window ??= {};
    Object.assign(globalThis.window, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    afterEach(() => store.clear());
    it("stores and reads the choice, separately for each clinic", () => {
      expect(storedWho("org-1")).toBeNull();
      storeWho("org-1", "m-eto");
      storeWho("org-2", ALL);
      expect(storedWho("org-1")).toBe("m-eto");
      expect(storedWho("org-2")).toBe(ALL);
      // Switching Day → Week → Month changes only the span in the URL, so the same choice is picked each time.
      expect(["day", "week", "month"].map(() => pickWho({ asked: null, stored: storedWho("org-1"), bookable, mine: null })))
        .toEqual(["m-eto", "m-eto", "m-eto"]);
    });
  });
});

describe("Month totals", () => {
  it("all doctors: each day adds up everybody's appointments and walk-ins; cancelled apart", () => {
    const totals = monthTotals([
      appt("a1", "m-doctor", "2026-12-16T08:00:00Z"),
      appt("a2", "m-eto", "2026-12-16T09:00:00Z"),
      appt("a3", "m-eto", "2026-12-16T10:00:00Z", "cancelled"),
      appt("a4", "m-doctor", "2026-12-17T08:00:00Z"),
      // 23:30 UTC on the 16th is 00:30 on the 17th in Douala.
      appt("a5", "m-doctor", "2026-12-16T23:30:00Z"),
    ], [walkIn("v1", "m-doctor", "2026-12-16T09:10:00Z"), walkIn("v2", null, "2026-12-16T11:00:00Z")], TZ);
    expect(totals.get("2026-12-16")).toEqual({ total: 4, walkIns: 2, cancelled: 1 });
    expect(totals.get("2026-12-17")).toEqual({ total: 2, walkIns: 0, cancelled: 0 });
    expect(totals.get("2026-12-18")).toBeUndefined();
  });
});

describe("grid helpers", () => {
  it("lanes: overlapping items sit side by side, the others take the full width", () => {
    expect(layoutLanes([{ start: 540, end: 570 }, { start: 550, end: 580 }, { start: 600, end: 620 }]))
      .toEqual([{ lane: 0, lanes: 2 }, { lane: 1, lanes: 2 }, { lane: 0, lanes: 1 }]);
  });
  it("hours shown follow the opening hours, stretched to what is placed outside", () => {
    const opening = [{ day: 3, start: "08:30", end: "16:00" }];
    expect(hourRange(opening, ["2026-12-16"], [], [])).toEqual({ from: 480, to: 960 });
    expect(hourRange(opening, ["2026-12-16"], [7 * 60 + 10], [17 * 60 + 5])).toEqual({ from: 420, to: 18 * 60 });
    expect(hourRange(null, ["2026-12-16"], [], [])).toEqual({ from: 420, to: 19 * 60 });
  });
  it("closed days, opening blocks, colours and walk-in looks", () => {
    const opening = [{ day: 1, start: "08:00", end: "17:00" }];
    expect(closedOn(opening, "2026-12-14")).toBe(false);
    expect(closedOn(opening, "2026-12-19")).toBe(true);
    expect(closedOn(null, "2026-12-19")).toBe(false);
    expect(openingOn(opening, "2026-12-14")).toEqual({ start: "08:00", end: "17:00" });
    const order = ["a", "b", "c", "d", "e", "f", "g"];
    expect(order.map((id) => personColour(order, id))).toEqual([0, 1, 2, 3, 4, 5, null]);
    expect(walkInLook({ ...walkIn("v", null, ""), status: "clinically_closed" }).status).toBe("done");
    expect(walkInLook(walkIn("v", null, "")).label).toBe("cal.waiting");
  });
});
