import { expect, test, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, ORG_ID, type MockState } from "./mock-supabase";
import { openAdmin } from "./menu";

// Synthetic patients only.
async function signInAsReception(page: Page, state: MockState) {
  state.hasClinic = true;
  state.permissions = ["patient.read", "patient.create", "patient.update"];
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
}

test("a receptionist registers a patient and gets the patient number", async ({ page }) => {
  const state = freshState();
  await signInAsReception(page, state);
  await expect(page.getByText("Aucun patient pour l'instant.")).toBeVisible();
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();

  // Required fields are checked before anything is sent.
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByRole("alert").first()).toHaveText("Veuillez corriger les champs signalés.");
  await expect(page.getByText("Choisissez le sexe.").or(page.getByText("Ce champ est obligatoire.")).first()).toBeVisible();
  expect(state.rpcCalls).toHaveLength(0);

  await page.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await page.getByLabel("Prénoms").fill("Hélène Synthia");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByRole("radio", { name: "Seul l'âge est connu" }).check();
  await page.getByLabel("Âge en années").fill("34");
  await page.getByLabel("Téléphone", { exact: true }).fill("699 00 00 01");
  await page.getByLabel("Ville").fill("Douala");
  await page.getByRole("button", { name: "Ajouter une pièce" }).click();
  await page.getByLabel("Numéro", { exact: true }).fill("CM-0001");
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();

  await expect(page.getByTestId("patient-number")).toHaveText("ESP-000001");
  await expect(page.getByText("NGO TESTA Hélène Synthia est enregistré(e).")).toBeVisible();
  const call = state.rpcCalls.find((c) => c.name === "register_patient")!;
  expect(call.body).toMatchObject({
    p_organization_id: ORG_ID, p_facility_id: "f-1", p_family_name: "Ngo Testa", p_sex: "female",
    p_date_of_birth: null, p_estimated_age_years: 34, p_phone_primary: "+237699000001", p_city: "Douala",
    p_identifiers: [{ type: "national_id", value: "CM-0001" }],
  });
  expect(String(call.body.p_idempotency_key)).toMatch(/^[0-9a-f-]{36}$/);
  // The duplicate check ran first.
  expect(state.rpcCalls.map((c) => c.name)).toEqual(["find_similar_patients", "register_patient"]);

  await page.getByRole("link", { name: "Retour aux patients" }).click();
  const row = page.getByRole("row", { name: /ESP-000001/ });
  await expect(row).toContainText("NGO TESTA Hélène Synthia");
  await expect(row).toContainText("Femme · ≈ 34 ans");
  await expect(row).toContainText("+237 699 00 00 01");
});

test("a possible duplicate is shown before registering; the person decides", async ({ page }) => {
  const state = freshState();
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Mballa", given_names: "Jean", sex: "male",
    date_of_birth: "1985-03-02", dob_is_estimated: false, phone_primary: "+237677000002", created_at: new Date(CLINIC_MORNING_MS).toISOString(),
    status: "active", ids: [] }];
  await signInAsReception(page, state);
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Mballa");
  await page.getByLabel("Prénoms").fill("Jean");
  await page.getByRole("radio", { name: "Homme" }).check();
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();

  const warning = page.getByRole("alertdialog", { name: "Ce patient est peut-être déjà enregistré" });
  await expect(warning).toContainText("ESP-000001");
  await expect(warning).toContainText("MBALLA Jean");
  await expect(warning).toContainText("Même nom et même année de naissance");
  expect(state.rpcCalls.some((c) => c.name === "register_patient")).toBe(false);

  await expect(warning.getByRole("button", { name: "Utiliser ce patient" })).toBeVisible();
  await warning.getByRole("button", { name: "Enregistrer quand même" }).click();
  await expect(page.getByTestId("patient-number")).toHaveText("ESP-000002");
});

