import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

// The wiki route reads its data through the SiteSource seam (site/src/lib/data/): in a static export, the mirror of the page API,
// `/api/site/pages/<id>.json`, saved at build time. A deep link replays the data inlined in the page (no request), a client navigation
// fetches the mirror file (never a `__data.json`), and what is shown is the same either way.
const MIRROR = /^\/api\/site\/pages\/.+\.json$/;
const h1 = (page: Page) => page.getByRole("heading", { level: 1 });
/** Requests of the page for data: the mirror and the SvelteKit data files. */
const dataRequests = (page: Page) => {
  const seen: string[] = [];
  page.on("request", (r) => { const p = new URL(r.url()).pathname; if (MIRROR.test(p) || p.endsWith("__data.json")) seen.push(p); });
  return seen;
};
/** What the reader sees of the article and its related pages (the reasons are text, visible or not). */
const visible = async (page: Page) => ({
  title: await h1(page).innerText(),
  article: await page.locator("main .wiki").innerText(),
  tags: await page.getByRole("list", { name: "Tags" }).innerText(),
  related: await page.locator("aside a").allInnerTexts(),
  reasons: await page.locator("aside [data-reasons]").allTextContents(),
});
// a client navigation to another page of the wiki: the link is a plain one, clicked (the mouse moved away first: no hover preload of its own)
async function goTo(page: Page, href: string) {
  await page.evaluate((h) => {
    const a = document.createElement("a");
    a.href = h; a.id = "go";
    document.body.prepend(a);
  }, href);
  await page.locator("#go").evaluate((a: HTMLAnchorElement) => a.click());
  await page.evaluate(() => document.getElementById("go")?.remove());
}

test("a deep link renders from the data inlined in its page: no request for data, none for a __data.json", async ({ page }) => {
  const seen = dataRequests(page);
  await page.goto("/wiki/concepts/alpha/");
  await expect(h1(page)).toHaveText("Alpha concept");
  await expect(page.locator("main .wiki")).toContainText("Another fact about alpha.");
  await expect(page.locator("main")).toContainText("a useful precision"); // the notes, from the same data
  await page.waitForLoadState("networkidle");
  expect(seen).toEqual([]);
});

test("a client navigation fetches the mirror file of the page, once, and no __data.json", async ({ page }) => {
  await page.goto("/wiki/concepts/alpha/");
  await expect(h1(page)).toHaveText("Alpha concept");
  await page.evaluate(() => { (window as unknown as { marker: number }).marker = 7; });
  const seen = dataRequests(page);
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/site/pages/concepts/beta.json");
  await goTo(page, "/wiki/concepts/beta/");
  const res = await answered;
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/json");
  expect(Object.keys(await res.json()).sort()).toEqual(["page", "rev", "shared"]); // no `build`: the same bytes for a page that did not change
  await expect(h1(page)).toHaveText("Beta concept");
  expect(page.url()).toMatch(/\/wiki\/concepts\/beta\/$/);
  expect(await page.evaluate(() => (window as unknown as { marker: number }).marker)).toBe(7); // the same document: a client navigation
  expect(seen).toEqual(["/api/site/pages/concepts/beta.json"]);
});

test("back and forward show the right page, in the same document", async ({ page }) => {
  await page.goto("/wiki/concepts/alpha/");
  await page.evaluate(() => { (window as unknown as { marker: number }).marker = 7; });
  await goTo(page, "/wiki/concepts/beta/");
  await expect(h1(page)).toHaveText("Beta concept");
  await page.goBack();
  await expect(h1(page)).toHaveText("Alpha concept");
  await expect(page.locator("main .wiki")).toContainText("Another fact about alpha.");
  await page.goForward();
  await expect(h1(page)).toHaveText("Beta concept");
  await expect(page.locator("main .wiki")).toContainText("Searchable keyword");
  expect(await page.evaluate(() => (window as unknown as { marker: number }).marker)).toBe(7);
});

