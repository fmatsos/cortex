import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

// The home, the search route and the list routes (tags, log, changes, review, maintenance, paths, a path) read their data through the SiteSource seam (site/src/lib/data/): in a static
// export, the mirror of their endpoint, `/api/site/<name>.json`, saved at build time. A deep link replays the data inlined in the page (no request), a
// client navigation fetches the mirror file (never a `__data.json`), and what is shown is the same either way. Like wiki-data.spec.ts for the pages.
const SLUG = "learn-the-fixture";
const ROUTES = [
  // the home and the search route (its seed) read the same file: `home` and the 12 latest log entries
  { path: "/", mirror: "/api/site/home.json", has: "type:synthesis", fixture: true },
  { path: "/search/", mirror: "/api/site/home.json", has: "type:synthesis", fixture: true },
  { path: "/tags/", mirror: "/api/site/tags.json", has: "#alpha" },
  { path: "/log/", mirror: "/api/site/log.json", has: "bold", fixture: true },
  { path: "/changes/", mirror: "/api/site/changes.json", has: "Gamma entity", fixture: true },
  { path: "/review/", mirror: "/api/site/review.json", has: "Review is not turned on for this wiki." },
  { path: "/maintenance/", mirror: "/api/site/maintenance.json", has: "1 raw source is waiting to be compiled.", fixture: true },
  { path: "/paths/", mirror: "/api/site/paths.json", has: "Learn the fixture wiki", fixture: true },
  { path: `/paths/${SLUG}/`, mirror: `/api/site/paths/${SLUG}.json`, has: "Learn the fixture wiki", fixture: true },
];
const MIRROR = /^\/api\/site\/.+\.json$/;
/** Requests of the page for data: the mirror files and the SvelteKit data files. */
const dataRequests = (page: Page) => {
  const seen: string[] = [];
  page.on("request", (r) => { const p = new URL(r.url()).pathname; if (MIRROR.test(p) || p.endsWith("__data.json")) seen.push(p); });
  return seen;
};
// a client navigation: the link is a plain one, clicked (the mouse moved away first: no hover preload of its own)
async function goTo(page: Page, href: string) {
  await page.evaluate((h) => {
    const a = document.createElement("a");
    a.href = h; a.id = "go";
    document.body.prepend(a);
  }, href);
  await page.locator("#go").evaluate((a: HTMLAnchorElement) => a.click());
  await page.evaluate(() => document.getElementById("go")?.remove());
}
const shown = (page: Page) => page.locator("main").innerText();

for (const { path, mirror, has, fixture } of ROUTES) {
  test.describe(path, () => {
    test.skip(!!fixture && !!process.env.CORTEX_UI_WIKI, "needs the fixture wiki");

    test("a deep link renders from the data inlined in its page: no request for data, none for a __data.json", async ({ page }) => {
      const seen = dataRequests(page);
      await page.goto(path);
      await expect(page.locator("main")).toContainText(has);
      await page.waitForLoadState("networkidle");
      expect(seen).toEqual([]);
    });

    test("a client navigation fetches the mirror file once, no __data.json, and shows what the deep link shows", async ({ page }) => {
      await page.goto(path);
      await expect(page.locator("main")).toContainText(has);
      const direct = await shown(page);
      await page.goto("/help/"); // another route of the site: the next one is reached by the router
      await page.evaluate(() => { (window as unknown as { marker: number }).marker = 7; });
      const seen = dataRequests(page);
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === mirror);
      await goTo(page, path);
      const res = await answered;
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("application/json");
      expect(Object.keys(await res.json())).not.toContain("build"); // the same bytes for a list that did not change
      await expect(page.locator("main")).toContainText(has);
      expect(await shown(page)).toBe(direct);
      expect(await page.evaluate(() => (window as unknown as { marker: number }).marker)).toBe(7); // the same document: a client navigation
      expect(seen).toEqual([mirror]);
    });
  });
}

test("the mirror files of the lists belong to the base: precached at install, so a list opens offline from a page that never showed it", async ({ page, context }) => {
  const cached = () => page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
    return urls;
  });
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const base = await cached();
  const listFiles = ROUTES.filter((r) => !r.fixture || !process.env.CORTEX_UI_WIKI).map((r) => r.mirror);
  for (const f of listFiles) expect(base, f).toContain(f);
  expect(base.filter((p) => p.startsWith("/api/site/pages/"))).toEqual([]); // the pages' stay on demand

  await context.setOffline(true);
  await goTo(page, "/tags/");
  await expect(page.locator("main")).toContainText("#alpha");
  await goTo(page, "/log/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await context.setOffline(false);
});