test("a document already used by another patient is refused in the person's language", async ({ page }) => {
  const state = freshState();
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Autre", given_names: "Personne", sex: "female",
    date_of_birth: null, dob_is_estimated: false, phone_primary: null, created_at: new Date(CLINIC_MORNING_MS).toISOString(), status: "active",
    ids: [{ type: "passport", value: "PA777" }] }];
  await signInAsReception(page, state);
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Nouvelle");
  await page.getByLabel("Prénoms").fill("Patiente");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByRole("button", { name: "Ajouter une pièce" }).click();
  await page.getByLabel("Pièce", { exact: true }).selectOption("passport");
  await page.getByLabel("Numéro", { exact: true }).fill("PA777");
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByRole("alert")).toHaveText("Cette pièce d'identité est déjà enregistrée pour un autre patient. Recherchez plutôt ce patient.");
});

test("an owner sets what registration requires, and the form follows", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["clinic.settings.manage", "patient.read", "patient.create"];
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await openAdmin(page);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Paramètres", exact: true }).click();

  const section = page.locator("div.rounded-card").filter({ has: page.getByRole("heading", { name: "Enregistrement des patients" }) });
  await section.getByLabel("La date de naissance ou l'âge est obligatoire").check();
  await section.getByLabel("Passeport").uncheck();
  await section.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Modifications enregistrées." })).toBeVisible();
  expect(state.rpcCalls.at(-1)).toMatchObject({ name: "update_patient_settings",
    body: { p_require_date_of_birth: true, p_identifier_types: ["national_id", "insurance_number", "other"] } });

  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients", exact: true }).click();
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Testa");
  await page.getByLabel("Prénoms").fill("Sans Date");
  await page.getByRole("radio", { name: "Inconnu" }).check();
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByText("La clinique exige une date de naissance ou un âge.")).toBeVisible();
  await page.getByRole("button", { name: "Ajouter une pièce" }).click();
  await expect(page.getByLabel("Pièce", { exact: true }).locator("option")).toHaveText([
    "Carte nationale d'identité (CNI)", "Numéro d'assuré", "Autre pièce",
  ]);
});

test("people without patient access do not see Patients", async ({ page }) => {
  const state = freshState();
  state.hasClinic = true;
  state.permissions = ["staff.manage"];
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Patients", exact: true })).toHaveCount(0);
  await page.goto("/patients/new");
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
});

// 02.03 / 02.04: directory and search. Synthetic patients only.
function seedPatients(state: MockState, count: number) {
  const families = ["Ngo Testa", "Mballa", "Ébodé", "Zang", "Onana"];
  state.patients = Array.from({ length: count }, (_, i) => ({
    id: `p-${i + 1}`, patient_number: `ESP-${String(i + 1).padStart(6, "0")}`,
    family_name: i < families.length ? families[i]! : `Testa ${i + 1}`, given_names: i % 2 ? "Paul" : "Hélène",
    sex: i % 2 ? "male" : "female", date_of_birth: "1990-01-01", dob_is_estimated: false,
    phone_primary: `+2376990000${String(i + 1).padStart(2, "0")}`, created_at: new Date(2026, 0, i + 1).toISOString(),
    status: "active", ids: [],
  }));
}

test("reception finds a patient by name, number or phone, and filters the list", async ({ page }) => {
  const state = freshState();
  seedPatients(state, 5);
  await signInAsReception(page, state);
  await expect(page.getByRole("heading", { name: "5 patients" })).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Rechercher un patient" });
  await search.fill("ebode helene");
  await expect(page.getByRole("heading", { name: "1 patient" })).toBeVisible();
  await expect(page.getByRole("row", { name: /ESP-000003/ })).toContainText("ÉBODÉ Hélène");
  await expect(page).toHaveURL(/q=ebode\+helene/);

  await search.fill("2");
  await expect(page.getByRole("row", { name: /ESP-000002/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "1 patient" })).toBeVisible();

  await search.fill("699 00 00 04");
  const byPhone = page.getByRole("row", { name: /ESP-000004/ });
  await expect(byPhone).toContainText("téléphone");

  await search.fill("personne");
  await expect(page.getByText("Aucun patient ne correspond.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Enregistrer un nouveau patient" })).toBeVisible();

  await search.fill("");
  await page.getByLabel("Sexe").selectOption("male");
  await expect(page.getByRole("heading", { name: "2 patients" })).toBeVisible();
  await page.getByLabel("Âge").selectOption("child");
  await expect.poll(() => state.searches.at(-1)).toMatchObject({ p_sex: "male", p_age_min: null, p_age_max: 17, p_query: null });

  // The search survives a refresh because it lives in the address.
  await page.reload();
  await expect(page.getByLabel("Sexe")).toHaveValue("male");
  await expect(page.getByLabel("Âge")).toHaveValue("child");
});

