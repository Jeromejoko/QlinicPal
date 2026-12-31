// Every permission and every screen with a fixed address, for the tests that walk through the whole app
// (mobile.spec.ts, security-headers.spec.ts). Synthetic data only.
export const ALL = ["appointment.manage", "audit.read", "billing.adjustment.request", "cash_session.close", "cash_session.open",
  "cash_session.reconcile", "certificate.issue", "clinic.settings.manage", "clinical.amend", "clinical.read", "clinical.sign",
  "clinical.write", "data.export", "discount.apply", "discount.approve", "expense.approve", "expense.create",
  "finance.reports.read", "invoice.create", "invoice.read", "invoice.void", "lab.catalog.manage", "lab.request",
  "lab.result.enter", "lab.result.read", "lab.result.validate", "lab.specimen.manage", "lab.worklist.read", "patient.create",
  "patient.documents.read", "patient.documents.upload", "patient.merge", "patient.read", "patient.read_basic",
  "patient.update", "payment.record", "prescription.create", "price.manage", "procurement.manage", "queue.manage",
  "receipt.print", "referral.create", "refund.issue", "report.government.manage", "reports.operational.read", "service.catalog.manage", "staff.manage",
  "stock.adjust.approve", "stock.adjust.request", "stock.movement.post", "stock.read", "triage.record", "visit.assign",
  "visit.checkin", "visit.close_clinical"];

export const ROUTES = ["/home", "/today", "/patients", "/patients/new", "/patients/duplicates", "/today?view=backlog", "/patients/chronic", "/lab", "/lab?view=backlog",
  "/finance/lab-revenue", "/settings/lab-tests", "/settings/lab-tests/new", "/appointments", "/appointments/book", "/finance/invoices", "/settings/services",
  "/finance", "/finance/cash", "/finance/sessions", "/finance/discrepancies", "/finance/expenses", "/finance/expenses/new",
  "/finance/expenses/categories", "/finance/transactions", "/finance/suppliers", "/finance/reports", "/pharmacy", "/stock",
  "/stock/move", "/stock/movements", "/stock/adjustments", "/stock/counts", "/stock/consumption", "/stock/reagents",
  "/stock/alerts", "/stock/orders", "/stock/value", "/stock/setup", "/reports", "/staff", "/staff/roles", "/settings",
  "/settings/departments", "/settings/government", "/reports/government"];

/** A catalogue with an item and a location, so the stock tables (with their hidden column labels) are shown. */
export const STOCK_SETUP = () => ({
  categories: [{ id: "scat-1", name: "Médicaments", archived: false, row_version: 1 }],
  items: [{ id: "item-1", name: "Paracétamol 500 mg", code: "PARA500", unit: "boîte", category_id: "scat-1",
    category_name: "Médicaments", tracks_batches: true, min_level: 10, archived: false, row_version: 1 }],
  locations: [{ id: "loc-1", facility_id: "f-1", site_name: "Clinique Espoir", name: "Magasin central", kind: "store",
    department_id: null, department_name: null, archived: false, row_version: 1 }],
  departments: [{ id: "d-1", facility_id: "f-1", name: "Soins infirmiers" }],
  suppliers: [{ id: "sup-1", name: "Pharma Distribution SARL" }],
});
