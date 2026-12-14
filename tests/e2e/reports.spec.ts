import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 22: reports and date-range filters (09.06-09.13). Counts and amounts only, synthetic data only.
const OWNER = ["clinic.settings.manage", "staff.manage", "reports.operational.read", "finance.reports.read", "stock.read"];
const LAB = ["reports.operational.read", "lab.worklist.read", "lab.result.enter", "stock.read"];

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function owner() {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = OWNER;
  const today = iso(new Date());
  state.reports = {
    // This period, then the period before it (same length), for the change on each tile.
    report_patients: (b: Record<string, unknown>) => b.p_to === today
      ? { grain: "day", lapsed_after_months: state.lapsedAfterMonths ?? 6, totals: { seen: 12, new: 5, returning: 7, lapsed: 30 },
        rows: [{ period: today, new: 5, returning: 7 }],
        by_sex: [{ key: "female", patients: 7 }, { key: "male", patients: 5 }], by_age: [{ key: "25_44", patients: 12 }],
        by_town: [{ key: "douala", patients: 9 }, { key: null, patients: 3 }] }
      : { grain: "day", lapsed_after_months: 6, totals: { seen: 10, new: 5, returning: 5, lapsed: 0 }, rows: [], by_sex: [], by_age: [],
        by_town: [] },
    report_patient_volume: { grain: "day", totals: { visits: 14, patients: 12, new_patients: 5, urgent: 2, cancelled: 1 },
      rows: [{ period: iso(new Date()), visits: 14, new_patients: 5, urgent: 2, cancelled: 1 }],
      by_type: [{ key: "consultation", visits: 10 }, { key: "lab_only", visits: 4 }],
      by_sex: [{ key: "female", visits: 8 }, { key: "male", visits: 6 }],
      by_age: [{ key: "0_4", visits: 3 }, { key: "25_44", visits: 11 }],
      by_department: [{ name: "Pédiatrie", visits: 3 }, { name: null, visits: 11 }] },
    report_consultations: { scope: "all", totals: { consultations: 9, visits_ended: 8 },
      clinicians: [{ name: "Dr Daniel", consultations: 6, patients: 6, wait_minutes: 25 }],
      outcomes: [{ key: "home", visits: 7 }, { key: "referred", visits: 1 }],
      diagnoses: [{ code: "B54", label: "Paludisme", count: 4 }] },
    report_revenue: { currency: "XAF", totals: { invoices: 6, billed_minor: 42000, discounts_minor: 2000, paid_minor: 30000 },
      by_service: [{ name: "Consultation générale", category: "consultation", quantity: 6, amount_minor: 30000 }],
      by_category: [{ category: "consultation", amount_minor: 30000 }],
      by_department: [{ name: null, amount_minor: 42000, invoices: 6 }] },
    report_expenses: { currency: "XAF", totals: { committed_minor: 8000, paid_minor: 5000, pending_minor: 3000, count: 2 },
      by_category: [{ name: "Loyer", count: 1, amount_minor: 5000 }], by_month: [], by_status: [] },
    cash_flow: (b: Record<string, unknown>) => ({ currency: "XAF", grain: "day", rows: b.p_to === today
      ? [{ period: today, in_minor: 30000, out_minor: 5000, net_minor: 25000, running_minor: 25000,
        methods: { cash: { in_minor: 20000, out_minor: 5000 }, mobile_money: { in_minor: 10000, out_minor: 0 } } }]
      : [{ period: "2020-01-01", in_minor: 20000, out_minor: 0, net_minor: 20000, running_minor: 20000, methods: {} }] }),
    report_inventory: { currency: "XAF", totals: { received_value_minor: 10000 },
      items: [{ name: "Paracétamol 500 mg", unit: "boîte", category: "Médicaments", opening: 10, received: 50, used: 8, returned: 2,
        other_out: 0, transfers: 0, corrections: -1, closing: 49, received_value_minor: 10000 }] },
  };
  return state;
}

