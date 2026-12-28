import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";

// Group 2: attached files (02.09) and duplicate merge (02.10). Synthetic patients only.
function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.patients = [
    { family: "Ngo Testa", given: "Hélène", phone: "+237699000001", ids: [{ type: "national_id", value: "CM-0001" }] },
    { family: "Ngo Testa", given: "Helene", phone: null, ids: [{ type: "passport", value: "PX-0002" }] },
    { family: "Mballa", given: "Paul", phone: null, ids: [] },
  ].map((p, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-00000${i + 1}`, family_name: p.family, given_names: p.given, sex: i === 2 ? "male" : "female",
    date_of_birth: "1990-01-01", dob_is_estimated: false, phone_primary: p.phone, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: p.ids,
  }));
}
const RECEPTION = ["patient.read", "patient.create", "patient.update", "patient.documents.upload", "visit.checkin"];
const DOCTOR = ["patient.read", "patient.update", "patient.documents.read", "patient.documents.upload", "patient.merge", "audit.read"];

async function signIn(page: Page, state: MockState) {
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
}

const pdf = { name: "lettre-reference.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 synthetic test file") };

test("reception attaches a file to the record but cannot view files", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=details");
  const box = page.getByTestId("attachments");
  await expect(box).toContainText("Seuls les infirmiers et médecins peuvent les consulter.");

  await box.getByRole("button", { name: "+ Ajouter un fichier" }).click();
  // Nothing is sent until the form is complete.
  await box.getByRole("button", { name: "Ajouter au dossier" }).click();
  await expect(box.getByRole("alert")).toHaveText("Choisissez le fichier à ajouter.");
  await box.getByTestId("attachment-file").setInputFiles({ name: "photo.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
  await expect(box.getByRole("alert")).toHaveText("Choisissez un PDF ou une image (JPEG, PNG, WebP) de 10 Mo maximum.");
  await box.getByTestId("attachment-file").setInputFiles(pdf);
  await expect(box.getByLabel("Courte description")).toHaveValue("lettre-reference");
  await box.getByLabel("Type de document").selectOption("referral");
  await box.getByLabel("Courte description").fill("Lettre du Dr Testa");
  await box.getByRole("button", { name: "Ajouter au dossier" }).click();

  await expect(box.getByRole("status")).toHaveText("Fichier ajouté au dossier.");
  expect(state.uploads).toHaveLength(1);
  expect(state.uploads[0]).toMatch(new RegExp(`^org/${ORG_ID}/patients/p-1/[0-9a-f-]{36}\\.pdf$`));
  const call = state.rpcCalls.find((c) => c.name === "add_patient_document")!;
  expect(call.body).toMatchObject({ p_organization_id: ORG_ID, p_patient_id: "p-1", p_category: "referral", p_title: "Lettre du Dr Testa" });
  expect(state.uploads[0]).toContain(String(call.body.p_document_id));
  // Reception never lists or opens files.
  expect(state.rpcCalls.some((c) => c.name === "list_patient_documents" || c.name === "open_patient_document")).toBe(false);
  await expect(box.getByTestId("attachment")).toHaveCount(0);
});

test("a doctor views a file (the opening is logged) and removes one added to the wrong patient", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.documents = [
    { id: "doc-1", patient_id: "p-1", category: "external_result", title: "NFS Laboratoire Central", mime_type: "application/pdf",
      size_bytes: 245_760, uploaded_at: "2026-12-01T09:30:00Z", uploaded_by: "Aline Reception" },
    { id: "doc-2", patient_id: "p-1", category: "identity", title: "CNI d'un autre patient", mime_type: "image/jpeg",
      size_bytes: 1_572_864, uploaded_at: "2026-12-02T10:00:00Z", uploaded_by: "Aline Reception" },
  ];
  // The file opens in a new tab, which reaches storage directly.
  await page.context().route("http://supabase.test/storage/v1/object/sign/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4" }));
  await signIn(page, state);
  await page.goto("/patients/p-1?tab=details");
  const box = page.getByTestId("attachments");
  await expect(box.getByTestId("attachment")).toHaveCount(2);
  const first = box.getByTestId("attachment").filter({ hasText: "NFS Laboratoire Central" });
  await expect(first).toContainText("Résultat extérieur");
  await expect(first).toContainText("Aline Reception · PDF · 240 Ko");

  // The new tab asks storage for this file (a PDF may open or download, depending on the browser).
  const fileRequest = page.context().waitForEvent("request", (r) =>
    r.url().includes(`/storage/v1/object/sign/clinic-files/org/${ORG_ID}/patients/p-1/doc-1.pdf`) && r.method() === "GET");
  const popup = page.waitForEvent("popup");
  await first.getByRole("button", { name: "Voir" }).click();
  await fileRequest;
  await (await popup).close();
  await page.getByRole("link", { name: /^← (?!Retour)/ }).click();
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByTestId("menu-access").click();
  await expect(page.getByText("a consulté un fichier (Résultat extérieur)")).toBeVisible();

  await page.goto("/patients/p-1?tab=details");
  const second = box.getByTestId("attachment").filter({ hasText: "CNI d'un autre patient" });
  await second.getByRole("button", { name: "Retirer" }).click();
  await second.getByRole("button", { name: "Retirer le fichier" }).click();
  await expect(second.getByRole("alert")).toHaveText("Choisissez pourquoi le fichier est retiré.");
  await second.getByLabel("Pourquoi le retirer ?").selectOption("wrong_patient");
  await second.getByRole("button", { name: "Retirer le fichier" }).click();
  await expect(box.getByRole("status")).toHaveText("Fichier retiré. La clinique le conserve, mais il n'est plus affiché.");
  await expect(box.getByTestId("attachment")).toHaveCount(1);
  expect(state.documents.find((d) => d.id === "doc-2")!.removed).toBe("wrong_patient");
});

test("a doctor reviews possible duplicates, marks one pair as different people and merges another", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.patients.push({ id: "p-4", patient_number: "ESP-000004", family_name: "Mballa", given_names: "Pauline", sex: "female",
    date_of_birth: "1985-05-05", dob_is_estimated: false, phone_primary: null, created_at: new Date(2026, 0, 4).toISOString(),
    status: "active", ids: [] });
  state.documents = [{ id: "doc-9", patient_id: "p-2", category: "referral", title: "Lettre", mime_type: "application/pdf",
    size_bytes: 1000, uploaded_at: "2026-12-01T09:30:00Z", uploaded_by: "Aline Reception" }];
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  // UAT-26: no Possible duplicates button; each name carries a tag that opens the two records side by side.
  await expect(page.getByRole("link", { name: "Doublons possibles" })).toHaveCount(0);
  const tags = page.getByRole("table").getByTestId("duplicate-tag");
  await expect(tags).toHaveCount(4);
  await page.getByRole("table").getByRole("link", { name: "Comparer MBALLA Pauline avec l'autre dossier" }).click();
  await expect(page.getByRole("heading", { name: "Fusionner deux dossiers" })).toBeVisible();
  await page.getByTestId("not-same").click();
  await expect(page).toHaveURL(/\/patients$/);
  expect(state.dismissed).toEqual(["p-3:p-4"]);
  await expect(tags).toHaveCount(2);

  await page.getByRole("table").getByRole("link", { name: "Comparer NGO TESTA Hélène avec l'autre dossier" }).click();
  await expect(page.getByRole("heading", { name: "Fusionner deux dossiers" })).toBeVisible();
  // The older record is kept by default.
  await expect(page.getByTestId("keep-a")).toBeChecked();
  await expect(page.getByRole("row", { name: /Pièces d'identité/ })).toContainText("CM-0001");
  await expect(page.getByRole("row", { name: /Pièces d'identité/ })).toContainText("PX-0002");
  await expect(page.getByText("ESP-000002 est marqué comme fusionné dans ESP-000001.")).toBeVisible();

  const submit = page.getByRole("button", { name: "Fusionner ESP-000002 dans ESP-000001" });
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Indiquez pourquoi ces dossiers sont la même personne.");
  await page.getByLabel("Pourquoi est-ce la même personne ?").fill("Même CNI, confirmé avec la patiente");
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Cochez la case pour confirmer que vous avez vérifié les deux dossiers.");
  expect(state.rpcCalls.some((c) => c.name === "merge_patients")).toBe(false);
  await page.getByRole("checkbox").check();
  await submit.click();

  await expect(page.getByRole("heading", { name: "Dossiers fusionnés. Utilisez désormais le patient ESP-000001." })).toBeVisible();
  await expect(page.getByText("Documents et fichiers déplacés : 2")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "merge_patients")!.body).toMatchObject({
    p_organization_id: ORG_ID, p_keep_id: "p-1", p_keep_version: 1, p_merge_id: "p-2", p_merge_version: 1,
    p_reason: "Même CNI, confirmé avec la patiente",
  });
  await page.getByRole("link", { name: "Ouvrir le dossier gardé" }).click();
  await expect(page.getByTestId("profile-number")).toHaveText("ESP-000001");
  await page.getByTestId("patient-links").getByRole("link", { name: "Informations personnelles" }).click();
  await expect(page.getByTestId("attachment")).toContainText("Lettre");

  // The merged record says where to go and can no longer be used.
  await page.goto("/patients/p-2");
  await expect(page.getByText("Ce dossier a été fusionné avec le patient ESP-000001")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Ajouter un fichier" })).toHaveCount(0);
  await expect(page.getByTestId("menu-merge")).toHaveCount(0);
});

test("a merge can start from a record; a record with a visit under way cannot be closed", async ({ page }) => {
  const state = freshState();
  seed(state, DOCTOR);
  state.visits = [{ id: "v-1", patient_id: "p-3", ticket_number: 1, visit_type: "consultation", priority: "normal", status: "checked_in",
    waiting_for: "triage", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: null, row_version: 1, with_name: null,
    department_id: null, assigned_membership_id: null }];
  await signIn(page, state);
  await page.goto("/patients/p-1");
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByTestId("menu-merge").click();
  await page.getByLabel("Rechercher un patient").fill("Mballa");
  await page.getByTestId("merge-results").getByRole("option", { name: /^Choisir/ }).click();
  // ESP-000003 is the newer record, so it would be closed, but it has a visit under way.
  await expect(page.getByRole("alert")).toContainText("Le dossier à fermer a une visite en cours.");
  await page.getByTestId("keep-b").check();
  await expect(page.getByRole("button", { name: "Fusionner ESP-000001 dans ESP-000003" })).toBeVisible();
});

test("reception sees no duplicates link and cannot open the merge page", async ({ page }) => {
  const state = freshState();
  seed(state, RECEPTION);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Patients", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Doublons possibles" })).toHaveCount(0);
  await page.goto("/patients/merge?a=p-1&b=p-2");
  await expect(page).toHaveURL(/\/patients$/);
  expect(state.rpcCalls.some((c) => c.name === "open_patient_record")).toBe(false);
});
