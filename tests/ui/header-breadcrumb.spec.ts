import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

// The compact shell: the header is one row of 56 px on a phone and a tablet, with no search field (the bottom bar and the search page are the
// way in), and the breadcrumb of an article stays on one visual line whatever its title. Both measured at 320, 412 and 820 px.
const LONG = "Un titre d'article vraiment très très long qui ne tiendrait jamais sur une seule ligne d'un téléphone et qui finit par une ellipse";
const NO_SPACES = "Supercalifragilisticexpialidocious".repeat(6);
const header = (page: Page) => page.getByRole("banner");
const crumbs = (page: Page) => page.getByRole("navigation", { name: /^(Breadcrumb|Fil d'Ariane)$/ });
const noHScroll = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth);

// the assistant button only exists where the server answers: faked, so that the header is measured with all its buttons
async function withAssistant(page: Page) {
  await page.route("**/api/ask", (route) => (route.request().method() === "HEAD" ? route.fulfill({ status: 204 }) : route.continue()));
}
/** A title that no line could hold: the heading's text goes to the breadcrumb's current item, as it would from the page's data. */
const retitle = (page: Page, title: string) => crumbs(page).locator("[aria-current=page]").evaluate((el, t) => { el.textContent = t; }, title);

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

    test("the breadcrumb stays on one line with a very long title, which stays whole in the page", async ({ page }) => {
      await page.goto("/wiki/concepts/alpha/");
      await retitle(page, LONG);
      const nav = crumbs(page);
      await expect(nav.getByRole("list")).toBeVisible();
      const items = nav.getByRole("listitem");
      expect(await items.count()).toBeGreaterThanOrEqual(2);
      const boxes = await items.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { mid: (r.top + r.bottom) / 2, right: r.right }; }));
      const list = (await nav.getByRole("list").boundingBox())!;
      for (const b of boxes) expect(Math.abs(b.mid - boxes[0]!.mid), "every item on the first one's line").toBeLessThan(4);
      expect(list.height, "a single line of 44 px").toBeLessThan(50);
      expect(Math.max(...boxes.map((b) => b.right)), "inside the viewport").toBeLessThanOrEqual(width);
      // cut visually (ellipsis), whole in the DOM and for assistive technology
      const current = nav.locator("[aria-current=page]");
      await expect(current).toHaveCount(1);
      await expect(current).toHaveText(LONG);
      await expect(current).toHaveCSS("text-overflow", "ellipsis");
      expect(await current.evaluate((el) => el.scrollWidth > el.clientWidth), "the title is cut").toBe(true);
      expect(await noHScroll(page)).toBe(true);
    });

    test("a title without any space cannot push the page sideways", async ({ page }) => {
      await page.goto("/wiki/concepts/alpha/");
      await retitle(page, NO_SPACES);
      await expect(crumbs(page).locator("[aria-current=page]")).toHaveText(NO_SPACES);
      expect(await noHScroll(page)).toBe(true);
      expect((await crumbs(page).getByRole("list").boundingBox())!.height).toBeLessThan(50);
    });
  });
}

test.describe("breadcrumb: structure and touch targets", () => {
  test.use({ viewport: { width: 412, height: 800 } });

  test("Home is an icon with its full name, the collection is visible, the links are 44 px and do not overlap", async ({ page }) => {
    await page.goto("/wiki/concepts/alpha/");
    const nav = crumbs(page);
    await expect(nav.getByRole("list")).toBeVisible();
    await expect(nav.locator("li")).toHaveCount(3);
    const home = nav.getByRole("link", { name: /^(Home|Accueil)$/ });
    await expect(home).toHaveAttribute("href", /\/$/);
    await expect(home).toHaveAccessibleName(/^(Home|Accueil)$/);
    await expect(home.locator("svg")).toHaveCount(1); // the icon; the name is read from the sr-only text
    await expect(home.locator(".sr-only")).toHaveText(/^(Home|Accueil)$/);
    const collection = nav.getByRole("link").nth(1);
    await expect(collection).toBeVisible();
    await expect(collection).toHaveAttribute("href", /\/search\/\?q=type(%3A|:)concept/);
    await expect(nav.locator("[aria-current=page]")).toHaveAttribute("lang", /^(en|fr)$/);
    await expect(nav.locator("[aria-current=page]")).toContainText("Alpha concept");
    // decorative separators: not exposed
    expect(await nav.locator("svg[aria-hidden=true]").count()).toBeGreaterThanOrEqual(2);
    const [a, b] = await Promise.all([home.boundingBox(), collection.boundingBox()]);
    for (const box of [a!, b!]) { expect(box.width).toBeGreaterThanOrEqual(43.5); expect(box.height).toBeGreaterThanOrEqual(43.5); }
    expect(a!.x + a!.width, "no overlap between neighbours").toBeLessThanOrEqual(b!.x + 0.5);
    // a keyboard visitor reaches them in order, with a visible focus
    await home.focus();
    await expect(home).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(collection).toBeFocused();
  });
});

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
