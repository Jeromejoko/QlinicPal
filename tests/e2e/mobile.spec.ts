import { expect, test } from "@playwright/test";
import { ALL, ROUTES, STOCK_SETUP } from "./all-screens";
import { freshState, mockSupabase } from "./mock-supabase";

/*
 * 10.08: phones and tablets. Every screen of the app is opened at a small phone size (360 × 740) and a tablet size
 * (768 × 1024) by someone holding every permission, and checked for two things:
 * - nothing makes the page wider than the screen (wide tables scroll sideways inside their own box);
 * - every button, link and field can be tapped: at least 24 × 24 px (WCAG 2.2, 2.5.8). Links inside a sentence are
 *   exempt, as the rule allows; a radio or checkbox counts with its label, which is what a finger presses.
 * Synthetic data only.
 */
const SIZES = [["phone", { width: 360, height: 740 }], ["tablet", { width: 768, height: 1024 }]] as const;

for (const [name, size] of SIZES) {
  test(`every screen fits a ${name} and can be tapped (${size.width} × ${size.height})`, async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize(size);
    const state = freshState();
    state.hasClinic = true;
    state.permissions = ALL;
    state.stockSetup = STOCK_SETUP();
    await mockSupabase(page, state);
    await page.goto("/sign-in");
    await page.getByLabel("Adresse e-mail").fill("aline@example.test");
    await page.getByLabel("Mot de passe").fill("correct-horse");
    await page.getByRole("button", { name: "Se connecter" }).click();
    await expect(page.getByRole("heading", { name: "Aujourd'hui", level: 1 })).toBeVisible();

    const problems: string[] = [];
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.locator("main h1").first()).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Chargement" })).toHaveCount(0);
      const found = await page.evaluate(() => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        const wider = document.documentElement.scrollWidth - vw;
        if (wider > 0) out.push(`page is ${wider}px wider than the screen`);
        const describe = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 30)}"`;
        for (const el of document.querySelectorAll("main button, main a[href], main input, main select, main textarea")) {
          const style = getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none") continue;
          // A link inside a sentence is exempt (WCAG 2.5.8, "inline").
          if (style.display === "inline") continue;
          let box = el.getBoundingClientRect();
          if (box.width === 0 && box.height === 0) continue;
          // A radio, checkbox or hidden file field is pressed through its label.
          const labels = (el as HTMLInputElement).labels;
          if (labels && labels.length > 0 && ["radio", "checkbox", "file"].includes((el as HTMLInputElement).type)) {
            box = labels[0]!.getBoundingClientRect();
          }
          if (box.width < 24 || box.height < 24) out.push(`${describe(el)} is ${Math.round(box.width)} × ${Math.round(box.height)} px`);
        }
        return out;
      });
      problems.push(...found.map((p) => `${route}: ${p}`));
    }
    expect(problems).toEqual([]);
  });
}
