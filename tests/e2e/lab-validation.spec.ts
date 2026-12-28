import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 14: validation, report, results for doctors, revenue, D9 setting (06.11-06.14). Synthetic data only.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "lab.catalog.manage",
  "patient.read_basic", "clinical.read"];
const DOCTOR = ["patient.read", "queue.manage", "visit.assign", "triage.record", "clinical.read", "clinical.write", "clinical.sign",
  "clinical.amend", "visit.close_clinical", "lab.request", "lab.result.read"];
const OWNER = ["clinic.settings.manage", "staff.manage", "audit.read", "service.catalog.manage", "price.manage", "invoice.read",
  "lab.catalog.manage", "patient.read", "finance.reports.read"];

const HB_VALUES = [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", value: 6.2,
  range: { low: 12, high: 16, critical_low: 7, critical_high: null }, flag: "critical_low" }];
const GE_VALUES = [{ key: "result", name: "Résultat", kind: "choice", unit: null, value: "Positif", range: null, flag: "abnormal" }];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1980-03-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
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
    "li-1": [{ version: 1, values: HB_VALUES, flag: "critical", comment: "Contrôlé deux fois", entered_at: at, entered_by_name: "Luc Labo" }],
    "li-2": [{ version: 1, values: GE_VALUES, flag: "abnormal", comment: null, entered_at: at, entered_by_name: "Aline Mbarga" }],
  };
  const item = (n: number, test: string, name: string, extra: Record<string, unknown>) => ({ id: `li-${n}`, test_id: test, test_name: name,
    note: null, price_minor: 3000, billing: "paid", cancel_reason: null, specimen_id: "sp-1", specimen_number: "KIN-S-2026-000001",
    result_version: 1, ...extra }) as MockState["labOrders"][number]["items"][number];
  state.labOrders = [{ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "consultation", urgent: false,
    clinical_info: "Fatigue", prescriber: "Dr Daniel", requested_by_me: true, created_at: at, row_version: 3, items: [
      item(1, "lt-nfs", "NFS", { status: "validated", result_flag: "critical", validated_version: 1, validated_at: at,
        validated_by_name: "Léa Labo", row_version: 4 }),
      item(2, "lt-ge", "Goutte épaisse", { status: "resulted", result_flag: "abnormal", validated_version: 0, row_version: 3,
        price_minor: 2000, billing: "to_pay" }),
    ] }];
}

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("an abnormal result waits for a doctor, who confirms it; the report; correcting a confirmed result needs a reason", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  await signIn(page, state);
  await page.goto("/lab/orders/lo-1");
  const nfs = page.getByRole("article", { name: "NFS" });
  await expect(nfs).toContainText("Confirmé par Léa Labo");
  // UAT-46: the lab confirms normal results only; a positive smear waits for a doctor.
  const ge = page.getByRole("article", { name: "Goutte épaisse" });
  await expect(ge.getByTestId("lab-waiting-doctor")).toHaveText("Pas normal : un médecin confirme ce résultat.");
  await expect(ge.getByRole("button", { name: "Confirmer le résultat" })).toHaveCount(0);
  // The doctor confirms it.
  state.permissions = [...LAB, "lab.result.confirm_abnormal"];
  await page.reload();
  await ge.getByRole("button", { name: "Confirmer le résultat" }).click();
  await expect(ge).toContainText("Confirmé par Aline Mbarga");
  await expect(ge.getByRole("button", { name: "Confirmer le résultat" })).toHaveCount(0);
  expect(state.access.map((a) => a.action)).toContain("patient.lab_validate");

  // The report: both tests, values, flags in words.
  await page.getByRole("link", { name: "Compte rendu" }).click();
  const report = page.getByTestId("lab-report");
  await expect(report.getByRole("heading", { name: "Compte rendu d'analyses" })).toBeVisible();
  await expect(report).toContainText("NGO TESTA Hélène");
  await expect(report).toContainText("Demandé par Dr Daniel");
  await expect(report.getByTestId("report-test").first()).toContainText("6,2 g/dL");
  await expect(report.getByTestId("report-test").first()).toContainText("Critique bas");
  await expect(report.getByTestId("report-test").last()).toContainText("Positif");
  await expect(page.getByRole("button", { name: "Imprimer" })).toBeVisible();
  await page.getByRole("button", { name: "← Retour" }).click();

  // Correcting a validated result needs a reason; it is then to validate again.
  await nfs.getByRole("button", { name: "Corriger" }).click();
  await nfs.getByLabel("Hémoglobine (g/dL)").fill("12,4");
  await nfs.getByRole("button", { name: "Saisir le résultat" }).click();
  await expect(nfs.getByRole("alert")).toHaveText("Indiquez le motif de la correction (3 caractères au moins).");
  await nfs.getByLabel("Motif de la correction").fill("Mauvais tube analysé");
  await nfs.getByRole("button", { name: "Saisir le résultat" }).click();
  await expect(nfs).toContainText("Correction de la version confirmée 1 : à confirmer de nouveau.");
  await expect(nfs).toContainText("Motif de la correction : Mauvais tube analysé");
  expect(state.rpcCalls.filter((c) => c.name === "enter_lab_result").at(-1)!.body).toMatchObject({
    p_values: { hb: 12.4 }, p_reason: "Mauvais tube analysé" });
});