test("a page reads the same whether it was loaded directly or reached by a client navigation: article, tags, related pages and their shared sources", async ({ page }) => {
  await page.goto("/wiki/syntheses/overview/");
  await expect(h1(page)).toHaveText("Overview synthesis");
  const direct = await visible(page);
  expect(direct.related.join(" ")).toMatch(/Alpha concept/);
  expect(direct.related.join(" ")).toMatch(/Beta concept/);
  expect(direct.reasons.join(" ")).toMatch(/shared source|source commune/); // `shared`, computed by the API, reaches the "shared source" reason
  expect(direct.reasons.join(" ")).toContain("Source one"); // …with the title of the source they share
  expect(direct.tags).toMatch(/alpha/);

  await page.goto("/wiki/concepts/alpha/");
  const seen = dataRequests(page);
  await goTo(page, "/wiki/syntheses/overview/");
  await expect(h1(page)).toHaveText("Overview synthesis");
  expect(seen).toEqual(["/api/site/pages/syntheses/overview.json"]); // this time the data came from the mirror, not from the page
  expect(await visible(page)).toEqual(direct);
});

test("Copy the Markdown still copies the page's Markdown, on a page loaded directly and on one reached by navigation", async ({ page, context, isMobile }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = async () => {
    if (isMobile) await page.getByRole("button", { name: "Actions" }).click(); // the menu of a phone
    await page.getByRole("button", { name: "Copy the Markdown" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Markdown copied" })).toBeVisible();
    return page.evaluate(() => navigator.clipboard.readText());
  };
  await page.goto("/wiki/concepts/alpha/");
  const first = await copy();
  expect(first).toContain("## First part");
  expect(first).toContain("Another fact about alpha.");
  await goTo(page, "/wiki/concepts/beta/");
  await expect(h1(page)).toHaveText("Beta concept");
  expect(await copy()).toContain("Searchable keyword: zebracorn.");
});

test("a page of the wiki that does not exist: the error page, from the mirror's 404", async ({ page, errors }) => {
  const res = await page.goto("/wiki/concepts/absent/");
  expect(res?.status()).toBe(404); // the host's 404 shell, which the router then resolves
  await expect(page.locator("#error-title")).toBeVisible();
  await expect(h1(page)).not.toHaveText("Alpha concept");
  const kept = errors.filter((e) => !(e.includes("status of 404") && e.includes("/wiki/concepts/absent/")));
  errors.splice(0, errors.length, ...kept);
});

// Offline (site/src/service-worker.ts, site/src/lib/offline.ts): the mirror file of a page is the page's data, not the API.
test("offline: the mirror files are not precached, are kept with the pages as they are read, and serve a client navigation without the network", async ({ page, context }) => {
  const cached = () => page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
    return urls;
  });
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready); // installed: its base is complete
  const base = await cached();
  expect(base.some((p) => p.startsWith("/_app/immutable/"))).toBe(true);
  expect(base.filter((p) => p.startsWith("/api/site/pages/") || p.startsWith("/wiki/"))).toEqual([]); // no page and no data at install, whatever the wiki's size (the lists' mirror files are on-demand too: list-data.spec.ts)

  await page.goto("/wiki/concepts/alpha/");
  await goTo(page, "/wiki/concepts/beta/");
  await expect(h1(page)).toHaveText("Beta concept");
  await goTo(page, "/wiki/concepts/alpha/");
  await expect(h1(page)).toHaveText("Alpha concept");
  await expect.poll(async () => (await cached()).filter((p) => p.startsWith("/api/site/pages/")).sort()).toEqual(["/api/site/pages/concepts/alpha.json", "/api/site/pages/concepts/beta.json"]);

  await context.setOffline(true);
  await goTo(page, "/wiki/concepts/beta/");
  await expect(h1(page)).toHaveText("Beta concept");
  await expect(page.locator("main .wiki")).toContainText("Searchable keyword");
  await page.goBack();
  await expect(h1(page)).toHaveText("Alpha concept");
  await context.setOffline(false);
});
