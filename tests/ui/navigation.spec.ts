import { expect, test } from "./helpers";

// The main navigation: a rail on the left from 896 px (icon alone up to 1440 px, labelled beyond), a bar at the bottom of a phone with a "More"
// sheet below that. It is never in the header any more: the header keeps the mark, the space, the search, the assistant and the preferences.
const rail = (page: import("@playwright/test").Page) => page.getByRole("navigation", { name: "Main navigation", exact: true });
const bar = (page: import("@playwright/test").Page) => page.getByRole("navigation", { name: "Main navigation, phone" });
const noHScroll = (page: import("@playwright/test").Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth);

test.describe("wide screens: the rail", () => {
  test.skip(({ isMobile }) => isMobile, "desktop project only");

  test("the destinations are listed in the rail, each one named; the current one is marked; no bottom bar", async ({ page }) => {
    await page.goto("/graph");
    await expect(bar(page)).toBeHidden();
    await expect(page.getByRole("banner").getByRole("navigation")).toHaveCount(0);
    for (const name of ["Search", "Activity", "Explore links", "Favorites", "Help"]) await expect(rail(page).getByRole("link", { name, exact: true })).toBeVisible();
    await expect(rail(page).getByRole("link", { name: "Explore links" })).toHaveAttribute("aria-current", "page");
    await expect(rail(page).getByRole("link", { name: "Activity" })).not.toHaveAttribute("aria-current", /.*/);
  });

  // the fixture has a reading path and review is off: Paths (once footer.json says there is one) but no Review entry or tab
  test("Paths is there once footer.json says so; the footer links the reading paths and the wiki status", async ({ page }) => {
    await page.goto("/graph");
    await expect(rail(page).getByRole("link", { name: "Paths" })).toHaveAttribute("href", /\/paths\/$/);
    await expect(rail(page).getByRole("link", { name: "Activity" })).toHaveAttribute("href", /\/changes\/$/);
    const footer = page.getByRole("contentinfo");
    await expect(footer.getByRole("link", { name: "Reading paths" })).toHaveAttribute("href", /\/paths\/$/);
    await expect(footer.getByRole("link", { name: "Wiki status" })).toHaveAttribute("href", /\/maintenance\/$/);
  });

  test("no Paths entry, in the rail or the footer, when footer.json says no path is published", async ({ page }) => {
    await page.route("**/footer.json", async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, json: { ...(await r.json()), paths: 0 } }); });
    await page.goto("/graph");
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Wiki status" })).toBeVisible(); // footer.json is loaded
    await expect(rail(page).getByRole("link", { name: "Paths" })).toHaveCount(0);
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Reading paths" })).toHaveCount(0);
  });

  // at the widths where the rail is laid out: nothing overflows, the header stays on one line (it holds the mark, the search and two buttons)
  for (const width of [1440, 1280, 1100, 900]) {
    test(`${width} px: the rail is beside the page, nothing overflows, the header is one line`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/graph");
      await expect(rail(page).getByRole("link", { name: "Paths" })).toBeVisible(); // footer.json loaded
      expect(await noHScroll(page)).toBe(true);
      const box = (await rail(page).boundingBox())!;
      expect(box.x).toBe(0);
      expect(box.width, "rail width").toBeLessThan(width >= 1440 ? 200 : 64);
      // labelled from 1440 px, an icon alone before (the text stays as the accessible name)
      const label = (await rail(page).getByText("Explore links").boundingBox())!;
      if (width >= 1440) expect(label.width, "visible label").toBeGreaterThan(40);
      else expect(label.width, "text kept for the accessible name only").toBeLessThanOrEqual(1);
      const header = (await page.getByRole("banner").boundingBox())!;
      expect(header.height, "header height").toBeLessThan(70);
    });
  }

  test("895 px: the rail gives way to the bottom bar", async ({ page }) => {
    await page.setViewportSize({ width: 895, height: 800 });
    await page.goto("/graph");
    await expect(rail(page)).toBeHidden();
    await expect(bar(page)).toBeVisible();
    expect(await noHScroll(page)).toBe(true);
  });
});

test.describe("phone: the bottom bar", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile project only");

  test("the first level and More, with their text, 44 px at least, the current one marked; no Menu button in the header", async ({ page }) => {
    await page.goto("/graph");
    await expect(page.getByRole("banner").getByRole("button", { name: "Menu" })).toHaveCount(0);
    await expect(page.getByRole("banner").getByRole("navigation")).toHaveCount(0);
    await expect(rail(page)).toBeHidden();
    await expect(bar(page).getByRole("link", { name: "Search" })).toBeVisible();
    await expect(bar(page).getByRole("link", { name: "Activity" })).toBeVisible();
    await expect(bar(page).getByRole("link", { name: "Add" })).toHaveCount(0); // nobody is signed in on a static export
    const more = bar(page).getByRole("button", { name: "More" });
    await expect(more).toBeVisible();
    for (const el of [bar(page).getByRole("link", { name: "Search" }), bar(page).getByRole("link", { name: "Activity" }), more]) {
      const b = (await el.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.width).toBeGreaterThanOrEqual(44);
    }
    await page.goto("/changes");
    await expect(bar(page).getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
    expect(await noHScroll(page)).toBe(true);
  });

  test("More opens a sheet with the other destinations; following one closes it; Escape closes it and the focus returns to More", async ({ page }) => {
    await page.goto("/changes");
    const more = bar(page).getByRole("button", { name: "More" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    const sheet = page.getByRole("dialog", { name: "Continue" });
    await expect(sheet).toBeVisible();
    for (const name of ["Graph", "Favorites", "Help"]) await expect(sheet.getByRole("link", { name })).toBeVisible();
    await expect(sheet.getByRole("link", { name: "Paths" })).toHaveAttribute("href", /\/paths\/$/);
    await expect(sheet.getByRole("link", { name: "Compile queue" })).toHaveCount(0); // a static export has no queue
    await expect(sheet.getByRole("link", { name: "Your spaces" })).toHaveCount(0); // and one space
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(more).toBeFocused();
    await more.click();
    await sheet.getByRole("link", { name: "Graph" }).click();
    await expect(page).toHaveURL(/\/graph\/$/);
    await expect(sheet).toBeHidden();
  });
});
