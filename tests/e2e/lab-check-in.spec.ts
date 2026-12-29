import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseLanguage } from "./menu";
import { freshState, type MockState } from "./mock-supabase";
import { clinic, EVERYTHING, labRequest, signIn } from "./many-patients";

// Check-in of a lab request (docs/feature-specs/06.05-lab-check-in.md, ADR 0018): three lists, payment as a status, the sheet,
// the reason, Undo. The rule itself is the server's: tests/db/lab-check-in.test.ts. Synthetic data only.
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 834, height: 1112 }, desktop: { width: 1366, height: 900 } } as const;
const col = (page: Page, key: string) => page.getByTestId(`board-col-${key}`).getByTestId("lab-order");
const sheet = (page: Page) => page.getByTestId("check-in-sheet");
const calls = (state: MockState, name: string) => state.rpcCalls.filter((c) => c.name === name);
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

async function openRegister(dialog: Locator) {
  await expect(dialog.getByTestId("register-closed")).toBeVisible();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
}

/** 1: unpaid; 2: paid, not checked in; 3: urgent, unpaid. */
function three(state: MockState) {
  clinic(state, 3);
  labRequest(state, 1, 0, "requested", ["NFS"]);
  labRequest(state, 2, 0, "requested", ["Goutte épaisse"], { gate_outcome: "paid", checked_in_at: null }, 10);
  state.labOrders[1]!.items[0]!.billing = "paid";
  labRequest(state, 3, 0, "requested", ["Glycémie à jeun"], { urgent: true }, 20);
}

test("a paid patient is checked in with one tap and no pop-up; Undo puts the request back", async ({ page }) => {
  const state = freshState();
  three(state);
  await signIn(page, state);
  await page.goto("/lab");
  await expect(page.getByTestId("lab-board").locator("h2 > span:first-child")).toHaveText(["Demandé", "Au labo", "Prêt"]);
  // Urgent first, then the oldest; no word on the one that is paid.
  await expect(col(page, "requested").getByTestId("queue-number")).toHaveText(["C-003", "C-001", "C-002"]);
  const paid = col(page, "requested").nth(2);
  await expect(paid.getByTestId("card-badges")).toHaveCount(0);
  // A double tap is one check-in.
  await paid.getByTestId("card-main").dblclick();
  await expect(col(page, "in_lab").getByTestId("queue-number")).toHaveText(["C-002"]);
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("board-toast")).toContainText("Bella Fictive");
  expect(calls(state, "check_in_lab_order")).toHaveLength(1);
  expect(calls(state, "check_in_lab_order")[0]!.body).toMatchObject({ p_payment: null, p_reason_code: null });
  await page.getByTestId("toast-undo").click();
  await expect(page.getByTestId("board-count-in_lab")).toHaveText("0");
  await expect(page.getByTestId("board-count-requested")).toHaveText("3");
  expect(state.labCheckIns!.map((x) => x.action)).toEqual(["check_in", "undo_check_in"]);
});

test("an unpaid patient opens the sheet; the payment, once, checks in by itself", async ({ page }) => {
  const state = freshState();
  three(state);
  await signIn(page, state);
  await page.goto("/lab");
  await col(page, "requested").nth(1).getByTestId("card-main").click();
  await expect(sheet(page)).toHaveAccessibleName("Paiement non reçu");
  await expect(sheet(page).getByTestId("sheet-patient")).toHaveText("Abena Fictive");
  await expect(sheet(page).getByTestId("sheet-test")).toHaveText("NFS");
  await expect(sheet(page).getByTestId("sheet-due")).toHaveText(/^3\s000\sFCFA/);
  await expect(sheet(page).getByRole("button").filter({ hasText: /Encaisser|Continuer|Annuler/ })).toHaveText(["Encaisser", "Continuer sans paiement", "Annuler"]);
  await sheet(page).getByTestId("sheet-pay").click();
  await openRegister(sheet(page));
  await sheet(page).getByRole("button", { name: /^Enregistrer 3\s000/ }).dblclick();
  await expect(sheet(page)).toHaveCount(0);
  await expect(col(page, "in_lab").getByTestId("queue-number")).toHaveText(["C-001"]);
  await expect(col(page, "in_lab").getByTestId("badge-unpaid")).toHaveCount(0);
  expect(state.receipts).toHaveLength(1);
  expect(state.labCheckIns).toHaveLength(1);
});

test("a cancelled or failed payment leaves the request at Requested", async ({ page }) => {
  const state = freshState();
  three(state);
  await signIn(page, state);
  await page.goto("/lab");
  const unpaid = col(page, "requested").nth(1).getByTestId("card-main");
  await unpaid.click();
  await sheet(page).getByTestId("sheet-cancel").click();
  await expect(sheet(page)).toHaveCount(0);
  await unpaid.click();
  await sheet(page).getByTestId("sheet-pay").click();
  await openRegister(sheet(page));
  await page.route("**/rpc/check_in_lab_order", (route) => route.fulfill({ status: 400, contentType: "application/json",
    body: JSON.stringify({ code: "P0001", message: "AMOUNT_CHANGED", details: null, hint: null }) }));
  await sheet(page).getByRole("button", { name: /^Enregistrer 3\s000/ }).click();
  await expect(sheet(page).getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("board-count-requested")).toHaveText("3");
  await expect(page.getByTestId("board-count-in_lab")).toHaveText("0");
  expect(state.receipts).toHaveLength(0);
});

