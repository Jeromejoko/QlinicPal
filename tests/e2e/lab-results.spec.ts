import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Group 13: samples, labels, sample rejection, result entry and flags (06.06-06.08, 06.10). Synthetic data only.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "lab.catalog.manage",
  "patient.read_basic"];

function seed(state: MockState) {
  state.hasClinic = true;
  state.permissions = LAB;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1980-03-01", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 4, visit_type: "lab_only", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: null, row_version: 2, with_name: null,
    department_id: null, assigned_membership_id: null });
  const def = (id: string, name: string, sample: string, parameters: Record<string, unknown>[]) => ({ id, name, code: null,
    section: "haematology", sample_type: sample, turnaround_hours: 2, service_id: null, archived: false, row_version: 1, parameters });
  state.labTests = [
    def("lt-nfs", "NFS", "blood", [
      { key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1,
        ranges: [{ sex: "female", age_from_days: 6570, age_to_days: null, low: 12, high: 16, critical_low: 7, critical_high: 20 }] },
      { key: "gb", name: "Globules blancs", kind: "number", unit: "10³/µL", decimals: 1,
        ranges: [{ sex: "any", age_from_days: 0, age_to_days: null, low: 4, high: 10, critical_low: null, critical_high: null }] }]),
    def("lt-ge", "Goutte épaisse", "blood", [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }]),
    def("lt-ecbu", "ECBU", "urine", [{ key: "aspect", name: "Aspect", kind: "text" }]),
  ];
  const item = (n: number, id: string, name: string) => ({ id: `li-${n}`, test_id: id, test_name: name, note: null, status: "requested",
    price_minor: null, billing: "no_price", cancel_reason: null, row_version: 1, specimen_id: null, specimen_number: null,
    result_flag: null, result_version: 0 });
  state.labOrders = [{ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "external", urgent: false,
    clinical_info: "Fatigue", prescriber: "Dr Kamga", requested_by_me: false, created_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 1,
    items: [item(1, "lt-nfs", "NFS"), item(2, "lt-ge", "Goutte épaisse"), item(3, "lt-ecbu", "ECBU")] }];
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

test("the lab takes samples, prints labels, enters a critical result, corrects it and rejects a sample", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Laboratoire", exact: true }).click();
  // The lab board card: its main button opens the request at Take sample.
  await page.getByTestId("lab-order").filter({ hasText: "KIN-LAB-2026-000001" }).getByTestId("card-main").click();
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène", level: 1 })).toBeVisible();
  await expect(page.getByTestId("lab-order-number")).toHaveText("KIN-LAB-2026-000001");
  expect(state.access.map((a) => a.action)).toContain("patient.lab_open");

  // One sample per sample type: blood (NFS + smear) and urine.
  const collect = page.getByRole("form", { name: "Prélèvements à faire" });
  await expect(collect.getByRole("checkbox")).toHaveCount(3);
  await collect.getByRole("button", { name: "Prélèvement fait (3 examen(s))" }).click();
  const samples = page.getByTestId("lab-specimen");
  await expect(samples).toHaveCount(2);
  await expect(samples.first()).toContainText("KIN-S-2026-000001 · Sang · NFS, Goutte épaisse");
  await expect(samples.last()).toContainText("KIN-S-2026-000002 · Urines · ECBU");
  await expect(page.getByRole("form", { name: "Prélèvements à faire" })).toHaveCount(0);
  await expect(page.getByTestId("lab-labels")).toContainText("KIN-S-2026-000001");
  await expect(page.getByTestId("lab-labels")).toContainText("ESP-000001");
  await expect(page.getByRole("button", { name: "Imprimer les étiquettes" })).toBeVisible();

  // A critical haemoglobin, typed with a French comma.
  const nfs = page.getByRole("form", { name: "Résultat de NFS" });
  await nfs.getByLabel("Hémoglobine (g/dL)").fill("6,2");
  await nfs.getByRole("button", { name: "Saisir le résultat" }).click();
  await expect(nfs.getByRole("alert")).toContainText("Remplissez chaque valeur");
  await nfs.getByLabel("Globules blancs (10³/µL)").fill("12");
  await nfs.getByRole("button", { name: "Saisir le résultat" }).click();
  expect(state.rpcCalls.filter((c) => c.name === "enter_lab_result").at(-1)!.body).toMatchObject({ p_values: { hb: 6.2, gb: 12 } });
  const block = page.getByRole("article", { name: "NFS" });
  await expect(block.getByRole("row", { name: /Hémoglobine/ })).toContainText("6,2 g/dL");
  await expect(block.getByRole("row", { name: /Hémoglobine/ })).toContainText("Critique bas");
  await expect(block.getByRole("row", { name: /Globules blancs/ })).toContainText("Élevé");
  await expect(block).toContainText("Critique");
  await expect(page.getByRole("alert").filter({ hasText: "Résultat critique" })).toBeVisible();

  // Corrected: a new version.
  await block.getByRole("button", { name: "Corriger" }).click();
  await expect(block.getByLabel("Hémoglobine (g/dL)")).toHaveValue("6,2");
  await block.getByLabel("Hémoglobine (g/dL)").fill("11,5");
  await block.getByRole("button", { name: "Saisir le résultat" }).click();
  await expect(block.getByRole("row", { name: /Hémoglobine/ })).toContainText("Bas");
  await expect(block).toContainText("version 2");
  await expect(page.getByText("Résultat critique")).toHaveCount(0);

  // The smear: a choice.
  const ge = page.getByRole("form", { name: "Résultat de Goutte épaisse" });
  await ge.getByLabel("Résultat").selectOption("Positif");
  await ge.getByRole("button", { name: "Saisir le résultat" }).click();
  await expect(page.getByRole("article", { name: "Goutte épaisse" })).toContainText("Anormal");

  // The blood sample has results: it cannot be rejected; the urine one can, and its test is to take again.
  await expect(page.getByRole("button", { name: "Rejeter l'échantillon KIN-S-2026-000001" })).toHaveCount(0);
  await page.getByRole("button", { name: "Rejeter l'échantillon KIN-S-2026-000002" }).click();
  const reject = page.getByRole("form", { name: "Rejeter l'échantillon KIN-S-2026-000002" });
  await reject.getByRole("button", { name: "Rejeter l'échantillon" }).click();
  await expect(reject.getByRole("alert")).toHaveText("Indiquez pourquoi l'échantillon est rejeté.");
  await reject.getByLabel("Pourquoi l'échantillon est-il inutilisable ?").fill("Flacon qui fuit");
  await reject.getByRole("button", { name: "Rejeter l'échantillon" }).click();
  await expect(page.getByTestId("lab-specimen").last()).toContainText("Rejeté : Flacon qui fuit");
  await expect(page.getByRole("form", { name: "Prélèvements à faire" }).getByRole("checkbox")).toHaveCount(1);
  await expect(page.getByTestId("lab-labels")).not.toContainText("KIN-S-2026-000002");

  // Back on the lab board the card shows the worst flag, and lists its tests.
  await page.getByRole("link", { name: "← Liste de travail" }).click();
  const order = page.getByTestId("lab-order");
  await expect(order).toContainText("Anormal");
  await expect(order).toContainText("ECBU");
});