test("long lists load 25 at a time", async ({ page }) => {
  const state = freshState();
  seedPatients(state, 30);
  await signInAsReception(page, state);
  await expect(page.getByRole("heading", { name: "30 patients" })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(25);
  await page.getByRole("button", { name: "Afficher plus (25 sur 30)" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(30);
  await expect(page.getByRole("button", { name: /Afficher plus/ })).toHaveCount(0);
  await page.getByLabel("Ordre").selectOption("name");
  await expect(page.locator("tbody tr").first()).toContainText("ÉBODÉ");
});

test("on a phone, patients are shown as cards", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = freshState();
  seedPatients(state, 3);
  await signInAsReception(page, state);
  await expect(page.getByRole("listitem").filter({ hasText: "ESP-000003" })).toContainText("ÉBODÉ Hélène");
  await expect(page.getByRole("table")).toBeHidden();
});

// 02.05: the patient's record. Synthetic patients only.
test("opening a patient from the list shows the record and keeps the search for the way back", async ({ page }) => {
  const state = freshState();
  seedPatients(state, 3);
  state.patients[2]!.ids = [{ type: "national_id", value: "CM-0003" }];
  await signInAsReception(page, state);
  await page.getByRole("searchbox", { name: "Rechercher un patient" }).fill("ebode");
  await expect(page.getByRole("heading", { name: "1 patient" })).toBeVisible();
  await page.getByRole("link", { name: "ÉBODÉ Hélène" }).click();

  await expect(page.getByRole("heading", { name: "ÉBODÉ Hélène" })).toBeVisible();
  await expect(page.getByTestId("profile-number")).toHaveText("ESP-000003");
  await openDetails(page);
  await expect(page.getByText("Carte nationale d'identité (CNI)")).toBeVisible();
  await expect(page.getByText("CM-0003")).toBeVisible();
  await expect(page.getByText("Akwa, près de la pharmacie")).toBeVisible();
  // Opened once, even though React may run effects twice in development.
  expect(state.rpcCalls.filter((c) => c.name === "open_patient_record")).toHaveLength(1);
  expect(state.rpcCalls.at(-1)?.body).toMatchObject({ p_organization_id: ORG_ID, p_patient_id: "p-3" });
  // Reception does not read the activity log, so the access list is not shown.
  await expect(page.getByRole("heading", { name: "Qui a ouvert ce dossier" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Qui a ouvert ce dossier" })).toHaveCount(0);

  await page.getByRole("link", { name: /^← (?!Retour)/ }).click();
  await page.getByRole("link", { name: "← Retour aux patients" }).click();
  await expect(page.getByRole("searchbox", { name: "Rechercher un patient" })).toHaveValue("ebode");
  await expect(page.getByRole("heading", { name: "1 patient" })).toBeVisible();
});

test("an owner sees who opened the record", async ({ page }) => {
  const state = freshState();
  seedPatients(state, 1);
  state.hasClinic = true;
  state.permissions = ["patient.read", "audit.read", "staff.manage"];
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.goto("/patients/p-1");
  await openAccess(page);
  await expect(page.getByRole("heading", { name: "Qui a ouvert ce dossier" })).toBeVisible();
  await expect(page.getByText("Aline Mbarga · a ouvert le dossier")).toBeVisible();
});

test("a record that does not exist says so", async ({ page }) => {
  const state = freshState();
  await signInAsReception(page, state);
  await page.goto("/patients/p-404");
  await expect(page.getByText("Ce patient n'existe pas dans votre clinique.")).toBeVisible();
});

test("after registering, the new record can be opened directly", async ({ page }) => {
  const state = freshState();
  await signInAsReception(page, state);
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await page.getByLabel("Prénoms").fill("Hélène");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByRole("radio", { name: "Seul l'âge est connu" }).check();
  await page.getByLabel("Âge en années").fill("34");
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await page.getByRole("link", { name: "Ouvrir le dossier" }).click();
  await expect(page.getByTestId("profile-number")).toHaveText("ESP-000001");
  await openDetails(page);
  await expect(page.getByText("Inconnue, âge indiqué : ≈ 34 ans")).toBeVisible();
});

// UAT-37: identity, contact and the rest are on the Details tab; UAT-36: the access history opens from ⋯.
const openDetails = (page: Page) => page.getByTestId("patient-links").getByRole("link", { name: "Informations personnelles" }).click();
async function openAccess(page: Page) {
  // ⋯ is on the patient's page, not on its other parts.
  const back = page.getByRole("link", { name: /^← (?!Retour)/ });
  if (await back.count()) await back.click();
  await page.getByRole("button", { name: "Plus d'actions" }).click();
  await page.getByRole("menuitem", { name: "Qui a ouvert ce dossier" }).click();
}

// Group 1: 02.06 editing, 02.07 emergency contacts, 02.08 insurance. Synthetic data only.
async function openFirstPatient(page: Page, state: MockState) {
  seedPatients(state, 1);
  await signInAsReception(page, state);
  await page.getByRole("link", { name: "NGO TESTA Hélène" }).click();
  await expect(page.getByTestId("profile-number")).toHaveText("ESP-000001");
  await openDetails(page);
}

test("reception corrects a patient's phone and city", async ({ page }) => {
  const state = freshState();
  await openFirstPatient(page, state);
  await page.getByRole("button", { name: "Modifier" }).first().click();
  await expect(page.getByLabel("Nom", { exact: true })).toHaveValue("Ngo Testa");
  await expect(page.getByLabel("Téléphone", { exact: true })).toHaveValue("+237 699 00 00 01");
  await page.getByLabel("Téléphone", { exact: true }).fill("677 12 34 56");
  await page.getByLabel("Ville").fill("Kribi");
  await page.getByRole("button", { name: "Enregistrer les modifications" }).click();

  await expect(page.getByRole("status")).toHaveText("Modifications enregistrées.");
  await expect(page.getByText("Kribi")).toBeVisible();
  await expect(page.getByRole("link", { name: "+237 677 12 34 56" }).first()).toBeVisible();
  const call = state.rpcCalls.find((c) => c.name === "update_patient")!;
  expect(call.body).toMatchObject({ p_patient_id: "p-1", p_row_version: 1, p_phone_primary: "+237677123456", p_city: "Kribi",
    p_family_name: "Ngo Testa", p_date_of_birth: "1990-01-01", p_estimated_age_years: null });
  // Saving does not open the record again (no extra entry in the access log).
  expect(state.rpcCalls.filter((c) => c.name === "open_patient_record")).toHaveLength(1);
});

test("if a colleague saved first, nothing is overwritten and their version is shown", async ({ page }) => {
  const state = freshState();
  await openFirstPatient(page, state);
  state.conflictNextSave = true;
  await page.getByRole("button", { name: "Modifier" }).first().click();
  await page.getByLabel("Ville").fill("Kribi");
  await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
  await expect(page.getByRole("status")).toContainText("Quelqu'un d'autre a enregistré des modifications");
  await expect(page.getByText("Yaoundé (changed by a colleague)")).toBeVisible();
  await expect(page.getByText("Kribi")).toHaveCount(0);
});

test("reception adds emergency contacts and insurance", async ({ page }) => {
  const state = freshState();
  await openFirstPatient(page, state);
  await expect(page.getByText("Aucune personne à prévenir enregistrée.")).toBeVisible();

  const contacts = page.getByTestId("section-head").filter({ has: page.getByRole("heading", { name: "Personnes à prévenir" }) });
  await contacts.getByRole("button", { name: "Modifier" }).click();
  await page.getByLabel("Nom complet").fill("Marie Testa");
  await page.getByLabel("Lien").selectOption("parent");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  // The phone is required for a person to call.
  await expect(page.getByText("Saisissez un numéro de téléphone valide", { exact: false })).toBeVisible();
  expect(state.rpcCalls.filter((c) => c.name === "set_patient_emergency_contacts")).toHaveLength(0);
  await page.getByLabel("Téléphone", { exact: true }).fill("699 11 12 22");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText("Marie Testa · Parent")).toBeVisible();
  expect(state.rpcCalls.find((c) => c.name === "set_patient_emergency_contacts")!.body).toMatchObject({
    p_row_version: 1, p_contacts: [{ full_name: "Marie Testa", relationship: "parent", phone: "+237699111222" }],
  });

  const insurance = page.getByTestId("section-head").filter({ has: page.getByRole("heading", { name: "Assurance", exact: true }) });
  await insurance.getByRole("button", { name: "Modifier" }).click();
  await page.getByLabel("Assureur ou mutuelle").fill("Assurance Test SA");
  await page.getByLabel("Numéro de police ou d'adhérent").fill("POL-001");
  await page.getByLabel("Prise en charge (%)").fill("80");
  await page.getByLabel("Valable jusqu'au").fill("2020-12-31");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByText("Assurance Test SA")).toBeVisible();
  await expect(page.getByText("80 %")).toBeVisible();
  await expect(page.getByText("Expirée")).toBeVisible();
  await expect(page.getByText("Le patient", { exact: true })).toBeVisible();
  // The second save used the version returned by the first.
  expect(state.rpcCalls.find((c) => c.name === "set_patient_insurance")!.body).toMatchObject({
    p_row_version: 2, p_policies: [{ insurer_name: "Assurance Test SA", policy_number: "POL-001", policy_holder: null,
      coverage_percent: 80, valid_until: "2020-12-31" }],
  });
});

test("people who may not change records see no edit buttons; owners see what was changed", async ({ page }) => {
  const state = freshState();
  seedPatients(state, 1);
  state.access = [{ occurred_at: new Date(CLINIC_MORNING_MS).toISOString(), actor_name: "Aline Mbarga", action: "patient.update", section: "details",
    fields: ["phone_primary", "city"] }];
  state.hasClinic = true;
  state.permissions = ["patient.read", "audit.read", "staff.manage"];
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();
  await page.goto("/patients/p-1?tab=details");
  await expect(page.getByRole("heading", { name: "Identité", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Modifier" })).toHaveCount(0);
  await openAccess(page);
  await expect(page.getByRole("heading", { name: "Qui a ouvert ce dossier" })).toBeVisible();
  await expect(page.getByText("Aline Mbarga · a modifié : téléphone, ville")).toBeVisible();
});

test("TD-294: if the message texts cannot download, registration still works, without the consent question", async ({ page }) => {
  const state = freshState();
  await page.route(/\/assets\/messages\.fr-[\w-]+\.js$/, (route) => route.abort("internetdisconnected"));
  await signInAsReception(page, state);
  await page.getByRole("link", { name: "Enregistrer un patient" }).click();
  await page.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await page.getByLabel("Prénoms").fill("Hélène Synthia");
  await page.getByRole("radio", { name: "Femme" }).check();
  await page.getByRole("radio", { name: "Seul l'âge est connu" }).check();
  await page.getByLabel("Âge en années").fill("34");
  await page.getByLabel("Téléphone", { exact: true }).fill("699 00 00 01");
  await page.getByLabel("Ville").fill("Douala");
  await expect(page.getByRole("heading", { name: "Messages au patient" })).toHaveCount(0);
  await page.getByRole("button", { name: "Enregistrer le patient" }).click();
  await expect(page.getByTestId("patient-number")).toHaveText("ESP-000001");
  expect(state.rpcCalls.map((c) => c.name)).not.toContain("set_patient_messaging");
});
