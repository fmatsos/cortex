import type { Page, Route } from "@playwright/test";
import { expect, test } from "./helpers";

// The first level of navigation (phone: bottom bar and "More" sheet; wide: rail) and the views of Activity. A static export has no account, so the
// entries that depend on one (Add, the compile queue, Your spaces) are checked in a space mounted under `/s/demo/` whose API is mocked.
test.use({ serviceWorkers: "block" });

const noHScroll = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth);
const bar = (page: Page) => page.getByRole("navigation", { name: "Main navigation, phone" });
const rail = (page: Page) => page.getByRole("navigation", { name: "Main navigation", exact: true });
const tabs = (page: Page) => page.getByRole("navigation", { name: "Activity views" });

/** The export under `/s/demo/`, a signed-in visitor, two spaces, a compile queue that answers, and (when asked) the assistant's HEAD probe. */
async function mount(page: Page, opts: { assistant?: boolean } = {}) {
  const origin = new URL(test.info().project.use.baseURL ?? process.env.CORTEX_UI_BASE!).origin;
  await page.route("**/*", async (route: Route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.continue();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/methods") return json({ providers: [{ id: "oidc", label: "Authelia" }] });
    if (path === "/api/me") return json({ id: "u1", name: "Ada Lovelace", email: "ada@example.org", provider: "oidc" });
    if (path === "/api/spaces") return json({ spaces: [{ name: "demo", title: "Demo space", read_only: false, content: ["notes", "resources"] }, { name: "other", title: "Other", read_only: false, content: ["resources"] }], canCreate: false, default: "demo" });
    if (path === "/s/demo/api/compile") return json({ running: false, pending: 2, done: 0, failed: 0 });
    if (/^\/s\/demo\/api\/ask$/.test(path) && opts.assistant) return req.method() === "HEAD" ? route.fulfill({ status: 204 }) : json({ segments: [], md: "", cited: [], retained: [], related: [] });
    if (/^(\/s\/demo)?\/api\//.test(path)) return json({}, 404);
    const stat = path.match(/^\/s\/demo(\/.*)$/);
    if (!stat) return route.continue();
    const response = await route.fetch({ url: origin + stat[1] + url.search }).catch(() => undefined);
    if (response) await route.fulfill({ response }).catch(() => {});
  });
}

test.describe("phone", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile project only");

  test("signed in: Search, Activity, Add and More; the sheet lists the others, with the queue and the spaces", async ({ page }) => {
    await mount(page);
    await page.goto("/s/demo/graph/");
    await expect(bar(page).getByRole("link")).toHaveText(["Search", "Activity", "Add"]);
    await expect(bar(page).getByRole("link", { name: "Add" })).toHaveAttribute("href", /\/add\/$/);
    await bar(page).getByRole("button", { name: "More" }).click();
    const sheet = page.getByRole("dialog", { name: "Continue" });
    await expect(sheet.getByRole("link")).toHaveText(["Graph", "Paths", "Favorites", "Compile queue", "Your spaces", "Help"]);
    await expect(sheet.getByRole("link", { name: "Graph" })).toHaveAttribute("aria-current", "page");
    await expect(sheet.getByRole("link", { name: "Your spaces" })).toHaveAttribute("href", /\/account\/$/);
    await expect(sheet.getByRole("link", { name: "Compile queue" })).toHaveAttribute("href", /\/queue\/$/);
    for (const link of await sheet.getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("the bar steps aside while the search field has the focus, and comes back", async ({ page }) => {
    // a phone header has no search field: the search page's own one
    await page.goto("/search/");
    await expect(bar(page)).toBeVisible();
    const field = page.locator("main input[role=combobox]");
    await field.click();
    await expect(bar(page)).toBeHidden();
    await field.blur();
    await expect(bar(page)).toBeVisible();
  });

  test("the bar steps aside while the assistant is open", async ({ page }) => {
    await mount(page, { assistant: true });
    await page.goto("/s/demo/graph/");
    await expect(bar(page)).toBeVisible();
    await page.locator("#assistant-toggle").click();
    await expect(page.locator("#assistant-panel")).toBeVisible();
    await expect(bar(page)).toBeHidden();
  });

  test("the floating Contents button of an article is above the bar, and the page keeps room under its last line", async ({ page }) => {
    await page.goto("/wiki/concepts/alpha/");
    const toc = page.getByRole("button", { name: /Contents|Sommaire/ });
    await expect(toc).toBeVisible();
    const t = (await toc.boundingBox())!, b = (await bar(page).boundingBox())!;
    expect(t.y + t.height, "toc button bottom vs bar top").toBeLessThanOrEqual(b.y);
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    const footer = (await page.getByRole("contentinfo").boundingBox())!;
    expect(footer.y + footer.height, "footer bottom vs bar top").toBeLessThanOrEqual(b.y + 1);
  });

  test("Search on the home page focuses its field instead of loading the page again", async ({ page }) => {
    await page.goto("/");
    const url = page.url();
    await expect(bar(page).getByRole("link", { name: "Search" })).toHaveAttribute("aria-current", "page");
    await bar(page).getByRole("link", { name: "Search" }).click();
    await expect(page.locator("input[role=combobox]").first()).toBeFocused();
    expect(page.url()).toBe(url);
  });

  test("no horizontal overflow on the destinations", async ({ page }) => {
    for (const path of ["/", "/search/?q=alpha", "/changes/", "/log/", "/tags/", "/graph/", "/help/"]) {
      await page.goto(path);
      expect(await noHScroll(page), path).toBe(true);
    }
  });
});

test.describe("wide", () => {
  test.skip(({ isMobile }) => isMobile, "desktop project only");
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the rail marks Activity as current on each of its views, and the page fits beside it", async ({ page }) => {
    for (const path of ["/changes/", "/log/", "/tags/"]) {
      await page.goto(path);
      await expect(rail(page).getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
      await expect(rail(page).getByRole("link", { name: "Search" })).not.toHaveAttribute("aria-current", /.*/);
      expect(await noHScroll(page), path).toBe(true);
    }
    await page.goto("/wiki/concepts/alpha/");
    await expect(page.locator('nav[aria-labelledby="h-toc"]')).toBeVisible(); // the table of contents column survives the rail
    expect(await noHScroll(page)).toBe(true);
  });

  test("Search on /search/ focuses the field of the page", async ({ page }) => {
    await page.goto("/search/?q=alpha");
    await page.getByRole("heading", { level: 1 }).click();
    await rail(page).getByRole("link", { name: "Search" }).click();
    await expect(page.locator("input[role=combobox]").first()).toBeFocused();
    await expect(page).toHaveURL(/\/search\/\?q=alpha$/);
  });
});

test.describe("Activity", () => {
  test("the views are tabs of one navigation, each marks itself, and the other pages keep their address", async ({ page }) => {
    const views: [string, string, RegExp][] = [["/changes/", "What's new", /\/changes\/$/], ["/log/", "Log", /\/log\/$/], ["/tags/", "Topics", /\/tags\/$/]];
    for (const [path, name] of views) {
      await page.goto(path);
      await expect(tabs(page).getByRole("link")).toHaveText(["What's new", "Log", "Topics"]); // review is off in this export
      await expect(tabs(page).getByRole("link", { name })).toHaveAttribute("aria-current", "page");
      await expect(tabs(page).locator("[aria-current]")).toHaveCount(1);
    }
    for (const [, name, href] of views) await expect(tabs(page).getByRole("link", { name })).toHaveAttribute("href", href);
    await tabs(page).getByRole("link", { name: "Log" }).click();
    await expect(page).toHaveURL(/\/log\/$/);
    await expect(page.getByRole("heading", { level: 1, name: "Log" })).toBeVisible();
  });

  test("/activity/ leads to what's new, in place of itself", async ({ page }) => {
    await page.goto("/changes/");
    await page.goto("/activity/");
    await expect(page).toHaveURL(/\/changes\/$/);
    await expect(page.getByRole("heading", { level: 1, name: "What is new since my last visit" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/changes\/$/); // the history holds no /activity/ entry: back lands before it
  });

  test("a log anchor still scrolls to its entry, and a tag row still opens the search", async ({ page }) => {
    await page.goto("/log/");
    const id = await page.locator("main ol ol > li[id^='e-'], main ol li[id^='e-']").first().getAttribute("id");
    expect(id).toMatch(/^e-/);
    await page.goto(`/log/#${id}`);
    await expect(page.locator(`#${id}`)).toBeInViewport();
    await page.goto("/tags/");
    await expect(page.locator("main ul:not(nav ul) > li > a").first()).toHaveAttribute("href", /\/search\/\?q=%23/);
  });
});
