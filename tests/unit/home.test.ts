import { describe, expect, it } from "vitest";
import type { RangeAppointment, WalkIn } from "@/features/appointments/api";
import { billItems, cashItems, labWaitingItems, missedItems, mostUrgentFirst, noteItems, registerItems, reorderItems, resultItems, toBookItems, urgentItems } from "@/features/home/follow-ups";
import { greetingKey, longDate } from "@/features/home/greeting";
import type { CashSession } from "@/features/finance/cash-api";
import type { Bill } from "@/features/finance/payables-api";
import type { WorklistOrder } from "@/features/lab/orders-api";
import { isMine } from "@/features/today/my-day";
import { homeRoles } from "@/features/home/roles";
import { NUMBERS, SETUPS, setupFor, splitActions, type ActionKey } from "@/features/home/setups";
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
  it("a Home for whoever holds a known role: in the usual order, the main role first", () => {
    for (const role of Object.keys(SETUPS)) expect(homeRoles([role])).toEqual([role]);
    for (const roles of [undefined, [], ["something_else"]]) expect(homeRoles(roles)).toEqual([]);
    expect(homeRoles(["cashier", "owner", "receptionist", "doctor"])).toEqual(["doctor", "receptionist", "cashier", "owner"]);
    expect(homeRoles(["cashier", "owner", "receptionist"], "owner")).toEqual(["owner", "receptionist", "cashier"]);
    // A main role the person does not hold (any more) changes nothing.
    expect(homeRoles(["cashier", "receptionist"], "owner")).toEqual(["receptionist", "cashier"]);
  });
  it("several roles: three numbers led by the main role, every action and follow-up once", () => {
    const of = (roles: string[], main?: string) => setupFor(homeRoles(roles, main))!;
    expect(of(["receptionist", "cashier"])).toEqual({ numbers: ["expected", "waiting", "to_collect"],
      actions: ["check_in", "payment", "book", "expense"], followUps: ["missed", "to_book", "register", "bill"] });
    expect(of(["receptionist", "cashier"], "cashier")).toEqual({ numbers: ["to_collect", "payments", "expected"],
      actions: ["payment", "check_in", "expense", "book"], followUps: ["register", "bill", "missed", "to_book"] });
    expect(of(["doctor", "owner"]).numbers).toEqual(["waiting_for_me", "to_review", "patients_today"]);
    expect(of(["doctor", "owner"], "owner").numbers).toEqual(["patients_today", "money_in", "waiting_for_me"]);
    // The next role gives its first number that is not there yet.
    expect(of(["pharmacist", "inventory_officer"]).numbers).toEqual(["to_dispense", "low_stock", "open_orders"]);
    // A role that is only added gives its action, never a number.
    expect(of(["cashier", "discount_approver"])).toMatchObject({ numbers: SETUPS.cashier.numbers, actions: ["payment", "approvals", "expense"] });
    const all = of(Object.keys(SETUPS));
    expect(all.numbers).toEqual(["waiting_for_me", "to_review", "waiting"]);
    for (const s of Object.values(SETUPS)) {
      expect(all.actions).toEqual(expect.arrayContaining([...s.actions]));
      expect(all.followUps).toEqual(expect.arrayContaining([...s.followUps]));
    }
    expect([new Set(all.actions).size, new Set(all.followUps).size]).toEqual([all.actions.length, all.followUps.length]);
    // The main role changes the order, never what is there.
    for (const main of Object.keys(SETUPS)) {
      const other = of(Object.keys(SETUPS), main);
      expect([...other.actions].sort()).toEqual([...all.actions].sort());
      expect([...other.followUps].sort()).toEqual([...all.followUps].sort());
    }
    expect(setupFor([])).toBeNull();
  });
  it("three different numbers, each with its page; none for a role that is only added to another", () => {
    const at = { siteId: "site-1", today: TODAY };
    const addOns = ["discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"];
    for (const [role, s] of Object.entries(SETUPS)) {
      expect(new Set(s.numbers).size, role).toBe(addOns.includes(role) ? 0 : 3);
      for (const n of s.numbers) { const { to } = NUMBERS[n]; expect(typeof to === "string" ? to : to(at)).toMatch(/^\//); }
    }
  });
  it("Record expense is for the cashier and the owner only; the cashier is never shown an amount", () => {
    expect(Object.entries(SETUPS).filter(([, s]) => s.actions.includes("expense")).map(([r]) => r).sort()).toEqual(["cashier", "owner"]);
    expect(Object.entries(SETUPS).filter(([, s]) => s.numbers.some((n) => n.startsWith("money"))).map(([r]) => r)).toEqual(["owner"]);
  });
  it("only the actions a person may use: the next one leads; two beside, the rest under More", () => {
    const keys: ActionKey[] = ["check_in", "book"];
    expect(splitActions(keys, () => true)).toEqual({ main: "check_in", beside: ["book"], more: [] });
    expect(splitActions(keys, (p) => p === "appointment.manage")).toEqual({ main: "book", beside: [], more: [] });
    expect(splitActions(keys, () => false)).toEqual({ main: null, beside: [], more: [] });
    expect(splitActions(["check_in", "book", "book", "book"], () => true).more).toEqual(["book"]);
  });
});

