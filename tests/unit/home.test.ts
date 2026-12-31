import { describe, expect, it } from "vitest";
import type { RangeAppointment, WalkIn } from "@/features/appointments/api";
import { missedItems, mostUrgentFirst, toBookItems } from "@/features/home/follow-ups";
import { greetingKey, longDate } from "@/features/home/greeting";
import { homeRole } from "@/features/home/roles";
import { NUMBERS, SETUPS, splitActions, type ActionKey } from "@/features/home/setups";
import { dayCounts, type Day } from "@/features/today/day";
import type { FollowUpToBook } from "@/features/visits/closure";

// docs/feature-specs/09.15-home.md. 29 December 2026 is a Tuesday. Synthetic data only.
const TODAY = "2026-12-29";
const TZ = "Africa/Douala";
const patient = (n: number) => ({ patientNumber: `ESP-${n}`, familyName: `TESTA${n}`, givenNames: "Fictive", phone: null });
const appt = (id: string, n: number, startsAt: string, status: string) => ({ id, patientId: `p-${n}`, startsAt, status, patient: patient(n) }) as RangeAppointment;
const followUp = (id: string, n: number, dueOn: string | null, appointmentId: string | null = null) =>
  ({ id, patientId: `p-${n}`, dueOn, appointmentId, patient: patient(n) }) as unknown as FollowUpToBook;
const missed = (appointments: RangeAppointment[], walkIns: WalkIn[] = [], followUps: FollowUpToBook[] = []) =>
  missedItems({ appointments, walkIns }, followUps, TZ, TODAY).map((i) => i.key);

describe("missed appointments", () => {
  it("shows a missed appointment, with the booking page for that patient", () => {
    const [item] = missedItems({ appointments: [appt("a", 1, "2026-12-27T23:30:00Z", "no_show")], walkIns: [] }, [], TZ, TODAY);
    // 23:30 UTC is already the 28th in Douala.
    expect(item).toMatchObject({ name: "Testa1 Fictive", day: "2026-12-28", daysLate: 1 });
    expect(item!.to).toBe("/appointments/book?patient=p-1&name=TESTA1+Fictive&number=ESP-1");
  });
  it("not once the patient has a new appointment or came back; a cancelled one does not count", () => {
    const a = appt("a", 1, "2026-12-26T09:00:00Z", "no_show");
    expect(missed([a, appt("b", 1, "2027-01-04T09:00:00Z", "booked")])).toEqual([]);
    expect(missed([a, appt("b", 1, "2026-12-28T09:00:00Z", "checked_in")])).toEqual([]);
    expect(missed([a, appt("b", 1, "2027-01-04T09:00:00Z", "cancelled")])).toEqual(["missed-a"]);
    expect(missed([appt("b", 1, "2026-12-24T09:00:00Z", "checked_in"), a])).toEqual(["missed-a"]);
    const walkIn = (at: string) => ({ checkedInAt: at, patient: patient(1) }) as unknown as WalkIn;
    expect(missed([a], [walkIn("2026-12-27T09:00:00Z")])).toEqual([]);
    expect(missed([a], [walkIn("2026-12-25T09:00:00Z")])).toEqual(["missed-a"]);
  });
  it("one line for each patient, and none when it is already a follow-up to book", () => {
    const two = [appt("a", 1, "2026-12-24T09:00:00Z", "no_show"), appt("b", 1, "2026-12-26T09:00:00Z", "no_show")];
    expect(missed(two)).toEqual(["missed-b"]);
    expect(missed(two, [], [followUp("f", 1, "2026-12-26", "b")])).toEqual([]);
  });
});

it("the longest overdue comes first, no date last", () => {
  const items = [...toBookItems([followUp("none", 1, null), followUp("later", 2, "2027-01-20"), followUp("today", 5, TODAY), followUp("old", 3, "2026-12-01")], TODAY),
    ...missedItems({ appointments: [appt("a", 4, "2026-12-26T09:00:00Z", "no_show")], walkIns: [] }, [], TZ, TODAY)];
  const sorted = mostUrgentFirst(items);
  expect(sorted.map((i) => i.key)).toEqual(["to_book-old", "missed-a", "to_book-later", "to_book-none"]);
  expect(sorted.map((i) => i.daysLate)).toEqual([28, 3, 0, 0]);
});

it("the numbers count what Today's lists hold: no lab-only patient, due follow-ups in Expected", () => {
  const v = (stage: string, unpaidMinor: number | null, board = "consultation") => ({ stage, unpaidMinor, board });
  const day = { board: { booked: [{}, {}], visits: [v("waiting", 5000), v("waiting", 0), v("waiting", null), v("waiting", 900, "lab"), v("with_doctor", 5000)],
    done: [v("done", 5000)] }, dueToday: [{}] } as unknown as Day;
  expect(dayCounts(day)).toEqual({ expected: 3, waiting: 3, unpaid: 1 });
});

describe("the clinic's clock", () => {
  it("greets and dates by the clinic's time zone", () => {
    const at = (iso: string) => greetingKey(new Date(iso), TZ);
    expect([at("2026-12-29T10:59:00Z"), at("2026-12-29T11:00:00Z"), at("2026-12-29T17:00:00Z"), at("2026-12-29T23:30:00Z")])
      .toEqual(["home.morning", "home.afternoon", "home.evening", "home.morning"]);
    expect(longDate(new Date("2026-12-29T23:30:00Z"), TZ, "en")).toBe("Wednesday 30 December 2026");
    expect(longDate(new Date("2026-12-29T23:30:00Z"), TZ, "fr")).toBe("Mercredi 30 décembre 2026");
  });
});

describe("setups", () => {
  it("a Home for one known role only", () => {
    expect(homeRole(["receptionist"])).toBe("receptionist");
    for (const roles of [undefined, [], ["doctor"], ["receptionist", "cashier"]]) expect(homeRole(roles)).toBeNull();
  });
  it("three different numbers, each with its page", () => {
    for (const s of Object.values(SETUPS)) {
      expect(new Set(s.numbers).size).toBe(3);
      expect(s.numbers.every((n) => NUMBERS[n].to.startsWith("/"))).toBe(true);
    }
  });
  it("only the actions a person may use: the next one leads; two beside, the rest under More", () => {
    const keys: ActionKey[] = ["check_in", "book"];
    expect(splitActions(keys, () => true)).toEqual({ main: "check_in", beside: ["book"], more: [] });
    expect(splitActions(keys, (p) => p === "appointment.manage")).toEqual({ main: "book", beside: [], more: [] });
    expect(splitActions(keys, () => false)).toEqual({ main: null, beside: [], more: [] });
    expect(splitActions(["check_in", "book", "book", "book"], () => true).more).toEqual(["book"]);
  });
});