test("Continue unpaid needs a reason; the word Unpaid stays at every step until it is settled", async ({ page }) => {
  const state = freshState();
  three(state);
  await signIn(page, state);
  await page.goto("/lab");
  await col(page, "requested").nth(1).getByTestId("card-main").click();
  await sheet(page).getByTestId("sheet-unpaid").click();
  await expect(sheet(page).getByRole("radio")).toHaveCount(4);
  await sheet(page).getByTestId("reason-confirm").click();
  await expect(sheet(page).getByRole("alert")).toHaveText("Choisissez un motif.");
  await sheet(page).getByLabel("Autre").check();
  await sheet(page).getByTestId("reason-confirm").click();
  await expect(sheet(page).getByRole("alert")).toContainText("Précisez le motif");
  expect(calls(state, "check_in_lab_order")).toHaveLength(0);
  await sheet(page).getByLabel(/^Précisez en quelques mots/).fill("Un parent apporte l'argent");
  await sheet(page).getByTestId("reason-confirm").click();
  await expect(sheet(page)).toHaveCount(0);
  expect(state.labCheckIns![0]).toMatchObject({ order_id: "lo-1", reason_code: "other", unpaid_minor: 3000 });

  const card = col(page, "in_lab");
  await expect(card.getByTestId("badge-unpaid")).toHaveText("Impayé");
  // Sample taken in one tap, with Undo; asked once only: no sheet comes back.
  await card.getByTestId("card-main").click();
  await expect(card.getByTestId("card-main")).toHaveText("Saisir le résultat");
  await expect(card.getByTestId("badge-unpaid")).toHaveText("Impayé");
  await expect(sheet(page)).toHaveCount(0);
  await page.getByTestId("toast-undo").click();
  await expect(card.getByTestId("card-main")).toHaveText("Prélèvement fait");
  expect(state.labCheckIns!.map((x) => x.action)).toEqual(["check_in", "undo_sample"]);

  // The name opens the request: the payment can be taken there at any step.
  await card.getByTestId("card-name").click();
  await page.getByTestId("lab-pay").click();
  await openRegister(sheet(page));
  await sheet(page).getByRole("button", { name: /^Enregistrer 3\s000/ }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("badge-unpaid")).toHaveCount(0);
  await page.goto("/lab");
  await expect(card.getByTestId("queue-number")).toHaveText(["C-001"]);
  await expect(card.getByTestId("badge-unpaid")).toHaveCount(0);
});

test("an urgent unpaid patient reaches Take sample with two taps: Urgent is already selected; with the keyboard alone", async ({ page }) => {
  const state = freshState();
  three(state);
  state.permissions = ["lab.worklist.read", "lab.specimen.manage", "patient.read_basic"];
  await signIn(page, state);
  await page.goto("/lab");
  const button = col(page, "requested").first().getByRole("button");
  await expect(button).toHaveAccessibleName("Enregistrer l'arrivée · Chia Fictive");
  await button.focus();
  await page.keyboard.press("Enter");
  // A technician who takes no money reads who does, and is never stopped.
  await expect(sheet(page)).toContainText("Demandez au caissier d'encaisser le paiement.");
  await expect(sheet(page).getByTestId("sheet-pay")).toHaveCount(0);
  await sheet(page).getByTestId("sheet-unpaid").focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByLabel("Urgent")).toBeChecked();
  await sheet(page).getByTestId("reason-confirm").focus();
  await page.keyboard.press("Enter");
  await expect(col(page, "in_lab").getByTestId("queue-number")).toHaveText(["C-003"]);
  await expect(col(page, "in_lab").getByTestId("badge-urgent")).toHaveText("Urgent");
  expect(state.labCheckIns![0]).toMatchObject({ reason_code: "urgent" });
});

test("the bill changed since the list was read: the server refuses, and the sheet asks with the new amount", async ({ page }) => {
  const state = freshState();
  three(state);
  await signIn(page, state);
  await page.goto("/lab");
  await expect(col(page, "requested")).toHaveCount(3);
  // The list on screen says paid; a line is added to the bill just before the tap.
  await page.route("**/rpc/list_lab_worklist", (route) => route.abort());
  state.labOrders[1]!.items[0]!.billing = "to_pay";
  await col(page, "requested").nth(2).getByTestId("card-main").click();
  await expect(sheet(page).getByTestId("sheet-due")).toHaveText(/^3\s000\sFCFA/);
  expect(state.labCheckIns ?? []).toHaveLength(0);
});

