import { describe, expect, it } from "vitest";
import { homeFor, linkOf, MENU, readOnlyLists } from "@/features/shell/menu";
import { financeCount, NO_COUNTS, pageCount, stockCount, toMenuCounts } from "@/features/shell/menu-counts";

// The menu (docs/feature-specs/screen-standard-phase-5.md). The roles' permissions as in the database (docs/04).
const ROLES = {
  owner: "appointment.manage audit.read billing.adjustment.request cash_session.close cash_session.open cash_session.reconcile "
    + "clinic.settings.manage data.export discount.apply discount.approve expense.approve expense.create finance.reports.read "
    + "invoice.bill_later invoice.create invoice.read invoice.void lab.catalog.manage lab.price.manage medicine.price.manage "
    + "patient.create patient.documents.upload patient.import_bulk patient.merge patient.message patient.read patient.update "
    + "payment.record pharmacy.dispense price.manage procurement.manage queue.manage receipt.print refund.issue "
    + "report.government.manage reports.operational.read service.catalog.manage staff.manage stock.adjust.approve stock.adjust.request "
    + "stock.items.lab stock.items.medicine stock.movement.post stock.read visit.assign visit.checkin",
  clinic_admin: "appointment.manage audit.read clinic.settings.manage expense.create invoice.bill_later invoice.read lab.catalog.manage "
    + "medicine.price.manage patient.create patient.documents.upload patient.import_bulk patient.message patient.read patient.update "
    + "price.manage queue.manage report.government.manage reports.operational.read service.catalog.manage staff.manage stock.read "
    + "visit.assign visit.checkin",
  receptionist: "appointment.manage invoice.bill_later invoice.read patient.create patient.documents.upload patient.message "
    + "patient.read patient.update queue.manage reports.operational.read visit.assign visit.checkin",
  cashier: "billing.adjustment.request cash_session.close cash_session.open discount.apply expense.create invoice.bill_later "
    + "invoice.create invoice.read patient.read payment.record receipt.print",
  nurse: "appointment.manage clinical.amend clinical.read clinical.sign clinical.write lab.result.read patient.create "
    + "patient.documents.read patient.documents.upload patient.import_review patient.read patient.update queue.manage "
    + "stock.movement.post stock.read triage.record visit.assign visit.checkin",
  doctor: "appointment.manage certificate.issue clinical.amend clinical.read clinical.sign clinical.write lab.request "
    + "lab.result.confirm_abnormal lab.result.read patient.create patient.documents.read patient.documents.upload patient.import_review "
    + "patient.merge patient.read patient.record.export patient.update prescription.create queue.manage referral.create "
    + "reports.operational.read stock.read triage.record visit.assign visit.checkin visit.close_clinical",
  lab_technician: "lab.catalog.manage lab.result.enter lab.result.read lab.result.validate lab.specimen.manage lab.walk_in "
    + "lab.worklist.read patient.read_basic reports.operational.read stock.items.lab stock.movement.post",
  pharmacist: "medicine.price.manage pharmacy.dispense stock.items.medicine stock.movement.post",
  inventory_officer: "expense.create procurement.manage reports.operational.read stock.adjust.request stock.items.lab "
    + "stock.items.medicine stock.movement.post stock.read",
};
const of = (...roles: (keyof typeof ROLES)[]) => new Set(roles.flatMap((r) => ROLES[r].split(" ")));
const items = (p: Set<string>) => MENU.flatMap((g) => g.items).filter((i) => i.show(p)).map((i) => i.path);

