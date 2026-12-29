import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixClinicClock, CLINIC_MORNING_MS, freshState, mockSupabase, type MockState } from "./mock-supabase";

// Lab redesign: the laboratory works on its own (walk-ins, payment, samples, results, validation, printing). Synthetic data only.
const LAB = ["lab.worklist.read", "lab.specimen.manage", "lab.result.enter", "lab.result.validate", "lab.result.read", "lab.catalog.manage",
  "lab.walk_in", "patient.read_basic", "lab.payment.record", "cash_session.open", "cash_session.close", "receipt.print"];
const RECEPTION = ["patient.read", "patient.create", "patient.update", "queue.manage"];

function seed(state: MockState, permissions: string[]) {
  state.hasClinic = true;
  state.permissions = permissions;
  state.org.lab_second_validation = true;
  state.patients = [{ id: "p-1", patient_number: "ESP-000001", family_name: "Ngo Testa", given_names: "Hélène", sex: "female",
    date_of_birth: "1980-03-01", dob_is_estimated: false, phone_primary: "+237699000001", created_at: new Date(2026, 0, 1).toISOString(),
    status: "active", ids: [] }];
  const svc = (id: string, name: string, price: number) => ({ id, name, code: null, category: "laboratory", archived: false, row_version: 1,
    prices: [{ amount_minor: price, valid_from: new Date(2026, 0, 1).toISOString(), set_by: "Propriétaire" }] });
  state.services = [svc("svc-nfs", "NFS", 3000), svc("svc-ge", "Goutte épaisse", 2000)];
  const def = (id: string, name: string, service: string | null, parameters: Record<string, unknown>[]) => ({ id, name, code: null,
    section: "haematology", sample_type: "blood", turnaround_hours: 2, service_id: service, archived: false, row_version: 1, parameters });
  state.labTests = [
    def("lt-nfs", "NFS", "svc-nfs", [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1,
      ranges: [{ sex: "any", low: 12, high: 16, critical_low: 7, critical_high: null }] }]),
    def("lt-ge", "Goutte épaisse", "svc-ge", [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }]),
    def("lt-glu", "Glycémie", null, [{ key: "glu", name: "Glucose", kind: "number", unit: "g/L", decimals: 2, ranges: [] }]),
  ];
}

async function openRegister(dialog: Locator) {
  await expect(dialog.getByTestId("register-closed")).toBeVisible();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
}

async function signIn(page: Page, state: MockState) {
  await page.addInitScript(() => { window.print = () => undefined; });
  await fixClinicClock(page, state);
  await mockSupabase(page, state);
  await page.goto("/sign-in");
  await page.getByLabel("Adresse e-mail").fill("aline@example.test");
  await page.getByLabel("Mot de passe").fill("correct-horse");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByTestId("name-menu")).toBeVisible();
}

