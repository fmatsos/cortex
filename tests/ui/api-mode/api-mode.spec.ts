import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "../helpers";

// The site against a real `cortex serve --data api` (docs/SITE-API.md, step 6): the pages read /api/site and /api/search, nothing
// is prerendered. Run by the "api" project of playwright.config.ts, on a scratch copy of the UI fixture; the server is killed after.
test.describe.configure({ mode: "serial" });

const here = import.meta.dirname;
let tmp: string, child: ChildProcess, base: string, log = "";

const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "cortex-ui-api-"));
  const wiki = join(tmp, "wiki-root");
  cpSync(join(here, "../fixture"), wiki, { recursive: true });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn("bun", [join(here, "../../../src/cortex.ts"), "serve", "--data", "api", "--port", String(port)], { env: { ...process.env, CORTEX_ROOT: wiki, CORTEX_REVIEWER: "ui-test" } });
  child.stdout?.on("data", (d) => (log += d)); child.stderr?.on("data", (d) => (log += d));
  const until = Date.now() + 120_000;
  for (;;) { // the first build is done when the shell answers
    if (child.exitCode !== null) throw new Error(`cortex serve exited:\n${log}`);
    try { if ((await fetch(`${base}/api/site/meta`)).ok && (await fetch(`${base}/`)).status === 200) break; } catch { /* not listening yet */ }
    if (Date.now() > until) throw new Error(`cortex serve not ready:\n${log}`);
    await new Promise((ok) => setTimeout(ok, 300));
  }
});
test.afterAll(() => { child?.kill(); if (tmp) rmSync(tmp, { recursive: true, force: true }); });

// no prerendered data file is ever asked in api mode
const forbidden = /(__data\.json|search-index\.json|graph\.json)$/;
let asked: string[];
test.beforeEach(({ page }) => {
  asked = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.origin === base && forbidden.test(u.pathname)) asked.push(u.pathname); });
});
test.afterEach(() => { expect(asked, "requests of prerendered data").toEqual([]); });

const h1 = (page: import("@playwright/test").Page) => page.getByRole("heading", { level: 1 });

test("each client route answers 200 and renders as a deep link", async ({ page }) => {
  const routes: [string, RegExp | string][] = [
    ["/", "Alpha concept"], ["/search/?q=alpha", "Alpha concept"], ["/tags/", "alpha"], ["/log/", ""], ["/changes/", ""], ["/paths/", "Learn the fixture wiki"],
    ["/paths/learn-the-fixture/", "Learn the fixture wiki"], ["/graph/", ""], ["/wiki/concepts/alpha/", "Alpha concept"],
  ];
  for (const [path, text] of routes) {
    const res = await page.goto(base + path);
    expect(res?.status(), path).toBe(200);
    await expect(page.locator("main"), path).toBeVisible();
    if (text) await expect(page.locator("main"), path).toContainText(text);
  }
});

test("an unknown wiki page is a 404 with the not-found view", async ({ page, errors }) => {
  const res = await page.goto(`${base}/wiki/concepts/nope/`);
  expect(res?.status()).toBe(404);
  errors.splice(0, errors.length, ...errors.filter((e) => !e.includes("status of 404"))); // the browser logs the 404 of the document itself
  await expect(page.getByText(/Page not found/i).first()).toBeVisible();
});

test("client navigation: home to a page, page to a related page", async ({ page }) => {
  await page.goto(`${base}/`);
  await page.locator("main").getByRole("link", { name: /Alpha concept/ }).first().click();
  await expect(page).toHaveURL(/\/wiki\/concepts\/alpha\/$/);
  await expect(h1(page)).toHaveText("Alpha concept");
  await page.locator("main").getByRole("link", { name: /Beta concept/ }).first().click();
  await expect(page).toHaveURL(/\/wiki\/concepts\/beta\/$/);
  await expect(h1(page)).toHaveText("Beta concept");
});

