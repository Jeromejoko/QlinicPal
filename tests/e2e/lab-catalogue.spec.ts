import { expect, test, type Page } from "@playwright/test";
import { freshState, mockSupabase, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Group 11: laboratory test catalogue, prices and reference ranges (06.01, 06.02, 06.09). No patient data.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "lab.catalog.manage"];
const OWNER = ["clinic.settings.manage", "service.catalog.manage", "price.manage", "invoice.read", "lab.catalog.manage", "patient.read"];
const DOCTOR = ["patient.read", "clinical.read", "clinical.write", "clinical.sign", "visit.close_clinical", "lab.request", "lab.result.read"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.services = [
    { id: "s-ge", name: "Goutte épaisse", code: "GE", category: "laboratory", archived: false, row_version: 1,
      prices: [{ amount_minor: 2000, valid_from: new Date(2026, 0, 1).toISOString(), set_by: "Aline Mbarga" }] },
    { id: "s-cons", name: "Consultation", code: null, category: "consultation", archived: false, row_version: 1,
      prices: [{ amount_minor: 5000, valid_from: new Date(2026, 0, 1).toISOString(), set_by: "Aline Mbarga" }] },
  ];
}

async function signIn(page: Page, state: MockState) {
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

test("the lab adds the thick blood smear from the starter list, changes a range and links its price", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  await signIn(page, state);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: "Examens de laboratoire" }).click();
  await expect(page.getByRole("heading", { name: "Examens de laboratoire" })).toBeVisible();
  await expect(page.getByText("Aucun examen pour l'instant.")).toBeVisible();

  await page.getByRole("button", { name: "Ajouter depuis la liste de départ" }).click();
  const starter = page.getByTestId("lab-starter");
  await starter.getByRole("button", { name: "Ajouter Goutte épaisse" }).click();
  await expect(starter.getByText("Dans le catalogue")).toHaveCount(1);
  await starter.getByRole("button", { name: "Ajouter Numération formule sanguine (NFS)" }).click();
  expect(state.rpcCalls.find((c) => c.name === "create_lab_test")!.body.p_definition).toMatchObject({
    name: "Goutte épaisse", code: "GE", section: "parasitology", sample_type: "blood", service_id: null,
    parameters: [{ key: "result", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] },
                 { key: "density", kind: "number", unit: "/µL", ranges: [{ sex: "any", high: 0 }] },
                 { key: "species", kind: "text" }],
  });
  const rows = page.getByTestId("lab-test");
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Hématologie" })).toBeVisible();
  await expect(rows.filter({ hasText: "Goutte épaisse" })).toContainText("Sans prix");

  // Open the blood count, change the adult women's normal low for haemoglobin, try a wrong range first.
  await page.getByRole("link", { name: "Numération formule sanguine (NFS)" }).click();
  const hb = page.getByRole("group", { name: "Hémoglobine" });
  await expect(hb.getByLabel("Dès l'âge, plage 1")).toHaveValue("18");
  await hb.getByLabel("Normal min., plage 2").fill("17");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("alert")).toContainText("Vérifiez les valeurs normales");
  await hb.getByLabel("Normal min., plage 2").fill("11,5");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status")).toHaveText("Enregistré.");
  const saved = state.rpcCalls.filter((c) => c.name === "update_lab_test").at(-1)!.body.p_definition as { parameters: { ranges: unknown[] }[] };
  expect(saved.parameters[0]!.ranges[1]).toEqual({ sex: "female", age_from_days: 6570, age_to_days: null, low: 11.5, high: 16,
    critical_low: 7, critical_high: 20 });

  // A new result, then link the smear to its billing service: only laboratory services are offered.
  await page.getByRole("button", { name: "Ajouter un résultat" }).click();
  const added = page.getByTestId("lab-parameter").last();
  await added.getByLabel("Nom du résultat").fill("Réticulocytes");
  await added.getByLabel("Unité").selectOption("%");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status")).toHaveText("Enregistré.");
  expect((state.rpcCalls.filter((c) => c.name === "update_lab_test").at(-1)!.body.p_definition as { parameters: { key: string }[] })
    .parameters.at(-1)).toMatchObject({ key: "reticulocytes", name: "Réticulocytes", kind: "number", unit: "%", ranges: [] });

  await page.getByRole("link", { name: "← Tous les examens" }).click();
  await page.getByRole("link", { name: "Goutte épaisse", exact: true }).click();
  const service = page.getByLabel("Prestation facturée (prix)");
  await expect(service.locator("option")).toHaveText(["Aucune : pas encore de prix", "Goutte épaisse · 2 000 FCFA"]);
  await service.selectOption({ label: "Goutte épaisse · 2 000 FCFA" });
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status")).toHaveText("Enregistré.");
  await page.getByRole("link", { name: "← Tous les examens" }).click();
  await expect(page.getByTestId("lab-test").filter({ hasText: "Goutte épaisse" })).toContainText("2 000 FCFA");

  // Archive and restore.
  await page.getByRole("link", { name: "Goutte épaisse", exact: true }).click();
  await page.getByRole("button", { name: "Archiver l'examen" }).click();
  await expect(page.getByText("Cet examen est archivé")).toBeVisible();
  await page.getByRole("button", { name: "Rétablir l'examen" }).click();
  await expect(page.getByText("Cet examen est archivé")).toHaveCount(0);
});