test("a walk-in from start to finish: new patient, 2 tests, payment, samples, results, second-person validation, print", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Laboratoire", exact: true }).click();
  await expect(page.getByTestId("board-count-in_lab")).toHaveText("0");
  // The lab never sees the Patients list.
  await expect(page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Patients" })).toHaveCount(0);

  await page.getByRole("link", { name: "Nouvel examen" }).click();
  await expect(page.getByRole("heading", { name: "Nouvel examen", level: 1 })).toBeVisible();
  const form = page.getByRole("form", { name: "Nouvel examen" });
  await form.getByLabel("Patient : téléphone, nom ou numéro").fill("Mvondo");
  await expect(form.getByText("Aucun patient trouvé.")).toBeVisible();
  await form.getByRole("button", { name: "Nouveau patient" }).click();
  await expect(form.getByLabel("Nom", { exact: true })).toHaveValue("Mvondo");
  await form.getByLabel("Prénoms").fill("Cyrille");
  await form.getByLabel("Sexe").selectOption("male");
  await form.getByLabel("Âge (ans)").fill("41");
  await form.getByLabel("Téléphone (facultatif)").fill("699 00 00 42");
  // UAT-51: pick by typing; each pick clears the field and joins the Selected list.
  const search = form.getByLabel("Tapez le nom ou le code d'un examen");
  await search.fill("nfs");
  await form.getByTestId("walkin-options").getByRole("option", { name: /NFS/ }).click();
  await expect(search).toHaveValue("");
  await search.fill("goutte");
  await form.getByTestId("walkin-options").getByRole("option", { name: /Goutte épaisse/ }).click();
  await expect(form.getByTestId("walkin-selected").getByRole("listitem")).toHaveCount(2);
  await expect(form.getByTestId("walkin-total")).toContainText("5 000 FCFA");
  await form.getByRole("button", { name: "Créer la demande (2 examen(s))" }).click();

  // The request page: a lab-only visit, the bill, pay before the sample.
  await expect(page.getByTestId("lab-order-number")).toHaveText("KIN-LAB-2026-000001");
  // UAT-45: the patient is the headline.
  await expect(page.getByRole("heading", { name: "MVONDO Cyrille", level: 1 })).toBeVisible();
  await expect(page.getByText("Enregistré au labo")).toBeVisible();
  const walkIn = state.rpcCalls.find((c) => c.name === "create_walk_in_lab_request")!.body;
  expect(walkIn).toMatchObject({ p_patient_id: null, p_test_ids: ["lt-nfs", "lt-ge"], p_prescriber: null, p_urgent: false,
    p_new_patient: { family_name: "Mvondo", given_names: "Cyrille", sex: "male", estimated_age_years: 41, phone: "+237699000042" } });
  expect(state.visits.at(-1)).toMatchObject({ visit_type: "lab_only", waiting_for: "lab" });
  // UAT-40: the same steps as the worklist; not checked in, and unpaid.
  await expect(page.getByTestId("lab-lifecycle").locator("[aria-current=step]")).toHaveText("Demandé");
  await expect(page.getByTestId("lab-due")).toContainText("5 000 FCFA");
  await expect(page.getByRole("form", { name: "Prélèvements à faire" })).toHaveCount(0);
  await page.getByTestId("lab-pay").click();
  const pay = page.getByTestId("check-in-sheet");
  await openRegister(pay);
  await pay.getByLabel("Mobile money").check();
  await pay.getByLabel("Opérateur").selectOption("mtn");
  await pay.getByLabel("Référence de la transaction").fill("MP-0001");
  await pay.getByRole("button", { name: /^Enregistrer 5\s000/ }).click();
  await expect(pay).toHaveCount(0);
  await expect(page.getByTestId("lab-payment").getByRole("link", { name: "Imprimer le reçu" })).toBeVisible();
  await expect(page.getByTestId("badge-unpaid")).toHaveCount(0);
  expect(state.rpcCalls.find((c) => c.name === "pay_lab_order")!.body).toMatchObject({
    p_payment: { method: "mobile_money", amount_minor: 5000, reference: "MP-0001" } });
  // Paying does not check in; one tap does.
  await expect(page.getByTestId("lab-lifecycle").locator("[aria-current=step]")).toHaveText("Demandé");
  await page.getByTestId("lab-check-in").click();

  // Samples, then results.
  await page.getByRole("form", { name: "Prélèvements à faire" }).getByRole("button", { name: "Prélèvement fait (2 examen(s))" }).click();
  await expect(page.getByTestId("lab-specimen")).toHaveCount(1);
  const nfs = page.getByRole("form", { name: "Résultat de NFS" });
  await nfs.getByLabel("Hémoglobine (g/dL)").fill("13,1");
  await nfs.getByRole("button", { name: "Saisir le résultat" }).click();
  const ge = page.getByRole("form", { name: "Résultat de Goutte épaisse" });
  await ge.getByLabel("Résultat").selectOption("Négatif");
  await ge.getByRole("button", { name: "Saisir le résultat" }).click();

  // Second-technician rule: the person who entered a result does not validate it.
  await expect(page.getByRole("article", { name: "NFS" })).toContainText("un autre technicien le confirme");
  await expect(page.getByRole("button", { name: "Confirmer le résultat" })).toHaveCount(0);
  for (const id of ["li-1-1", "li-1-2"]) for (const r of state.labResults[id]!) r.entered_by_name = "Luc Labo";
  await page.reload();
  await page.getByRole("article", { name: "NFS" }).getByRole("button", { name: "Confirmer le résultat" }).click();
  await page.getByRole("article", { name: "Goutte épaisse" }).getByRole("button", { name: "Confirmer le résultat" }).click();

  // Done: give the results (UAT-43, UAT-49). No SMS or WhatsApp; printing is logged but is not a handover.
  const deliver = page.getByRole("region", { name: "Remettre les résultats" });
  await expect(page.getByTestId("lab-lifecycle").locator("[aria-current=step]")).toHaveText("Prêt");
  await expect(deliver.getByRole("button", { name: /SMS|WhatsApp/ })).toHaveCount(0);
  await deliver.getByRole("link", { name: "Imprimer le compte rendu" }).click();
  const report = page.getByTestId("lab-report");
  await expect(report).toContainText("MVONDO Cyrille");
  await expect(report).toContainText("12");
  await page.getByRole("button", { name: "Imprimer" }).click();
  await expect.poll(() => state.rpcCalls.filter((c) => c.name === "record_lab_delivery").map((c) => c.body.p_method)).toEqual(["print"]);
  expect(state.labOrders[0]!.delivered_at ?? null).toBeNull();
  await page.goBack();
  await expect(deliver).toContainText("Imprimé par Aline Mbarga");
  await deliver.getByRole("button", { name: "Remis au patient" }).click();
  await expect(deliver).toContainText("Remis au patient par Aline Mbarga");
  await expect(deliver.getByRole("button", { name: "Remis au patient" })).toHaveCount(0);
  await expect(page.getByTestId("lab-lifecycle").locator("[aria-current=step]")).toHaveText("✓ Remis au patient");
  expect(state.rpcCalls.filter((c) => c.name === "record_lab_delivery").map((c) => c.body.p_method)).toEqual(["print", "given"]);
  expect(state.visits.at(-1)!.status).toBe("completed");
  // It leaves the board's open steps.
  await page.goto("/lab");
  await expect(page.getByTestId("board-count-ready")).toHaveText("0");

  // History: found by test name, reprint.
  await page.goto("/lab/history");
  await page.getByLabel("Patient, examen ou numéro de demande").fill("goutte");
  await expect(page.getByTestId("lab-order")).toHaveCount(1);
  await expect(page.getByTestId("lab-order")).toContainText("MVONDO Cyrille");
  await expect(page.getByTestId("lab-order").getByRole("link", { name: "Compte rendu" })).toBeVisible();
  expect(state.access.map((a) => a.action)).toEqual(expect.arrayContaining(["patient.lab_walk_in", "patient.lab_validate"]));

  // Reception sees the patient flagged "Registered at lab" until the file is completed.
  state.permissions = RECEPTION;
  await page.goto("/patients/p-2");
  await expect(page.getByRole("heading", { name: "MVONDO Cyrille", level: 1 })).toBeVisible();
  await expect(page.getByText("Enregistré au labo")).toBeVisible();
});