describe("who sees what in the menu", () => {
  it("each role has its own pages", () => {
    expect(items(of("owner"))).toEqual(["/today", "/appointments", "/patients", "/lab", "/pharmacy", "/stock", "/finance", "/reports", "/settings"]);
    expect(items(of("clinic_admin"))).toEqual(["/today", "/appointments", "/patients", "/stock", "/finance", "/reports", "/settings"]);
    expect(items(of("receptionist"))).toEqual(["/today", "/appointments", "/patients"]);
    expect(items(of("cashier"))).toEqual(["/today", "/patients", "/finance"]);
    expect(items(of("nurse"))).toEqual(["/today", "/appointments", "/patients", "/stock"]);
    expect(items(of("doctor"))).toEqual(["/today", "/appointments", "/patients", "/stock"]);
    expect(items(of("lab_technician"))).toEqual(["/lab", "/stock", "/settings"]);
    expect(items(of("pharmacist"))).toEqual(["/pharmacy", "/stock"]);
    expect(items(of("inventory_officer"))).toEqual(["/stock", "/finance"]);
  });
  it("each person starts on the first page of their menu", () => {
    for (const r of ["owner", "clinic_admin", "receptionist", "cashier", "nurse", "doctor"] as const) expect(homeFor(of(r))).toBe("/today");
    expect(homeFor(of("lab_technician"))).toBe("/lab");
    expect(homeFor(of("pharmacist"))).toBe("/pharmacy");
    expect(homeFor(of("inventory_officer"))).toBe("/stock");
    // Two roles: the pages of both, and Today first. No role: Today, which says that there is nothing.
    expect(homeFor(of("pharmacist", "receptionist"))).toBe("/today");
    expect(homeFor(new Set())).toBe("/today");
  });
  it("09.15: Home comes first for a receptionist only; every other role and every pair of roles starts where it did", () => {
    const all = MENU.flatMap((g) => g.items).filter((i) => i.show(of("receptionist"), ["receptionist"])).map((i) => i.path);
    expect(all).toEqual(["/home", "/today", "/appointments", "/patients"]);
    expect(homeFor(of("receptionist"), ["receptionist"])).toBe("/home");
    for (const r of Object.keys(ROLES).filter((k) => k !== "receptionist") as (keyof typeof ROLES)[]) expect(homeFor(of(r), [r])).toBe(homeFor(of(r)));
    expect(homeFor(of("receptionist", "cashier"), ["receptionist", "cashier"])).toBe("/today");
    expect(homeFor(new Set(), [])).toBe("/today");
  });
  it("a menu link goes straight to the person's own page, without a second hop", () => {
    const link = (path: string, p: Set<string>) => linkOf(MENU.flatMap((g) => g.items).find((i) => i.path === path)!, p);
    expect(link("/lab", of("lab_technician"))).toBe("/lab");
    expect(link("/lab", new Set(["lab.price.manage"]))).toBe("/lab/catalog");
    expect(link("/settings", of("owner"))).toBe("/settings");
    expect(link("/settings", of("lab_technician"))).toBe("/settings/lab-tests");
    expect(link("/settings", new Set(["staff.manage"]))).toBe("/staff");
    expect(link("/finance", of("cashier"))).toBe("/finance/cash");
  });
  it("the lists a person may only read are under their name; whoever has Settings finds them there", () => {
    const lists = (p: Set<string>) => readOnlyLists(p).map((l) => l.path);
    expect(lists(of("receptionist"))).toEqual(["/settings/services", "/staff"]);
    expect(lists(of("cashier"))).toEqual(["/settings/services", "/staff"]);
    expect(lists(of("doctor"))).toEqual(["/settings/lab-tests", "/staff"]);
    expect(lists(of("pharmacist"))).toEqual(["/staff"]);
    for (const r of ["owner", "clinic_admin", "lab_technician"] as const) expect(lists(of(r))).toEqual([]);
  });
});

describe("the numbers in the menu", () => {
  it("Stock and Finance add up what their pages show", () => {
    const c = toMenuCounts({ approvals: { billing: 1, expenses: "2", supplier_bills: 3, cash_sessions: 4, stock_adjustments: 5, stock_counts: 6 },
      stock_low: 7, to_give: 8, my_to_close: 9 });
    expect(stockCount(c)).toBe(18);
    expect(financeCount(c)).toBe(10);
    const sum = (paths: string[]) => paths.reduce((a, p) => a + pageCount(c, p), 0);
    expect(sum(["/stock", "/stock/alerts", "/stock/adjustments", "/stock/counts"])).toBe(18);
    expect(sum(["/finance/invoices", "/finance/expenses", "/finance/suppliers", "/finance/sessions", "/finance/cash"])).toBe(10);
    expect(c).toMatchObject({ toGive: 8, myToClose: 9 });
  });
  it("what the server does not send counts as nothing", () => {
    expect(stockCount(NO_COUNTS) + financeCount(NO_COUNTS) + NO_COUNTS.toGive + NO_COUNTS.myToClose).toBe(0);
  });
});
