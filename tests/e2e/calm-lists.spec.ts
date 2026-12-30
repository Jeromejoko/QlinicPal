import { expect, test, type Locator, type Page } from "@playwright/test";
import { freshState } from "./mock-supabase";
import { clinic, EVERYTHING, followUp, labRequest, manyFollowUps, manyLabRequests, signIn, visit } from "./many-patients";
import { chooseLanguage } from "./menu";

// Calm lists (docs/feature-specs/calm-lists.md): follow-ups and laboratory with 0, 1 and 40+ made-up patients.
// Today is Tuesday 29 December 2026.
const group = (page: Page, key: string) => page.getByTestId(`backlog-group-${key}`);
const rows = (g: Locator) => g.getByTestId("backlog-item");
const toggle = (g: Locator) => g.getByRole("button", { expanded: true }).or(g.getByRole("button", { expanded: false })).first();
const visibleRows = (g: Locator) => g.locator('[data-testid="backlog-item"]:visible');
/** In full: not cut by its own box or its parents, nor outside the screen. */
async function inFull(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  const cut = await target.evaluate((el) => {
    const b = el.getBoundingClientRect();
    if (el.scrollWidth > el.clientWidth + 1 || b.left < 0 || b.right > window.innerWidth) return true;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== "visible") { const q = p.getBoundingClientRect(); if (b.right > q.right + 1 || b.left < q.left - 1) return true; }
    }
    return false;
  });
  expect(cut).toBe(false);
}
/** Opens the cash register in the Paid form when it is closed. */
async function openRegister(dialog: Locator) {
  await expect(dialog.getByTestId("register-closed")).toBeVisible();
  await dialog.getByLabel("Fonds de caisse (XAF)").fill("10000");
  await dialog.getByRole("button", { name: "Ouvrir la caisse" }).click();
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

for (const [size, width] of [["desktop", 1366], ["phone", 375]] as const) {
  test.describe(size, () => {
    test.use({ viewport: { width, height: 850 } });

    test("no patient: both lists say so, without any group", async ({ page }) => {
      const state = freshState();
      clinic(state, 1);
      await signIn(page, state);
      for (const [path, id] of [["/today?view=backlog", "backlog-follow_up"], ["/lab?view=backlog", "backlog-lab"]] as const) {
        await page.goto(path);
        await expect(page.getByTestId(id)).toContainText("Rien ici.");
        await expect(page.getByTestId(id).getByRole("button")).toHaveCount(0);
      }
    });

    test("Today has the text tabs of Laboratory: Queue first, then Backlog", async ({ page }) => {
      const state = freshState();
      clinic(state, 1);
      await signIn(page, state);
      const look = async (path: string, name: string) => {
        await page.goto(path);
        const link = page.getByRole("main").getByRole("navigation", { name, exact: true }).getByRole("link");
        await expect(link.first()).toHaveAttribute("aria-current", "page");
        return link.first().evaluate((el) => {
          const c = getComputedStyle(el); const r = el.getBoundingClientRect(); const nav = getComputedStyle(el.parentElement!);
          return { x: r.x, height: r.height, color: c.color, size: c.fontSize, weight: c.fontWeight, border: c.borderWidth, gap: nav.columnGap,
            underTitle: Math.round(r.y - document.querySelector('[data-testid="page-header-line"]')!.getBoundingClientRect().bottom) };
        });
      };
      expect(await look("/today", "Aujourd'hui")).toEqual(await look("/lab", "Laboratoire"));

      await page.goto("/today");
      const tabs = page.getByRole("main").getByRole("navigation", { name: "Aujourd'hui", exact: true }).getByRole("link");
      await expect(tabs).toHaveText(["File d'attente", "À venir"]);
      await expect(page.getByTestId("today-board")).toBeVisible();
      // With the keyboard, there and back.
      await tabs.nth(0).focus();
      await page.keyboard.press("Tab");
      await expect(tabs.nth(1)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/today\?view=backlog$/);
      await expect(page.getByTestId("backlog-follow_up")).toBeVisible();
      await expect(tabs.nth(1)).toHaveAttribute("aria-current", "page");
      await expect(tabs.nth(0)).not.toHaveAttribute("aria-current", "page");
      await tabs.nth(0).press("Enter");
      await expect(page.getByTestId("today-board")).toBeVisible();
      await expect(page).toHaveURL(/\/today$/);
      await noSideScroll(page);
    });

    test("one patient: one group with one row", async ({ page }) => {
      const state = freshState();
      clinic(state, 2);
      followUp(state, 1, -1);
      labRequest(state, 2, -2, "requested", ["NFS"]);
      await signIn(page, state);
      await page.goto("/today?view=backlog");
      await expect(page.locator('[data-testid^="backlog-group-"]')).toHaveCount(1);
      await expect(group(page, "overdue").getByTestId("row-late")).toHaveText("1 jour de retard");
      await page.goto("/lab?view=backlog");
      // The only group: open, although it is the last 7 days.
      await expect(visibleRows(group(page, "last_week"))).toHaveCount(1);
      await noSideScroll(page);
    });

    test("45 follow-ups: groups in order, every overdue one shown, 5 then Show more in the others", async ({ page }) => {
      const state = freshState();
      manyFollowUps(state);
      await signIn(page, state);
      await page.goto("/today?view=backlog");
      await expect(page.locator('[data-testid^="backlog-group-"]').getByTestId("group-count")).toHaveText(["7", "8", "20", "10"]);
      await expect(page.getByTestId("backlog-follow_up").getByRole("heading", { level: 3 }))
        .toHaveText([/^En retard/, /^Cette semaine/, /^Plus tard/, /^Pas encore de date/]);
      await expect(visibleRows(group(page, "overdue"))).toHaveCount(7);
      await expect(group(page, "overdue").getByTestId("group-more")).toHaveCount(0);
      await expect(group(page, "overdue").getByTestId("row-late").first()).toHaveText("33 jours de retard");
      for (const late of await group(page, "overdue").getByTestId("row-late").all()) await inFull(late);
      await expect(visibleRows(group(page, "week"))).toHaveCount(5);
      await expect(visibleRows(group(page, "later"))).toHaveCount(0);
      await expect(visibleRows(group(page, "no_date"))).toHaveCount(0);
      await group(page, "week").getByTestId("group-more").click();
      await expect(visibleRows(group(page, "week"))).toHaveCount(8);
      await noSideScroll(page);
      // Name and date on one line; on a phone the reason and the action are on a second one.
      const row = rows(group(page, "overdue")).first();
      const y = async (id: string) => (await row.getByTestId(id).boundingBox())!.y;
      expect(Math.abs(await y("row-name") - await y("row-when"))).toBeLessThan(8);
      expect(await y("row-detail") - await y("row-name") > 12).toBe(size === "phone");
    });

    test("42 older lab requests: over a week old open, the rest closed; urgent ones never hidden", async ({ page }) => {
      const state = freshState();
      manyLabRequests(state);
      await signIn(page, state);
      await page.goto("/lab?view=backlog");
      await expect(page.locator('[data-testid^="backlog-group-"]').getByTestId("group-count")).toHaveText(["12", "30"]);
      const old = group(page, "over_week");
      await expect(visibleRows(old)).toHaveCount(5);
      await expect(rows(old).first()).toContainText("C-004");
      await inFull(rows(old).first().getByTestId("badge-urgent"));
      // The closed group still says that it holds an urgent request.
      await expect(visibleRows(group(page, "last_week"))).toHaveCount(0);
      await inFull(group(page, "last_week").getByTestId("group-urgent"));
      await toggle(group(page, "last_week")).click();
      await expect(rows(group(page, "last_week")).first().getByTestId("badge-urgent")).toBeVisible();
      await noSideScroll(page);
    });

    test("the board: Critical, then Urgent; red words on the first line, Abnormal beside its test, no pills", async ({ page }) => {
      const state = freshState();
      manyLabRequests(state);
      await signIn(page, state);
      await page.goto("/lab");
      if (size === "phone") await page.getByTestId("board-tab-in_lab").click();
      await page.getByTestId("filter-in-lab-check_result").click();
      const col = page.getByTestId("board-col-in_lab");
      await expect(col.getByTestId("queue-number")).toHaveText(["C-048", "C-047", "C-049", "C-046"]);
      const critical = col.getByTestId("lab-order").first();
      await inFull(critical.getByTestId("lab-flag"));
      await expect(critical.getByTestId("lab-flag").locator("svg")).toHaveCount(1);
      const top = async (l: Locator) => { const b = (await l.boundingBox())!; return b.y + b.height / 2; };
      expect(Math.abs(await top(critical.getByTestId("queue-number")) - await top(critical.getByTestId("lab-flag")))).toBeLessThan(8);
      await inFull(col.getByTestId("badge-urgent").first());
      await expect(col.getByTestId("badge-urgent").first().locator("svg")).toHaveCount(0);
      const abnormal = col.getByTestId("lab-order").nth(2).getByTestId("card-meta");
      await expect(abnormal).toContainText("Goutte épaisse Anormal");
      await inFull(abnormal.getByTestId("lab-abnormal"));
      // ADR 0018: quiet when all is well: no word for paid or nothing to pay.
      await expect(col.getByTestId("gate-badge")).toHaveCount(0);
      await expect(critical.getByTestId("badge-unpaid")).toHaveCount(0);
      await expect(page.getByTestId("lab-board").getByTestId("lab-order").locator('[class*="rounded-full"]')).toHaveCount(0);
      // Critical and urgent together: both in full.
      if (size === "phone") await page.getByTestId("board-tab-ready").click();
      const both = page.getByTestId("board-col-ready").getByTestId("lab-order");
      await inFull(both.getByTestId("lab-flag"));
      await inFull(both.getByTestId("badge-urgent"));
      await noSideScroll(page);
    });
  });
}

test("dates: a time has no Schedule; no time or no date has it; the year only when it is another", async ({ page }) => {
  const state = freshState();
  clinic(state, 5);
  followUp(state, 1, 1, "09:30", "Contrôle");
  followUp(state, 2, 2, null, "Pansement");
  followUp(state, 3, 365);
  followUp(state, 4, null);
  followUp(state, 5, -2, "09:30");
  await signIn(page, state);
  await chooseLanguage(page, "en");
  await page.goto("/today?view=backlog");
  const week = rows(group(page, "week"));
  await expect(week.nth(0).getByTestId("row-when")).toHaveText("Wed 30 Dec, 10:30");
  await expect(week.nth(0).getByTestId("backlog-schedule")).toHaveCount(0);
  await expect(week.nth(1).getByTestId("row-when")).toHaveText("Thu 31 Dec");
  await expect(week.nth(1).getByTestId("backlog-schedule")).toHaveAccessibleName("Schedule · Bella Fictive");
  await expect(rows(group(page, "overdue")).getByTestId("row-late")).toHaveText("2 days late");
  await expect(rows(group(page, "overdue")).getByTestId("backlog-schedule")).toHaveCount(0);
  await toggle(group(page, "later")).click();
  await expect(rows(group(page, "later")).getByTestId("row-when")).toHaveText("Wed 29 Dec 2027");
  await toggle(group(page, "no_date")).click();
  await rows(group(page, "no_date")).getByTestId("backlog-schedule").click();
  await expect(page.getByTestId("schedule-about")).toContainText("Dr Daniel");
});

test("groups work with the keyboard: open, close, Show more goes on from the first new row", async ({ page }) => {
  const state = freshState();
  manyFollowUps(state);
  await signIn(page, state);
  await page.goto("/today?view=backlog");
  const later = group(page, "later");
  const title = later.getByRole("heading", { level: 3 }).getByRole("button");
  await expect(title).toHaveAttribute("aria-expanded", "false");
  await title.focus();
  await page.keyboard.press("Enter");
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await expect(visibleRows(later)).toHaveCount(5);
  await later.getByTestId("group-more").focus();
  await page.keyboard.press("Enter");
  await expect(visibleRows(later)).toHaveCount(20);
  await expect(rows(later).nth(5)).toBeFocused();
  await title.focus();
  await page.keyboard.press("Space");
  await expect(visibleRows(later)).toHaveCount(0);
});

test("a request of an earlier day not checked in is in Backlog only, is paid and checked in there, then goes on the board", async ({ page }) => {
  const state = freshState();
  clinic(state, 2);
  labRequest(state, 1, -1, "requested", ["NFS"]);
  labRequest(state, 2, 0, "requested", ["NFS"]);
  await signIn(page, state);
  await page.goto("/lab");
  await expect(page.getByTestId("board-col-requested").getByTestId("queue-number")).toHaveText(["C-002"]);
  await expect(page.getByTestId("board-count-requested")).toHaveText("1");
  await page.goto("/lab?view=backlog");
  await expect(page.getByTestId("row-code")).toHaveText(["C-001"]);
  await expect(page.getByTestId("badge-unpaid")).toHaveText("Impayé");
  await page.getByTestId("backlog-check-in").click();
  const sheet = page.getByTestId("check-in-sheet");
  await sheet.getByTestId("sheet-pay").click();
  await openRegister(sheet);
  await sheet.getByRole("button", { name: /^Enregistrer 3\s000/ }).click();
  await expect(sheet).toHaveCount(0);
  expect(state.labOrders[0]!.gate_outcome).toBe("paid");
  await page.goto("/lab");
  await expect(page.getByTestId("board-col-in_lab").getByTestId("queue-number")).toHaveText(["C-001"]);
  await page.goto("/lab?view=backlog");
  await expect(page.getByTestId("backlog-lab")).toContainText("Rien ici.");
});

test("Today: Urgent is a red word on the first line; nothing to pay is not said", async ({ page }) => {
  const state = freshState();
  clinic(state, 2);
  const live = { status: "checked_in", outcome: null, closed_at: null, left_queue_at: null, left_reason: null, gate_outcome: "covered" } as const;
  visit(state, 1, 0, { ...live, priority: "urgent" });
  visit(state, 2, 0, live);
  await signIn(page, state);
  await page.goto("/today");
  const first = page.getByTestId("queue-card").first();
  await expect(first.getByTestId("badge-urgent")).toHaveText("Urgent");
  await expect(first.locator('[class*="rounded-full"]')).toHaveCount(0);
  await expect(page.getByTestId("board-col-waiting").getByTestId("card-badges")).toHaveCount(0);
  await expect(page.getByTestId("today-board")).not.toContainText(/Rien à payer|Payé/);
});

test("rights are unchanged: without the right to plan there is no Schedule", async ({ page }) => {
  const state = freshState();
  clinic(state, 1);
  followUp(state, 1, null);
  state.permissions = EVERYTHING.filter((p) => p !== "appointment.manage");
  await signIn(page, state);
  await page.goto("/today?view=backlog");
  await toggle(group(page, "no_date")).click();
  await expect(rows(group(page, "no_date"))).toHaveCount(1);
  await expect(page.getByTestId("backlog-schedule")).toHaveCount(0);
});
