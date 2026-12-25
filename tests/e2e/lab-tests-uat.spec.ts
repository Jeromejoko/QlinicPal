import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";

// UAT batch 3, PR A (docs/feature-specs/uat-batch3-lab-tests.md): the lab test list. Synthetic data only.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "lab.catalog.manage",
  "lab.walk_in", "patient.read_basic"];

const price = (amount: number) => [{ amount_minor: amount, valid_from: new Date(2026, 0, 1).toISOString(), set_by: "Propriétaire" }];
function seed(state: MockState) {
  state.hasClinic = true;
  state.permissions = LAB;
  state.services = [
    { id: "svc-nfs", name: "Numération formule sanguine", code: null, category: "laboratory", archived: false, row_version: 1, prices: price(4000) },
    { id: "svc-ge", name: "Goutte épaisse", code: null, category: "laboratory", archived: false, row_version: 1, prices: price(2000) },
    { id: "svc-tdr", name: "TDR paludisme", code: null, category: "laboratory", archived: false, row_version: 1, prices: price(0) },
  ];
  const def = (id: string, name: string, service: string | null) => ({ id, name, code: null, section: "parasitology",
    sample_type: "blood", turnaround_hours: 2, service_id: service, archived: false, row_version: 1,
    parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] });
  state.labTests = [def("lt-ge", "Goutte épaisse", "svc-ge"), def("lt-tdr", "TDR paludisme", "svc-tdr"), def("lt-glu", "Glycémie", null)];
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("UAT-47 / UAT-48 / UAT-50: clear button names, a priced service with no test is flagged and gets its test", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  await page.goto("/lab/catalog");
  // UAT-47: ordering for a patient and adding to the list are two different buttons.
  await expect(page.getByRole("link", { name: "+ Nouvelle demande" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ajouter à la liste des examens" })).toBeVisible();
  // UAT-50: free (0) is a price; no price means it cannot be ordered.
  const rows = page.getByTestId("lab-test");
  await expect(rows.filter({ hasText: "TDR paludisme" })).toContainText("Gratuit");
  await expect(rows.filter({ hasText: "Glycémie" }).getByTestId("lab-test-not-orderable")).toBeVisible();

  // UAT-48: the blood count is on the price list but no test stands behind it.
  const unlinked = page.getByTestId("lab-unlinked");
  await expect(unlinked).toContainText("Numération formule sanguine");
  await expect(unlinked).toContainText("4 000 FCFA");
  await unlinked.getByRole("button", { name: "Ajouter Numération formule sanguine (NFS) depuis la liste de départ, avec ses mesures" }).click();
  expect(state.rpcCalls.find((c) => c.name === "create_lab_test")!.body.p_definition).toMatchObject({
    name: "Numération formule sanguine (NFS)", code: "NFS", service_id: "svc-nfs",
    parameters: [{ key: "hb", unit: "g/dL" }, { key: "wbc" }, { key: "platelets" }, { key: "hct" }, { key: "mcv" }],
  });
  await expect(page.getByTestId("lab-unlinked")).toHaveCount(0);
  await expect(rows.filter({ hasText: "Numération formule sanguine (NFS)" })).toContainText("4 000 FCFA");
});

test("UAT-55: the unit is picked from a list and the normal values convert with it", async ({ page }) => {
  const state = freshState();
  seed(state);
  state.labTests.push({ id: "lt-hb", name: "Hémoglobine", code: null, section: "haematology", sample_type: "blood", turnaround_hours: 2,
    service_id: null, archived: false, row_version: 1, parameters: [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL",
      decimals: 1, ranges: [{ sex: "any", age_from_days: 0, age_to_days: null, low: 12, high: 16, critical_low: 7, critical_high: null }] }] });
  state.labTests.push({ id: "lt-gly", name: "Glycémie à jeun", code: null, section: "biochemistry", sample_type: "blood", turnaround_hours: 1,
    service_id: null, archived: false, row_version: 1, parameters: [{ key: "glucose", name: "Glucose", kind: "number", unit: "mmol/L",
      decimals: 1, ranges: [{ sex: "any", age_from_days: 0, age_to_days: null, low: 3.9, high: 6.1, critical_low: null, critical_high: null }] }] });
  await signIn(page, state);
  await page.goto("/lab/catalog/lt-hb");
  const hb = page.getByRole("group", { name: "Hémoglobine" });
  await hb.getByLabel("Unité").selectOption("g/L");
  await expect(hb.getByTestId("lab-unit-note")).toContainText("converties de g/dL en g/L");
  await expect(hb.getByLabel("Normal min., plage 1")).toHaveValue("120");
  await expect(hb.getByLabel("Normal max., plage 1")).toHaveValue("160");
  await expect(hb.getByLabel("Critique sous, plage 1")).toHaveValue("70");
  // Moles to mass converts for glucose (its molar mass).
  await page.goto("/lab/catalog/lt-gly");
  const glu = page.getByRole("group", { name: "Glucose" });
  await glu.getByLabel("Unité").selectOption("mg/dL");
  await expect(glu.getByLabel("Normal min., plage 1")).toHaveValue("70.26");
  await expect(glu.getByLabel("Normal max., plage 1")).toHaveValue("109.9");
  // A unit that does not convert keeps the values and says so.
  await glu.getByLabel("Unité").selectOption("%");
  await expect(glu.getByTestId("lab-unit-note")).toContainText("ne se convertissent pas");
  await expect(glu.getByLabel("Normal max., plage 1")).toHaveValue("109.9");
});

test("UAT-51: the walk-in picker shows the most ordered tests, adds with one click, never twice, and ✕ removes", async ({ page }) => {
  const state = freshState();
  seed(state);
  await signIn(page, state);
  await page.goto("/lab/new");
  const form = page.getByRole("form", { name: "Nouvelle demande" });
  const options = form.getByTestId("walkin-options");
  await expect(form.getByText("Les plus demandés")).toBeVisible();
  await options.getByRole("option", { name: /Goutte épaisse/ }).click();
  await expect(options.getByRole("option", { name: /Goutte épaisse/ })).toHaveCount(0);
  await options.getByRole("option", { name: /TDR paludisme/ }).click();
  await expect(form.getByTestId("walkin-selected")).toContainText("Gratuit");
  await expect(form.getByTestId("walkin-total")).toContainText("2 000 FCFA");
  await form.getByRole("button", { name: "Retirer Goutte épaisse" }).click();
  await expect(form.getByTestId("walkin-total")).toContainText("0 FCFA");
  await expect(options.getByRole("option", { name: /Glycémie/ })).toHaveAttribute("aria-disabled", "true");
  await expect(options.getByRole("option", { name: /Glycémie/ })).toContainText("Pas encore de prix");
});