test("search: free text, an operator, and the palette suggests", async ({ page }) => {
  const api: string[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/search") || u.pathname.startsWith("/api/site/suggest") || u.pathname.startsWith("/api/site/facets")) api.push(u.pathname); });
  await page.goto(`${base}/search/?q=zebracorn`);
  await expect(page.locator("main li", { hasText: "Beta concept" })).toBeVisible();
  await page.goto(`${base}/search/?q=${encodeURIComponent("type:Concept")}`);
  await expect(page.locator("main li", { hasText: "Alpha concept" })).toBeVisible();
  await expect(page.locator("main li", { hasText: "Gamma" })).toHaveCount(0);
  await page.goto(`${base}/`);
  const field = page.getByRole("combobox").first();
  await field.click();
  await field.fill("type:c");
  await expect(page.getByRole("option").first()).toBeVisible();
  expect(api.some((p) => p.startsWith("/api/search")), "/api/search asked").toBe(true);
  await expect.poll(() => api.some((p) => p.includes("suggest")), "suggest asked").toBe(true); // debounced
});

test("palette: a word prefix completes to a vocabulary term, from `suggest` (the engine's terms, in api mode)", async ({ page }) => {
  const suggest: string[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/site/suggest") suggest.push(u.search); });
  await page.goto(`${base}/`);
  const field = page.getByRole("combobox").first();
  await field.click();
  await field.fill("alph");
  await expect(page.getByRole("option", { name: "alpha", exact: true })).toBeVisible();
  expect(suggest.some((q) => q.includes("q=alph")), "suggest asked").toBe(true);
  await page.getByRole("option", { name: "alpha", exact: true }).click(); // choosing it completes the input
  await expect(field).toHaveValue("alpha");
});

test("favourites: is:fav is evaluated by the server with the visitor's favourites (alone, with a word, negated)", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/search" || u.pathname === "/api/site/facets") sent.push(`${u.pathname}${u.search}`); });
  await page.addInitScript(() => localStorage.setItem("cortex:favs", JSON.stringify(["concepts/alpha"])));
  const rows = (page: import("@playwright/test").Page) => page.locator("main li");
  await page.goto(`${base}/search/?q=${encodeURIComponent("alpha is:fav")}`);
  await expect(rows(page).filter({ hasText: "Alpha concept" })).toBeVisible();
  await expect(rows(page).filter({ hasText: "Beta concept" })).toHaveCount(0);
  await page.goto(`${base}/search/?q=${encodeURIComponent("is:fav")}`);
  await expect(rows(page).filter({ hasText: "Alpha concept" })).toBeVisible();
  await expect(rows(page).filter({ hasText: "Beta concept" })).toHaveCount(0);
  await page.goto(`${base}/search/?q=${encodeURIComponent("-is:fav")}`);
  await expect(rows(page).filter({ hasText: "Beta concept" })).toBeVisible();
  await expect(rows(page).filter({ hasText: "Alpha concept" })).toHaveCount(0);
  expect(sent.some((u) => u.startsWith("/api/search") && u.includes("fav=concepts%2Falpha")), "the favourites go with the search").toBe(true);
  expect(sent.some((u) => u.startsWith("/api/site/facets") && u.includes("fav=concepts%2Falpha")), "and with the counters").toBe(true);
});

test("graph: the overview and the area are requested and the canvas is drawn", async ({ page }) => {
  const graph: string[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/site/graph/")) graph.push(u.pathname); });
  await page.goto(`${base}/graph/`);
  await expect(page.locator('[data-rendered="true"] canvas.sigma-stage')).toBeVisible();
  expect(graph.some((p) => p.endsWith("/overview")), "overview").toBe(true);
  expect(graph.some((p) => p.endsWith("/area")), "area").toBe(true);
});

test("a visited page reopens offline by deep link", async ({ page, context }) => {
  await page.goto(`${base}/wiki/concepts/alpha/`);
  await expect(h1(page)).toHaveText("Alpha concept");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // controlled by the service worker: what it fetches is kept
  await expect(h1(page)).toHaveText("Alpha concept");
  await context.setOffline(true);
  await page.goto(`${base}/wiki/concepts/alpha/`);
  await expect(h1(page)).toHaveText("Alpha concept");
  await context.setOffline(false);
});

// The mobile app on a multi-space instance: the bundled site has no `/s/<name>` in its address, so the space is chosen from `/api/spaces`
// (app-space.ts). The page is served by the single-space server above, made to look like the app (Capacitor, instance = this origin, a token) and
// like a multi-space instance: `/api/site` at the root answers 404 and `/s/<name>/api/site/*` the real data.
test.describe("app on a multi-space instance", () => {
  const spaces = [{ name: "veille", title: "Veille", read_only: false, content: ["resources"] }, { name: "work", title: "Work", read_only: false, content: ["resources"] }];
  let asked: string[];
  test.use({ serviceWorkers: "block" }); // the worker's own requests would bypass the mocked routes
  test.beforeEach(async ({ page }) => {
    asked = [];
    await page.addInitScript((url) => {
      (window as unknown as { Capacitor: unknown }).Capacitor = { isNativePlatform: () => true, Plugins: {} };
      localStorage.setItem("cortex:server", url);
      localStorage.setItem("cortex:token", "t");
      localStorage.setItem("cortex:server-asked", "1");
    }, base);
    const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
    await page.route(`${base}/api/spaces`, (r) => r.fulfill(json({ spaces, canCreate: false, default: "work" })));
    await page.route(`${base}/api/auth/methods`, (r) => r.fulfill(json({ providers: [{ id: "g", label: "G" }] })));
    await page.route(`${base}/api/me`, (r) => r.fulfill(json({ id: "u", name: "Fr" })));
    await page.route(/\/api\/me\/state$/, (r) => r.fulfill(json({})));
    await page.route(`${base}/api/site/**`, (r) => { asked.push(`root ${new URL(r.request().url()).pathname}`); return r.fulfill(json({ error: "Not found" }, 404)); });
    await page.route(`${base}/s/*/api/site/**`, async (r) => {
      const u = new URL(r.request().url());
      asked.push(u.pathname);
      const resp = await r.fetch({ url: base + u.pathname.replace(/^\/s\/[^/]+/, "") + u.search });
      await r.fulfill({ response: resp });
    });
  });

  test("the home reads the default space, never the root /api/site; the switcher changes the space", async ({ page }) => {
    await page.goto(`${base}/`);
    await expect(page.locator("main")).toContainText("Alpha concept");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((p) => p.startsWith("/s/work/api/site/")), asked.join("\n")).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("cortex:space"))).toBe("work");

    asked = [];
    await page.getByRole("button", { name: /Work/ }).first().click();
    await page.getByRole("menuitem", { name: /Veille/ }).first().click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("cortex:space"))).toBe("veille");
    await expect(page.locator("main")).toContainText("Alpha concept");
    await expect.poll(() => asked.some((p) => p.startsWith("/s/veille/api/site/home"))).toBe(true);
    expect(asked.some((p) => p.startsWith("root "))).toBe(false);
  });

  test("a single-space instance keeps the root /api/site; signed out of a private one the home asks to sign in", async ({ page }) => {
    await page.route(`${base}/api/spaces`, (r) => r.fulfill({ status: 404, body: "Not found" }));
    await page.unroute(`${base}/api/site/**`);
    await page.goto(`${base}/`);
    await expect(page.locator("main")).toContainText("Alpha concept");
    expect(await page.evaluate(() => localStorage.getItem("cortex:space"))).toBeNull();

    await page.route(`${base}/api/spaces`, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ spaces: [], canCreate: false, default: null }) }));
    await page.route(`${base}/api/site/**`, (r) => r.fulfill({ status: 404, body: "Not found" }));
    await page.goto(`${base}/`);
    await expect(page.getByText("Sign in to read this instance")).toBeVisible();
    await expect(page.getByText(/Error 500|Erreur 500/)).toHaveCount(0);
  });
});
