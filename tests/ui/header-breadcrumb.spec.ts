import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

// The compact shell: the header is one row of 56 px on a phone and a tablet, with no search field (the bottom bar and the search page are the
// way in), measured at 320, 412 and 820 px; the keyboard shortcuts go to the search page where the header has no field.
const header = (page: Page) => page.getByRole("banner");
const noHScroll = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth);

// the assistant button only exists where the server answers: faked, so that the header is measured with all its buttons
async function withAssistant(page: Page) {
  await page.route("**/api/ask", (route) => (route.request().method() === "HEAD" ? route.fulfill({ status: 204 }) : route.continue()));
}
for (const width of [320, 412, 820]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("the header is one row of about 56 px: the mark, the assistant and the preferences as 44 px buttons, no search field", async ({ page }) => {
      await withAssistant(page);
      await page.goto("/wiki/concepts/alpha/");
      const toggle = page.getByRole("button", { name: "Assistant", exact: true });
      await expect(toggle).toBeVisible();
      const prefs = header(page).getByRole("button", { name: /^(Preferences|Préférences)/ });
      const [head, mark, t, p] = await Promise.all([header(page).boundingBox(), header(page).getByRole("link", { name: "Cortex" }).boundingBox(), toggle.boundingBox(), prefs.boundingBox()]);
      expect(head!.height, "header height").toBeGreaterThanOrEqual(54);
      expect(head!.height, "header height").toBeLessThanOrEqual(58);
      for (const b of [t!, p!]) { expect(b.width, "button width").toBeGreaterThanOrEqual(44); expect(b.height, "button height").toBeGreaterThanOrEqual(44); }
      // one row: everything shares the same band, in reading order, inside the viewport
      for (const b of [mark!, t!, p!]) { expect(b.y).toBeGreaterThanOrEqual(head!.y); expect(b.y + b.height).toBeLessThanOrEqual(head!.y + head!.height); }
      expect(mark!.x + mark!.width).toBeLessThanOrEqual(t!.x);
      expect(t!.x + t!.width).toBeLessThanOrEqual(p!.x);
      expect(p!.x + p!.width).toBeLessThanOrEqual(width);
      await expect(header(page).getByRole("combobox")).toHaveCount(0);
      expect(await noHScroll(page)).toBe(true);
    });
  });
}

// "/" and Ctrl/Cmd+K: the header's field where it exists, otherwise the search page, with what was typed, and its field has the focus
for (const [width, onPage] of [[1440, true], [390, false]] as const) {
  test.describe(`${width} px: the search shortcuts`, () => {
    test.use({ viewport: { width, height: 800 } });

    for (const [name, press] of [["/", "/"], ["Ctrl+K", "Control+k"]] as const) {
      test(`${name} ${onPage ? "focuses the header field" : "opens the search page and focuses its field"}`, async ({ page }) => {
        await page.goto("/search/?q=alpha");
        await expect(page.locator("main input[role=combobox]")).toHaveValue("alpha");
        await page.locator("main").getByRole("link", { name: /Alpha concept/ }).first().click(); // client-side: the query is kept
        await expect(page).toHaveURL(/\/wiki\/concepts\/alpha\//);
        await page.keyboard.press(press);
        if (onPage) {
          await expect(page).toHaveURL(/\/wiki\/concepts\/alpha\//);
          await expect(header(page).locator("input[role=combobox]")).toBeFocused();
          await expect(header(page).locator("input[role=combobox]")).toHaveValue("alpha");
        } else {
          await expect(header(page).locator("input[role=combobox]")).toHaveCount(0);
          await expect(page).toHaveURL(/\/search\/\?q=alpha$/);
          await expect(page.locator("main input[role=combobox]")).toBeFocused();
          await expect(page.locator("main input[role=combobox]")).toHaveValue("alpha");
        }
      });
    }
  });
}
