import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 3, part B (docs/feature-specs/uat-batch3-printed-documents.md): the printed lab report. Synthetic data only.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "patient.read_basic",
  "clinical.read"];

function seed(state: MockState, language: "fr" | "en" | null) {
  state.hasClinic = true;
  state.permissions = LAB;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1980-03-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [], preferred_language: language } as MockState["patients"][number]];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3,
    with_name: "Aline Mbarga", department_id: null, assigned_membership_id: null });
  const def = (id: string, name: string, parameters: Record<string, unknown>[]) => ({ id, name, code: null, section: "haematology",
    sample_type: "blood", turnaround_hours: 2, service_id: null, archived: false, row_version: 1, parameters });
  state.labTests = [
    def("lt-nfs", "NFS", [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1,
      ranges: [{ sex: "any", low: 12, high: 16, critical_low: 7, critical_high: null }] }]),
    def("lt-ge", "Goutte épaisse", [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }]),
  ];
  const at = new Date(CLINIC_MORNING_MS).toISOString();
  state.labSpecimens = [{ id: "sp-1", order_id: "lo-1", specimen_number: "KIN-S-2026-000001", sample_type: "blood",
    item_ids: ["li-1", "li-2"], collected_at: at, collected_by_name: "Luc Labo", rejected_at: null, reject_reason: null, row_version: 1 }];
  state.labResults = {
    "li-1": [{ version: 1, values: [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", value: 13.1,
      range: { low: 12, high: 16, critical_low: 7, critical_high: null }, flag: "normal" }], flag: "normal", comment: null, entered_at: at,
      entered_by_name: "Luc Labo" }],
    "li-2": [{ version: 1, values: [{ key: "result", name: "Résultat", kind: "choice", unit: null, value: "Négatif", range: null, flag: "normal" }],
      flag: "normal", comment: null, entered_at: at, entered_by_name: "Luc Labo" }],
  };
  const item = (n: number, test: string, name: string) => ({ id: `li-${n}`, test_id: test, test_name: name, note: null, price_minor: 3000,
    billing: "paid", cancel_reason: null, specimen_id: "sp-1", specimen_number: "KIN-S-2026-000001", result_version: 1, status: "validated",
    result_flag: "normal", validated_version: 1, validated_at: at, validated_by_name: "Léa Labo", row_version: 4 }) as MockState["labOrders"][number]["items"][number];
  // The clinical information holds the diagnosis: it never goes on the paper.
  state.labOrders = [{ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "consultation", urgent: false,
    clinical_info: "B50 Paludisme fictif", prescriber: "Dr Daniel", requested_by_me: false, created_at: at, row_version: 3,
    items: [item(1, "lt-nfs", "NFS"), item(2, "lt-ge", "Goutte épaisse")] }];
}

async function signIn(page: Page, state: MockState) {
  await page.addInitScript(() => { window.print = () => undefined; });
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("UAT-53 / UAT-54: the report in the patient's language, with the clinic's logo, normal values, signature and no diagnosis", async ({ page }) => {
  const state = freshState();
  seed(state, "en");
  state.org.logo_path = "org/demo/branding/logo.png";
  await signIn(page, state);
  await page.goto("/lab/orders/lo-1/report");
  const report = page.getByTestId("lab-report");
  // The screen is in French; the paper is in English, the patient's language, labels and dates included.
  await expect(page.getByRole("button", { name: "Imprimer" })).toBeVisible();
  await expect(report.getByRole("heading", { name: "Laboratory report" })).toBeVisible();
  await expect(report).toHaveAttribute("lang", "en");
  await expect(report).not.toContainText("Compte rendu");
  // UAT-54: the clinic's logo and name at the top, never QlinicPal's.
  await expect(report.getByTestId("letterhead-logo")).toBeVisible();
  await expect(report.getByTestId("letterhead")).toContainText(state.org.name);
  await expect(report.getByTestId("letterhead")).not.toContainText("QlinicPal");
  // The patient: name large, number on its own line.
  await expect(report.getByTestId("report-patient-name")).toHaveText("NGO TESTA Hélène");
  await expect(report.getByTestId("report-patient-number")).toHaveText("Patient no. ESP-000001");
  // Normal values and unit on every line that has them, the smear's normal answer included.
  await expect(report.getByTestId("report-test").first()).toContainText("12 – 16 g/dL");
  await expect(report.getByTestId("report-test").last()).toContainText("Négatif");
  await expect(report.getByTestId("report-test").last().getByRole("row").last().getByRole("cell").nth(2)).toHaveText("Négatif");
  // A place to sign and stamp; no diagnosis.
  await expect(report.getByTestId("report-signature")).toContainText("Signature of the lab in charge");
  await expect(report.getByTestId("report-signature")).toContainText("Laboratory stamp");
  await expect(report).not.toContainText("Paludisme");
});

test("UAT-53 / UAT-54: without a language the clinic's is used; without a logo the clinic's name fills the space", async ({ page }) => {
  const state = freshState();
  seed(state, null);
  await signIn(page, state);
  await page.goto("/lab/orders/lo-1/report");
  const report = page.getByTestId("lab-report");
  await expect(report.getByRole("heading", { name: "Compte rendu d'analyses" })).toBeVisible();
  await expect(report.getByTestId("report-patient-number")).toHaveText("N° patient ESP-000001");
  await expect(report.getByTestId("letterhead-logo")).toHaveCount(0);
  await expect(report.getByTestId("letterhead-name")).toHaveClass(/text-2xl/);
  await expect(report.getByTestId("report-signature")).toContainText("Cachet du laboratoire");
});

test("UAT-53: a short report prints on one A4 page", async ({ page }) => {
  const state = freshState();
  seed(state, "fr");
  state.org.logo_path = "org/demo/branding/logo.png";
  await signIn(page, state);
  await page.goto("/lab/orders/lo-1/report");
  await expect(page.getByTestId("letterhead-logo")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  const pdf = (await page.pdf({ format: "A4", preferCSSPageSize: true })).toString("latin1");
  expect(pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).toHaveLength(1);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
});