test("with the second-technician setting, the person who entered a result does not validate it", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  state.org.lab_second_validation = true;
  // A normal result, so the lab confirms it (UAT-46).
  state.labOrders[0]!.items[1]!.result_flag = "normal";
  await signIn(page, state);
  await page.goto("/lab/orders/lo-1");
  const ge = page.getByRole("article", { name: "Goutte épaisse" });
  await expect(ge).toContainText("Vous avez saisi ce résultat : un autre technicien le confirme.");
  await expect(ge.getByRole("button", { name: "Confirmer le résultat" })).toHaveCount(0);
});

test("the doctor reads validated results on the consultation page and in the patient's record", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  await signIn(page, state);
  await page.goto("/visits/v-1/notes");
  const nfs = page.getByTestId("test-line").filter({ hasText: "NFS" });
  await expect(nfs).toContainText("Critique");
  await nfs.getByRole("button", { name: /^Voir le résultat/ }).click();
  const results = page.getByTestId("visit-lab-results");
  await expect(results).toContainText("6,2 g/dL");
  await expect(results).toContainText("Critique bas");
  await expect(results).toContainText("Contrôlé deux fois");
  await expect(results).not.toContainText("Positif"); // not validated yet
  await expect(page.getByTestId("test-line").filter({ hasText: "Goutte épaisse" })).toContainText("Anormal");

  await page.goto("/patients/p-1");
  // UX restructure PR 7: results are in the Lab tab.
  await page.getByRole("navigation", { name: "Dossier du patient" }).getByRole("link", { name: "Laboratoire" }).click();
  await expect(page).toHaveURL(/\?tab=lab$/);
  const record = page.getByTestId("patient-lab-results");
  await expect(record.getByRole("heading", { name: "Résultats de laboratoire" })).toBeVisible();
  expect(state.rpcCalls.some((c) => c.name === "list_patient_lab_results")).toBe(false); // only on demand
  await record.getByRole("button", { name: "Afficher les résultats" }).click();
  await expect(record).toContainText("KIN-LAB-2026-000001");
  await expect(record).toContainText("6,2 g/dL");
  await record.getByRole("link", { name: "Compte rendu" }).click();
  await expect(page.getByTestId("lab-report")).toContainText("En attente : Goutte épaisse");
});

test("the owner sees lab revenue and turns on the second-technician setting", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  // Lab revenue is in Finance → Revenue (UX restructure PR 3); the owner has no worklist, so no Laboratory menu.
  await expect(page.getByRole("link", { name: "Laboratoire", exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Finances", exact: true }).click();
  await page.getByRole("navigation", { name: "Finances" }).getByRole("link", { name: "Recettes" }).click();
  await page.getByRole("link", { name: "Recettes du laboratoire" }).click();
  await expect(page).toHaveURL(/\/finance\/lab-revenue$/);
  const table = page.getByTestId("lab-revenue");
  await expect(table.getByRole("row", { name: /NFS/ })).toContainText("3 000 FCFA");
  await expect(table.getByRole("row", { name: /Goutte épaisse/ })).toContainText("2 000 FCFA");
  await expect(table.getByRole("row", { name: /Total/ })).toContainText("5 000 FCFA");
  await expect(table.getByRole("row", { name: /NFS/ })).toContainText("1,5 h");

  await page.goto("/settings");
  const section = page.locator("form").filter({ has: page.getByLabel("Un second technicien valide les résultats") });
  await section.getByLabel("Un second technicien valide les résultats").check();
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Modifications enregistrées.")).toBeVisible();
  expect(state.org.lab_second_validation).toBe(true);
});

test("backlog task 15: the lab records extra reagent use for a failed test", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  state.labReagents = { "lt-ge": [{ item_id: "it-slide", item_name: "Lames porte-objet", unit: "lame", quantity: 1 },
    { item_id: "it-giemsa", item_name: "Colorant Giemsa", unit: "mL", quantity: 2 }] };
  await signIn(page, state);
  await page.goto("/lab/orders/lo-1");
  // NFS says nothing about its reagents: the server refuses, with a way out.
  await page.getByRole("button", { name: "Noter une utilisation en plus · NFS" }).click();
  const nfs = page.getByRole("form", { name: "Réactifs utilisés à nouveau pour NFS" });
  await nfs.getByRole("button", { name: "Noter l'utilisation" }).click();
  await expect(nfs.getByRole("alert")).toContainText("indiquez-le dans Stock → Réactifs");
  await nfs.getByRole("button", { name: "Annuler" }).click();

  await page.getByRole("button", { name: "Noter une utilisation en plus · Goutte épaisse" }).click();
  const form = page.getByRole("form", { name: "Réactifs utilisés à nouveau pour Goutte épaisse" });
  await form.getByLabel("Pourquoi").selectOption("Test raté");
  await form.getByLabel("Note (facultatif)").fill("Lame cassée");
  await form.getByRole("button", { name: "Noter l'utilisation" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Noté" })).toContainText("Lames porte-objet × 1 lame · Colorant Giemsa × 2 mL");
  expect(state.rpcCalls.filter((c) => c.name === "record_lab_extra_use").at(-1)!.body).toMatchObject({ p_item_id: "li-2", p_reason: "failed",
    p_note: "Lame cassée" });
});