test("a walk-in for a known patient: search by phone, possible duplicate, cancel with a reason", async ({ page }) => {
  const state = freshState();
  seed(state, LAB);
  await signIn(page, state);
  await page.goto("/lab/new");
  const form = page.getByRole("form", { name: "Nouvel examen" });
  // A new patient with the name of an existing one: the server warns, the lab may still create.
  await form.getByLabel("Patient : téléphone, nom ou numéro").fill("Ngo");
  await form.getByRole("button", { name: "Nouveau patient" }).click();
  await form.getByLabel("Prénoms").fill("Hélène");
  await form.getByLabel("Nom", { exact: true }).fill("Ngo Testa");
  await form.getByLabel("Sexe").selectOption("female");
  await form.getByLabel("Âge (ans)").fill("46");
  // UAT-50: a test with no price cannot be picked, unless the request is urgent.
  await form.getByLabel("Tapez le nom ou le code d'un examen").fill("glyc");
  const glycemie = form.getByTestId("walkin-options").getByRole("option", { name: /Glycémie/ });
  await expect(glycemie).toHaveAttribute("aria-disabled", "true");
  await form.getByLabel("Urgent (prélèvement avant paiement)").check();
  await glycemie.click();
  await expect(form.getByTestId("walkin-selected")).toContainText("Pas encore de prix");
  await form.getByRole("button", { name: "Créer la demande (1 examen(s))" }).click();
  // UAT-27: nothing is saved; the patient on file is shown, to use, or to register anyway.
  const same = page.getByTestId("same-patient");
  await expect(same).toContainText("Ce patient est peut-être déjà enregistré");
  await expect(same.getByTestId("same-patient-row")).toContainText("NGO TESTA Hélène");
  await expect(same.getByTestId("same-patient-row")).toContainText("ESP-000001");
  await expect(same.getByRole("button", { name: "Enregistrer quand même" })).toBeVisible();
  await same.getByRole("button", { name: "Utiliser ce patient" }).click();
  await expect(same).toHaveCount(0);
  await expect(form.getByTestId("walkin-chosen")).toContainText("ESP-000001");
  await form.getByLabel("Médecin demandeur (extérieur, facultatif)").fill("Dr Kamga, CMA Fictif");
  await form.getByRole("button", { name: "Créer la demande (1 examen(s))" }).click();
  await expect(page.getByTestId("lab-order-number")).toHaveText("KIN-LAB-2026-000001");
  expect(state.patients).toHaveLength(1);
  await expect(page.getByText("Dr Kamga, CMA Fictif (médecin extérieur)")).toBeVisible();

  // No price: nothing to pay, the sample can be taken; the lab cancels instead, with a reason.
  await expect(page.getByRole("form", { name: "Paiement" })).toHaveCount(0);
  // UAT-42: cancelling is not a step, it is in the ⋯ menu.
  await expect(page.getByRole("button", { name: "Annuler la demande" })).toHaveCount(0);
  await page.getByTestId("card-menu").click();
  await page.getByRole("menuitem", { name: "Annuler la demande" }).click();
  const cancel = page.getByRole("form", { name: "Annuler la demande KIN-LAB-2026-000001 ?" });
  await cancel.getByRole("button", { name: "Oui, annuler la demande" }).click();
  await expect(cancel.getByRole("alert")).toHaveText("Dites pourquoi la demande est annulée.");
  await cancel.getByLabel("Pourquoi annuler ?").fill("Patient parti");
  await cancel.getByRole("button", { name: "Oui, annuler la demande" }).click();
  await expect(page.getByText("Annulé", { exact: true })).toBeVisible();
  expect(state.access.map((a) => a.action)).toContain("patient.lab_cancel");
});