test("the owner creates a test by hand with a choice result", async ({ page }) => {
  const state = freshState();
  seed(state, OWNER);
  await signIn(page, state);
  // The old address still works.
  await page.goto("/lab/tests/new");
  await expect(page).toHaveURL(/\/settings\/lab-tests\/new$/);
  await page.getByLabel("Nom de l'examen").fill("Test de grossesse");
  await page.getByLabel("Section").selectOption({ label: "Sérologie" });
  await page.getByLabel("Prélèvement").selectOption({ label: "Urines" });
  await page.getByRole("button", { name: "Ajouter un résultat" }).click();
  const r = page.getByTestId("lab-parameter").first();
  await r.getByLabel("Nom du résultat").fill("Résultat");
  await r.getByLabel("Type").selectOption({ label: "Choix" });
  await r.getByLabel("Réponses possibles").fill("Négatif, Positif");
  await r.getByLabel("Positif").check();
  await page.getByRole("button", { name: "Ajouter l'examen" }).click();
  await expect(page.getByRole("heading", { name: "Test de grossesse" })).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "create_lab_test")!.body.p_definition).toMatchObject({
    name: "Test de grossesse", section: "serology", sample_type: "urine",
    parameters: [{ key: "resultat", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }],
  });
});

test("a doctor sees the catalogue read-only", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.labTests = [{ id: "lt-1", name: "Goutte épaisse", code: "GE", section: "parasitology", sample_type: "blood", turnaround_hours: 2,
    service_id: "s-ge", archived: false, row_version: 1,
    parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] }];
  await signIn(page, state);
  // No Laboratory menu (no worklist); Settings opens on the catalogue, read-only.
  await expect(page.getByRole("link", { name: "Laboratoire", exact: true })).toHaveCount(0);
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Paramètres" }).getByRole("link")).toHaveText(["Examens de laboratoire"]);
  await expect(page.getByText("Seuls le laboratoire, le propriétaire et l'administrateur les modifient.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ajouter depuis la liste de départ" })).toHaveCount(0);
  await expect(page.getByTestId("lab-test")).toContainText("2 000 FCFA");
  await page.getByRole("link", { name: "Goutte épaisse", exact: true }).click();
  await expect(page.getByText("Vous pouvez lire cet examen mais pas le modifier.")).toBeVisible();
  await expect(page.getByLabel("Nom de l'examen")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Enregistrer" })).toHaveCount(0);
});

test("reception has no laboratory menu", async ({ page }) => {
  const state = freshState();
  seed(state, ["patient.read", "patient.create", "queue.manage"]);
  await signIn(page, state);
  await expect(page.getByRole("link", { name: "Laboratoire", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Paramètres", exact: true })).toHaveCount(0);
  await page.goto("/settings/lab-tests");
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
});