test("the owner reads patient volume, consultations, revenue and stock for a chosen period", async ({ page }) => {
  const state = owner();
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Rapports", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Rapports" })).toBeVisible();

  // Backlog task 21: three groups; Patients first, with the change against the period before.
  const groups = page.getByRole("navigation", { name: "Groupe de rapports" });
  await expect(groups.getByRole("button")).toHaveText(["Patients", "Argent", "Clinique"]);
  const tiles = page.getByTestId("patients-totals");
  await expect(tiles).toContainText("Patients vus12▲ 20 % par rapport à la période précédente");
  await expect(tiles).toContainText("Nouveaux patients5Comme la période précédente");
  await expect(tiles).toContainText("Perdus de vue (6 mois et plus sans visite)30Rien sur la période précédente");
  await expect(page.getByTestId("patients-chart")).toBeVisible();
  await expect(page.getByTestId("patients-town")).toContainText("douala9");
  await expect(page.getByTestId("patients-town")).toContainText("Ville non renseignée3");
  // The owner sets when a patient counts as lapsed.
  await page.getByLabel("Un patient est perdu de vue après").selectOption("12");
  await expect(tiles).toContainText("Perdus de vue (12 mois et plus sans visite)");
  expect(state.rpcCalls.find((c) => c.name === "set_lapsed_after_months")?.body).toMatchObject({ p_months: 12 });

  // Patient volume, this month by default: a chart instead of the old per-day table.
  await page.getByRole("button", { name: "Fréquentation" }).click();
  await expect(page.getByTestId("volume-totals")).toContainText("Visites14");
  await expect(page.getByTestId("volume-chart")).toBeVisible();
  await expect(page.getByTestId("volume-rows")).toHaveCount(0);
  // "Patients seen" and "New registrations", so 10 registered and 6 seen no longer reads like a bug (backlog task 7).
  await expect(page.getByTestId("volume-totals")).toContainText("Patients vus");
  await expect(page.getByTestId("volume-totals")).toContainText("Nouvelles inscriptions");
  await expect(page.getByTestId("volume-age")).toContainText("Moins de 5 ans3");
  await expect(page.getByTestId("volume-department")).toContainText("Sans service11");
  const month = new Date();
  const first = state.rpcCalls.find((c) => c.name === "report_patient_volume");
  expect(first?.body).toMatchObject({ p_from: iso(new Date(month.getFullYear(), month.getMonth(), 1)), p_to: iso(month), p_facility_id: null });

  // A quick period, then a period that is too long.
  await page.getByRole("button", { name: "Le mois dernier" }).click();
  // The chosen period and, for the change, the one before it.
  await expect.poll(() => state.rpcCalls.some((c) => c.name === "report_patient_volume"
    && c.body.p_to === iso(new Date(month.getFullYear(), month.getMonth(), 0)))).toBe(true);
  await page.getByLabel("Du").fill("2020-01-01");
  await expect(page.getByRole("alert")).toHaveText("Choisissez une période d'un an au plus.");
  await page.getByRole("button", { name: "Ce mois-ci" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);

  await groups.getByRole("button", { name: "Clinique" }).click();
  await expect(page.getByTestId("clinicians-chart")).toContainText("Dr Daniel");
  await expect(page.getByTestId("clinicians")).toContainText("Dr Daniel6625 min");
  await expect(page.getByTestId("diagnoses")).toContainText("B54Paludisme4");
  await expect(page.getByTestId("outcomes")).toContainText("Retour à domicile7");

  await groups.getByRole("button", { name: "Argent" }).click();
  await expect(page.getByTestId("money-totals")).toContainText("Encaissé30 000 FCFA▲ 50 %");
  await expect(page.getByTestId("money-totals")).toContainText("Dépenses payées5 000 FCFA");
  await expect(page.getByTestId("money-methods")).toContainText("Mobile money10 000 FCFA");
  await expect(page.getByTestId("money-chart")).toBeVisible();
  await page.getByRole("button", { name: "Recettes" }).click();
  await expect(page.getByTestId("revenue-totals")).toContainText("Facturé42 000 FCFA");
  await expect(page.getByTestId("revenue-services")).toContainText("Consultation générale");
  await expect(page).toHaveURL(/report=revenue/);

  await page.getByRole("button", { name: "Soldes dus" }).click();
  await expect(page.getByText("Soldes à ce jour.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("outstanding-receivables")).toContainText("0 FCFA");

  await groups.getByRole("button", { name: "Clinique" }).click();
  await page.getByRole("button", { name: "Stock" }).click();
  await expect(page.getByTestId("inventory-items")).toContainText("Paracétamol 500 mg");
  await expect(page.getByTestId("inventory-totals")).toContainText("Sous le niveau minimum0");
  await expect(page.getByTestId("inventory-items")).toContainText("−1");
});

test("the owner exports a report to Excel and prints another; each export is recorded first", async ({ page }) => {
  const state = owner();
  state.permissions = [...OWNER, "data.export"];
  await page.addInitScript(() => { (window as unknown as { printed: number }).printed = 0;
    window.print = () => { (window as unknown as { printed: number }).printed += 1; }; });
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Rapports", exact: true }).click();
  await page.getByRole("navigation", { name: "Groupe de rapports" }).getByRole("button", { name: "Argent" }).click();
  await page.getByRole("button", { name: "Recettes" }).click();
  await expect(page.getByTestId("revenue-totals")).toContainText("42 000 FCFA");

  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Excel" }).click()]);
  const month = new Date();
  expect(file.suggestedFilename()).toBe(`qlinicpal-revenue-${iso(new Date(month.getFullYear(), month.getMonth(), 1))}-${iso(month)}.xlsx`);
  const bytes = await readFile(await file.path());
  expect(bytes.subarray(0, 2).toString()).toBe("PK");
  const text = bytes.toString("utf8");
  expect(text).toContain("Consultation générale");
  expect(text).toContain("Clinique Espoir");
  expect(text).toContain("<v>42000</v>"); // francs, as a number
  expect(state.rpcCalls.find((c) => c.name === "record_report_export")?.body).toMatchObject({ p_report: "revenue", p_format: "xlsx",
    p_rows: 3, p_facility_id: null });

  await page.getByRole("navigation", { name: "Groupe de rapports" }).getByRole("button", { name: "Patients" }).click();
  await page.getByRole("button", { name: "Fréquentation" }).click();
  await expect(page.getByTestId("volume-totals")).toBeVisible();
  await page.getByRole("button", { name: "Imprimer ou PDF" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  expect(state.rpcCalls.filter((c) => c.name === "record_report_export").at(-1)?.body).toMatchObject({ p_report: "volume", p_format: "pdf" });
  // The printed page starts with the clinic, the report and the period.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("print-header")).toContainText("Clinique Espoir");
  await expect(page.getByTestId("print-header")).toContainText("Fréquentation");
  await expect(page.getByRole("button", { name: "Ce mois-ci" })).toBeHidden();
});

test("the lab sees only the laboratory report", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = LAB;
  state.reports = { report_laboratory: { totals: { requested: 20, validated: 17, cancelled: 1, open: 2, urgent: 3, abnormal: 5,
    turnaround_minutes: 95 }, tests: [{ name: "Goutte épaisse", section: "parasitology", requested: 12, validated: 11, cancelled: 0,
    abnormal: 4, turnaround_minutes: 60 }], sections: [{ section: "parasitology", requested: 12, validated: 11 }] } };
  await signIn(page, state);
  // Reports is in the menu for the owner and the clinic admin only; the lab's own report still opens by its address.
  await expect(page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Rapports", exact: true })).toHaveCount(0);
  await page.goto("/reports");
  await expect(page.getByTestId("lab-totals")).toContainText("Demandés20");
  await expect(page.getByTestId("lab-totals")).toContainText("Délai moyen de validation95 min");
  await expect(page.getByTestId("lab-tests")).toContainText("Goutte épaisseParasitologie12114060 min");
  await expect(page.getByRole("button", { name: "Fréquentation" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Groupe de rapports" })).toHaveCount(0);
  await expect(page.getByTestId("lab-chart")).toContainText("Parasitologie");
  // Exports need the export permission (the owner's).
  await expect(page.getByRole("button", { name: "Excel" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Imprimer ou PDF" })).toHaveCount(0);
  expect(state.rpcCalls.some((c) => c.name.startsWith("report_") && c.name !== "report_laboratory")).toBe(false);
});

test("people without reports have no Reports menu", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["cash_session.open", "invoice.read"];
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Rapports", exact: true })).toHaveCount(0);
  await page.goto("/reports");
  await expect(page).toHaveURL(/\/today$/);
});