test("a doctor-ordered request shows who asked, and is paid at the cashier, not by the lab", async ({ page }) => {
  const state = freshState();
  seed(state, LAB.filter((p) => p !== "lab.payment.record"));
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3,
    with_name: "Dr Daniel", department_id: null, assigned_membership_id: null });
  state.labOrders = [{ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "consultation", urgent: false,
    clinical_info: null, prescriber: "Dr Daniel", requested_by_me: false, created_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 1,
    gate_outcome: null, sent_to_payment_at: null,
    items: [{ id: "li-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "requested", price_minor: 3000, billing: "to_pay",
      cancel_reason: null, row_version: 1 }] }];
  await signIn(page, state);
  await page.goto("/lab");
  // ADR 0018: it is in Requested, with the word Unpaid.
  await expect(page.getByTestId("board-count-in_lab")).toHaveText("0");
  const card = page.getByTestId("board-col-requested").getByTestId("lab-order");
  // UAT-45: the patient's name is the headline; tapping it opens the request.
  await expect(card.getByTestId("card-name")).toHaveText("Ngo Testa Hélène");
  await expect(card.getByTestId("badge-unpaid")).toHaveText("Impayé");
  await card.getByTestId("card-name").click();
  await expect(page.getByRole("heading", { name: "NGO TESTA Hélène", level: 1 })).toBeVisible();
  // UAT-42: no payment right, so it says that the patient pays at the cashier.
  await expect(page.getByTestId("lab-payment")).toContainText("Le patient paie à la caisse.");
  await expect(page.getByTestId("lab-pay")).toHaveCount(0);
  await expect(page.getByRole("form", { name: "Prélèvements à faire" })).toHaveCount(0);
});

