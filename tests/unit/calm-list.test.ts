import { describe, expect, it } from "vitest";
import {
  byDayAndTime, dayText, daysBetween, endOfWeek, FOLLOW_UP_GROUPS, followUpGroup, groupRows, isOlderRequest, labBacklogGroup,
} from "@/features/board/calm-list";
import { labFirst } from "@/features/board/stages";

// docs/feature-specs/calm-lists.md. 29 December 2026 is a Tuesday.
const TODAY = "2026-12-29";

describe("follow-ups: groups", () => {
  it("this week is today through Sunday, also over the new year", () => {
    expect(endOfWeek(TODAY)).toBe("2027-01-03");
    expect(followUpGroup("2026-12-28", TODAY)).toBe("overdue");
    expect(followUpGroup(TODAY, TODAY)).toBe("week");
    expect(followUpGroup("2027-01-03", TODAY)).toBe("week");
    expect(followUpGroup("2027-01-04", TODAY)).toBe("later");
    expect(followUpGroup(null, TODAY)).toBe("no_date");
  });
  it("on a Sunday the week is that day; on a Monday it is the next seven days", () => {
    expect(endOfWeek("2027-01-03")).toBe("2027-01-03");
    expect(followUpGroup("2027-01-04", "2027-01-03")).toBe("later");
    expect(endOfWeek("2027-01-04")).toBe("2027-01-10");
  });
  it("are in the asked order, without the empty ones", () => {
    const rows = [null, "2027-03-01", "2026-12-20", "2026-12-21"].map((day) => ({ day }));
    expect(groupRows(rows, FOLLOW_UP_GROUPS, (r) => followUpGroup(r.day, TODAY)).map((g) => [g.group, g.rows.length]))
      .toEqual([["overdue", 2], ["later", 1], ["no_date", 1]]);
    expect(groupRows([], FOLLOW_UP_GROUPS, () => "later")).toEqual([]);
  });
  it("are sorted by day, then time, a day without a time last", () => {
    const row = (id: string, day: string | null, startsAt: string | null = null) => ({ id, day, startsAt });
    expect(byDayAndTime([row("c", "2026-12-31"), row("b", "2026-12-31", "2026-12-31T10:00:00Z"), row("a", "2026-12-30"),
      row("a2", "2026-12-31", "2026-12-31T08:00:00Z")]).map((r) => r.id)).toEqual(["a", "a2", "b", "c"]);
  });
  it("count whole days late", () => {
    expect(daysBetween("2026-12-28", TODAY)).toBe(1);
    expect(daysBetween("2026-11-26", TODAY)).toBe(33);
  });
});

describe("dates", () => {
  it("show the year only when it is not this year", () => {
    expect(dayText(TODAY, TODAY, "en")).toBe("Tue 29 Dec");
    expect(dayText("2027-12-29", TODAY, "en")).toBe("Wed 29 Dec 2027");
    expect(dayText("2025-12-29", TODAY, "en")).toBe("Mon 29 Dec 2025");
    expect(dayText("2027-01-02", TODAY, "fr")).toMatch(/2027$/);
    expect(dayText(TODAY, TODAY, "fr")).not.toContain("2026");
  });
});

describe("laboratory", () => {
  it("backlog: seven days ago is still in the last 7 days", () => {
    expect(labBacklogGroup("2026-12-22", TODAY)).toBe("last_week");
    expect(labBacklogGroup("2026-12-21", TODAY)).toBe("over_week");
  });
  it("only an unpaid request of an earlier day leaves the board for Backlog", () => {
    expect(isOlderRequest("payment", "2026-12-28", TODAY)).toBe(true);
    expect(isOlderRequest("requested", "2026-12-28", TODAY)).toBe(true);
    expect(isOlderRequest("payment", TODAY, TODAY)).toBe(false);
    for (const stage of ["take_sample", "enter_result", "check_result", "give_result"]) expect(isOlderRequest(stage, "2026-12-01", TODAY)).toBe(false);
    // An unknown step is never hidden from the board.
    expect(isOlderRequest(null, "2026-12-01", TODAY)).toBe(false);
  });
  it("a column has Critical first, then Urgent, then the oldest", () => {
    const o = (id: string, createdAt: string, urgent: boolean, resultFlag: string | null, status = "resulted") =>
      ({ id, createdAt, urgent, items: [{ status, resultFlag }] });
    expect(labFirst([o("old", "1", false, "abnormal"), o("urgent2", "3", true, null), o("urgent1", "2", true, "abnormal"),
      o("critical", "5", false, "critical"), o("both", "6", true, "critical"), o("cancelled", "0", false, "critical", "cancelled")]).map((x) => x.id))
      .toEqual(["both", "critical", "urgent1", "urgent2", "cancelled", "old"]);
  });
});