describe("the other follow-ups", () => {
  it("a supplier's bill once approved, late or due within a week", () => {
    const bill = (id: string, status: string, dueDate: string) => ({ id, status, dueDate, dueMinor: 40000, currency: "XAF", supplierName: id, facilityId: "s" }) as unknown as Bill;
    const items = billItems([bill("late", "approved", "2026-12-20"), bill("part", "partially_paid", "2027-01-05"), bill("later", "approved", "2027-01-06"),
      bill("asked", "pending", "2026-12-20"), bill("done", "paid", "2026-12-20")], TODAY);
    expect(items.map((i) => [i.name, i.daysLate])).toEqual([["late", 9], ["part", 0]]);
  });
  it("a register is left open once the clinic's day has changed", () => {
    const open = (id: string, openedAt: string, mine = true) => ({ id, openedAt, mine, cashierName: "Carl", timezone: TZ }) as CashSession;
    // 23:30 UTC on the 28th is the 29th in Douala: today.
    expect(registerItems([open("a", "2026-12-28T23:30:00Z"), open("b", "2026-12-28T08:00:00Z")], TODAY, () => "/finance/cash").map((i) => i.key)).toEqual(["register-b"]);
    expect(registerItems([open("c", "2026-12-27T08:00:00Z", false)], TODAY, () => "/x")[0]).toMatchObject({ name: "Carl", daysLate: 2 });
  });
  it("a cash difference until someone has checked it", () => {
    const s = (id: string, status: string, differenceMinor: number | null) => ({ id, status, differenceMinor, currency: "XAF", closedAt: "2026-12-28T17:00:00Z", timezone: TZ, cashierName: "Carl" }) as CashSession;
    expect(cashItems([s("short", "closed", -500), s("even", "closed", 0), s("checked", "reconciled", -500)]).map((i) => i.key)).toEqual(["cash-short"]);
  });
  it("what is on order is not to reorder; what has run out comes first", () => {
    const low = (itemId: string, usable: number, onOrder: number) => ({ itemId, itemName: itemId, facilityId: "s", siteName: "Akwa", usable, onOrder, minLevel: 10, unit: "boîte" }) as Parameters<typeof reorderItems>[0][number];
    expect(mostUrgentFirst(reorderItems([low("a", 4, 0), low("z", 0, 0), low("b", 0, 20)], "/stock/alerts", false)).map((i) => i.name)).toEqual(["z", "a"]);
  });
  it("critical, then urgent, then the oldest", () => {
    const order = (id: string, createdAt: string, urgent = false, flag: string | null = null) => ({ id, createdAt, urgent, familyName: id, givenNames: "",
      items: [{ status: "requested", testName: "NFS", resultFlag: flag }, { status: "cancelled", testName: "CRP", resultFlag: null }] }) as unknown as WorklistOrder;
    const items = mostUrgentFirst(labWaitingItems([order("new", "2026-12-29T09:00:00Z"), order("old", "2026-12-29T07:00:00Z"), order("urgent", "2026-12-29T08:00:00Z", true),
      order("critical", "2026-12-29T08:30:00Z", false, "critical")], TZ));
    expect(items.map((i) => i.key)).toEqual(["order-critical", "order-urgent", "order-old", "order-new"]);
    expect(items[0]!.detail).toBe("NFS");
  });
  it("a doctor's new results and unsigned notes; what was seen is not repeated", () => {
    const n = (orderId: string, isNew: boolean) => ({ orderId, orderNumber: "L-1", at: "2026-12-29T07:00:00Z", flag: "abnormal" as const, allDone: true, patientName: "Testa Fictive", isNew });
    expect(resultItems([n("a", true), n("b", false)], TZ).map((i) => i.to)).toEqual(["/lab/orders/a/report"]);
    expect(noteItems([{ noteId: "n", visitId: "v", day: "2026-12-28", familyName: "TESTA", givenNames: "Fictive" }], TODAY)[0])
      .toMatchObject({ name: "Testa Fictive", daysLate: 1, to: "/visits/v/notes" });
  });
  it("urgent patients, only while they wait", () => {
    const v = (id: string, stage: string, priority: string) => ({ id, stage, priority, checkedInAt: "2026-12-29T07:00:00Z", patient: patient(1) }) as unknown as Parameters<typeof urgentItems>[0][number];
    expect(urgentItems([v("a", "waiting", "urgent"), v("b", "waiting", "normal"), v("c", "done", "urgent")], TZ).map((i) => i.to)).toEqual(["/today/tickets/a"]);
  });
});

it("a doctor's own patients: waiting for them or for no one yet, with them, seen by them", () => {
  const v = (stage: string, assigned: string | null, withId: string | null = null) =>
    ({ id: "v", stage, assigned: assigned ? { membershipId: assigned, name: "" } : null, withMembershipId: withId }) as Parameters<typeof isMine>[0];
  expect([isMine(v("waiting", "me"), "me", null), isMine(v("waiting", null), "me", null), isMine(v("waiting", "other"), "me", null)]).toEqual([true, true, false]);
  expect([isMine(v("with_doctor", null, "me"), "me", null), isMine(v("with_doctor", "me", "other"), "me", null)]).toEqual([true, false]);
  expect([isMine(v("done", null), "me", ["v"]), isMine(v("done", "me"), "me", []), isMine(v("done", "me"), "me", null)]).toEqual([true, false, true]);
});