test("UAT-41: once paid at the desk, the request is no longer Unpaid, without a reload; it still waits for its check-in", async ({ page }) => {
  const state = freshState();
  seed(state, LAB.filter((p) => p !== "lab.payment.record"));
  state.visits.push({ id: "v-1", patient_id: "p-1", ticket_number: 7, visit_type: "consultation", priority: "normal", status: "in_care",
    waiting_for: "doctor", checked_in_at: new Date(CLINIC_MORNING_MS).toISOString(), called_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 3,
    with_name: "Dr Daniel", department_id: null, assigned_membership_id: null });
  state.labOrders = [{ id: "lo-1", order_number: "KIN-LAB-2026-000001", visit_id: "v-1", source: "consultation", urgent: false,
    clinical_info: null, prescriber: "Dr Daniel", requested_by_me: false, created_at: new Date(CLINIC_MORNING_MS).toISOString(), row_version: 1,
    gate_outcome: null, sent_to_payment_at: null,
    items: [{ id: "li-1", test_id: "lt-nfs", test_name: "NFS", note: null, status: "requested", price_minor: 3000, billing: "to_pay",
      cancel_reason: null, row_version: 1 }] }];
  await signIn(page, state);
  state.labOrders[0]!.sent_to_payment_at = new Date(CLINIC_MORNING_MS).toISOString();
  await page.goto("/lab");
  await expect(page.getByTestId("board-col-requested").getByTestId("badge-unpaid")).toHaveCount(1);
  // The cashier takes the payment at the desk: the gate passes as paid.
  Object.assign(state.labOrders[0]!, { gate_outcome: "paid", checked_in_at: null });
  state.labOrders[0]!.items[0]!.billing = "paid";
  await expect(page.getByTestId("board-col-requested").getByTestId("badge-unpaid")).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByTestId("board-count-requested")).toHaveText("1");
});

test("the Lab prices add-on sets a test's price from the lab catalogue", async ({ page }) => {
  const state = freshState();
  seed(state, ["lab.price.manage"]);
  await signIn(page, state);
  await page.getByRole("navigation", { name: "QlinicPal" }).getByRole("link", { name: "Laboratoire", exact: true }).click();
  await expect(page).toHaveURL(/\/lab\/catalog$/);
  await page.getByRole("button", { name: "Prix de Glycémie" }).click();
  const price = page.getByRole("form", { name: "Prix de Glycémie" });
  await price.getByLabel("Nouveau prix").fill("2500");
  await price.getByRole("button", { name: "Enregistrer le prix" }).click();
  await expect(page.getByTestId("lab-test").filter({ hasText: "Glycémie" })).toContainText("2 500 FCFA");
  expect(state.rpcCalls.find((c) => c.name === "set_lab_test_price")!.body).toMatchObject({ p_test_id: "lt-glu", p_price_minor: 2500 });
  // Prices only: no new test, no worklist.
  await expect(page.getByRole("link", { name: "Liste de travail" })).toHaveCount(0);
});
