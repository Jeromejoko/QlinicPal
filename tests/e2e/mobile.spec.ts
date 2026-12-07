import { expect, test } from "@playwright/test";
import { freshState, mockSupabase } from "./mock-supabase";

/*
 * 10.08: phones and tablets. Every screen of the app is opened at a small phone size (360 × 740) and a tablet size
 * (768 × 1024) by someone holding every permission, and checked for two things:
 * - nothing makes the page wider than the screen (wide tables scroll sideways inside their own box);
 * - every button, link and field can be tapped: at least 24 × 24 px (WCAG 2.2, 2.5.8). Links inside a sentence are
 *   exempt, as the rule allows; a radio or checkbox counts with its label, which is what a finger presses.
 * Synthetic data only.
 */
const ALL = ["appointment.manage", "audit.read", "billing.adjustment.request", "cash_session.close", "cash_session.open",
  "cash_session.reconcile", "certificate.issue", "clinic.settings.manage", "clinical.amend", "clinical.read", "clinical.sign",
  "clinical.write", "data.export", "discount.apply", "discount.approve", "expense.approve", "expense.create",
  "finance.reports.read", "invoice.create", "invoice.read", "invoice.void", "lab.catalog.manage", "lab.request",
  "lab.result.enter", "lab.result.read", "lab.result.validate", "lab.specimen.manage", "lab.worklist.read", "patient.create",
  "patient.documents.read", "patient.documents.upload", "patient.merge", "patient.read", "patient.read_basic",
  "patient.update", "payment.record", "prescription.create", "price.manage", "procurement.manage", "queue.manage",
  "receipt.print", "referral.create", "refund.issue", "reports.operational.read", "service.catalog.manage", "staff.manage",
  "stock.adjust.approve", "stock.adjust.request", "stock.movement.post", "stock.read", "triage.record", "visit.assign",
  "visit.checkin", "visit.close_clinical"];

const ROUTES = ["/dashboard", "/patients", "/patients/new", "/patients/duplicates", "/visits", "/chronic", "/lab",
  "/lab/revenue", "/lab/tests", "/lab/tests/new", "/appointments", "/appointments/book", "/billing", "/billing/services",
  "/finance", "/finance/cash", "/finance/sessions", "/finance/discrepancies", "/finance/expenses",
  "/finance/expenses/categories", "/finance/transactions", "/finance/suppliers", "/finance/reports", "/stock",
  "/stock/move", "/stock/movements", "/stock/adjustments", "/stock/counts", "/stock/consumption", "/stock/reagents",
  "/stock/alerts", "/stock/orders", "/stock/value", "/stock/setup", "/reports", "/staff", "/settings",
  "/settings/departments"];

const SIZES = [["phone", { width: 360, height: 740 }], ["tablet", { width: 768, height: 1024 }]] as const;

for (const [name, size] of SIZES) {
  test(`every screen fits a ${name} and can be tapped (${size.width} × ${size.height})`, async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize(size);
    const state = freshState();
    state.hasClinic = true;
    state.permissions = ALL;
    // A catalogue with an item and a location, so the stock tables (with their hidden column labels) are shown.
    state.stockSetup = {
      categories: [{ id: "scat-1", name: "Médicaments", archived: false, row_version: 1 }],
      items: [{ id: "item-1", name: "Paracétamol 500 mg", code: "PARA500", unit: "boîte", category_id: "scat-1",
        category_name: "Médicaments", tracks_batches: true, min_level: 10, archived: false, row_version: 1 }],
      locations: [{ id: "loc-1", facility_id: "f-1", site_name: "Clinique Espoir", name: "Magasin central", kind: "store",
        department_id: null, department_name: null, archived: false, row_version: 1 }],
      departments: [{ id: "d-1", facility_id: "f-1", name: "Soins infirmiers" }],
      suppliers: [{ id: "sup-1", name: "Pharma Distribution SARL" }],
    };
    await mockSupabase(page, state);
    await page.goto("/sign-in");
    await page.getByLabel("Adresse e-mail").fill("aline@example.test");
    await page.getByLabel("Mot de passe").fill("correct-horse");
    await page.getByRole("button", { name: "Se connecter" }).click();
    await expect(page.getByRole("heading", { name: "Tableau de bord" })).toBeVisible();

    const problems: string[] = [];
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.locator("main h1").first()).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Chargement" })).toHaveCount(0);
      const found = await page.evaluate(() => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        const wider = document.documentElement.scrollWidth - vw;
        if (wider > 0) out.push(`page is ${wider}px wider than the screen`);
        const describe = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 30)}"`;
        for (const el of document.querySelectorAll("main button, main a[href], main input, main select, main textarea")) {
          const style = getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none") continue;
          // A link inside a sentence is exempt (WCAG 2.5.8, "inline").
          if (style.display === "inline") continue;
          let box = el.getBoundingClientRect();
          if (box.width === 0 && box.height === 0) continue;
          // A radio, checkbox or hidden file field is pressed through its label.
          const labels = (el as HTMLInputElement).labels;
          if (labels && labels.length > 0 && ["radio", "checkbox", "file"].includes((el as HTMLInputElement).type)) {
            box = labels[0]!.getBoundingClientRect();
          }
          if (box.width < 24 || box.height < 24) out.push(`${describe(el)} is ${Math.round(box.width)} × ${Math.round(box.height)} px`);
        }
        return out;
      });
      problems.push(...found.map((p) => `${route}: ${p}`));
    }
    expect(problems).toEqual([]);
  });
}