test("a consultation already paid later: the sheet has the reason selected", async ({ page }) => {
  const state = freshState();
  three(state);
  state.visits.find((v) => v.id === "v-1")!.gate_outcome = "pay_later";
  await signIn(page, state);
  await page.goto("/lab");
  await col(page, "requested").nth(1).getByTestId("card-main").click();
  await sheet(page).getByTestId("sheet-unpaid").click();
  await expect(sheet(page).getByLabel("Payer plus tard")).toBeChecked();
});

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`${size}: the lists, the Unpaid filter, the step filter; critical first with its word; Send to sample; English`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const state = freshState();
    clinic(state, 8);
    labRequest(state, 1, 0, "requested", ["NFS"]);
    labRequest(state, 2, 0, "requested", ["NFS"], { gate_outcome: "covered", checked_in_at: null }, 5);
    state.labOrders[1]!.items[0]!.billing = "paid";
    Object.assign(state.visits[1]!, { status: "in_care", closed_at: null, left_queue_at: null });
    labRequest(state, 3, 0, "collected", ["NFS"]);
    labRequest(state, 4, 0, "resulted", ["NFS"], { urgent: true });
    labRequest(state, 5, 0, "resulted", ["Potassium:critical"], {}, 30);
    labRequest(state, 6, 0, "validated", ["NFS:abnormal"]);
    labRequest(state, 7, 0, "validated", ["Potassium:critical"], {}, 40);
    await signIn(page, state);
    await chooseLanguage(page, "en");
    await page.goto("/lab");
    const open = async (key: string) => { if (size !== "desktop") await page.getByTestId(`board-tab-${key}`).click(); };
    if (size !== "desktop") await expect(page.getByRole("tab")).toHaveText(["Requested · 2", "In lab · 3", "Ready · 2"]);
    else await expect(page.getByTestId("lab-board").locator("h2")).toHaveText([/^Requested\s*2$/, /^In lab\s*3$/, /^Ready\s*2$/]);
    await expect(page.getByTestId("lab-board")).not.toContainText(/To pay|Paid|Nothing to pay/);
    await expect(col(page, "requested").getByTestId("card-main")).toHaveText(["Check in", "Send to sample"]);
    const unpaid = page.getByTestId("filter-requested-unpaid");
    await expect(unpaid).toHaveText("Unpaid 1");
    await unpaid.click();
    await expect(unpaid).toHaveAttribute("aria-pressed", "true");
    await expect(col(page, "requested").getByTestId("queue-number")).toHaveText(["C-001"]);

    await open("in_lab");
    await expect(page.getByTestId("filter-in-lab").getByRole("button")).toHaveText(["All 3", "Take sample 0", "Enter result 1", "Check result 2"]);
    await expect(col(page, "in_lab").getByTestId("queue-number")).toHaveText(["C-005", "C-004", "C-003"]);
    const critical = col(page, "in_lab").first();
    await expect(critical.getByTestId("lab-flag")).toHaveText("Critical");
    await expect(critical.getByTestId("lab-flag").locator("svg")).toHaveCount(1);
    await page.getByTestId("filter-in-lab-check_result").click();
    await expect(col(page, "in_lab").getByTestId("card-main")).toHaveText(["Check result", "Check result"]);
    await page.getByTestId("filter-in-lab-take_sample").click();
    await expect(page.getByTestId("board-col-in_lab")).toContainText("No");
    await page.getByTestId("filter-in-lab-all").click();

    await open("ready");
    await expect(col(page, "ready").getByTestId("queue-number")).toHaveText(["C-007", "C-006"]);
    await expect(col(page, "ready").getByTestId("card-main")).toHaveText(["Open", "Open"]);
    for (const b of await page.getByTestId("lab-board").getByRole("button").all()) {
      if (await b.isVisible()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await noSideScroll(page);
    await open("requested");
    await col(page, "requested").first().getByTestId("card-main").click();
    await expect(sheet(page)).toHaveAccessibleName("Payment not received");
    await noSideScroll(page);
  });
}

test("Finance, Unpaid: the reason and who approved it", async ({ page }) => {
  const state = freshState();
  clinic(state, 1);
  labRequest(state, 1, 0, "collected", ["NFS"]);
  state.permissions = [...EVERYTHING];
  state.invoices.push({ id: "i-1", visit_id: "v-1", invoice_number: "ESP-INV-2026-000001", status: "issued", total_minor: 3000, paid_minor: 0,
    created_at: "2026-12-29T07:00:00.000Z", issued_at: "2026-12-29T07:00:00.000Z", row_version: 1, unpaid_reason: "insurance", unpaid_note: null,
    approved_by: "Aline Mbarga", items: [{ id: "ii-1", service_id: "svc-1", description: "NFS", unit_price_minor: 3000, quantity: 1, line_total_minor: 3000 }] });
  await signIn(page, state);
  await page.goto("/finance/invoices?view=unpaid");
  await expect(page.getByTestId("unpaid-approved")).toHaveText("Motif : Assurance · accepté par Aline Mbarga");
});
