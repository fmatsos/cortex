import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page, Request } from "@playwright/test";
import { expect, test } from "./helpers";
import { staticServer } from "./static-server";

// Offline install and incremental update. Install precaches only the shell (code, styles, assets); the rest is on-demand. With "Keep the whole
// wiki offline" on, the wiki is downloaded and follows each version; off, only what was visited is kept. The site is exported, the whole wiki is kept offline, then one page of the wiki changes and the site
// is exported again and served on the same origin (as `cortex serve` swaps its builds): the new service worker must download
// only the files that changed, and nothing that its predecessor already holds. The service worker's own network requests are
// the measure (as in fonts.spec.ts); the files that changed are told by comparing the two exports byte for byte.
const here = import.meta.dirname;
const PAGE = "wiki/concepts/beta/";
const DATA = "api/site/pages/concepts/beta.json"; // the page's data: the static mirror of the page API (site/src/routes/api/site/)
const SENTENCE = "A quokka sentence added after the first export.";
const NEW_PAGE = "wiki/concepts/delta/", NEW_DATA = "api/site/pages/concepts/delta.json"; // a page that exists only in the third export
// what grows with the wiki: must not be in the cache after the install
const ON_DEMAND = /^\/(wiki\/|api\/|search-index\.json|graph\.json|footer\.json|paths\.json|tags\/|log\/|changes\/|review\/|maintenance\/|paths\/|graph\/|search\/|$)/;

const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const filesOf = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).map((f) => f.split("\\").join("/")).filter((f) => statSync(join(dir, f)).isFile()).sort();
// URL path of an exported file, as the service worker caches it (`x/index.html` is `x/`)
const urlPath = (f: string) => (f === "index.html" ? "" : f.endsWith("/index.html") ? f.slice(0, -"index.html".length) : f);

function exportTo(wiki: string, out: string) {
  // a wiki-wide lock (site/.export.lock) is held by whichever export runs: wait and retry
  for (let attempt = 0; ; attempt++) {
    const r = spawnSync("bun", [join(here, "../../src/cortex.ts"), "export", "--out", out], { env: { ...process.env, CORTEX_ROOT: wiki }, encoding: "utf8" });
    if (r.status === 0) return;
    if (attempt < 20 && /export is already running/.test(r.stderr + r.stdout)) { sleepSync(1500); continue; }
    throw new Error(`cortex export failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  }
}
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test.describe("incremental offline update", () => {
  test.skip(({ isMobile }) => isMobile, "one scenario, one export pair: desktop project only (two exports at once would meet the export lock)");
  test.describe.configure({ mode: "serial" });

  let tmp: string, out1: string, out2: string, out3: string, current: string, down = false, server: Server, base: string;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    tmp = mkdtempSync(join(tmpdir(), "cortex-ui-update-"));
    const wiki = join(tmp, "wiki-root");
    out1 = join(tmp, "site-1"); out2 = join(tmp, "site-2"); out3 = join(tmp, "site-3");
    cpSync(join(here, "fixture"), wiki, { recursive: true });
    exportTo(wiki, out1);
    appendFileSync(join(wiki, "wiki/concepts/beta.md"), `\n${SENTENCE}\n`); // a single page of the wiki changes
    exportTo(wiki, out2);
    cpSync(join(here, "fixture/wiki/concepts/beta.md"), join(wiki, "wiki/concepts/delta.md")); // the third export: one more page (and the beta change stays)
    exportTo(wiki, out3);
    current = out1;
    server = staticServer(() => current, () => down);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });
  test.afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((ok) => server?.close(ok));
    rmSync(tmp, { recursive: true, force: true });
  });

  const prefs = async (page: Page) => { if (!(await page.getByRole("menu").isVisible())) await page.getByRole("banner").getByRole("button", { name: /^(Preferences|Préférences)/ }).click(); }; // the menu stays open after the setting is toggled
  const keepItem = (page: Page) => page.getByRole("menuitemcheckbox", { name: "Keep the whole wiki offline" });
  // every cached entry: `[path, bytes]`, whichever cache holds it
  const cachedEntries = (page: Page) => page.evaluate(async () => {
    const out: [string, number][] = [];
    for (const name of await caches.keys()) { const c = await caches.open(name); for (const r of await c.keys()) out.push([new URL(r.url).pathname, (await (await c.match(r))!.blob()).size]); }
    return out;
  });
  const cached = async (page: Page) => (await cachedEntries(page)).map(([p]) => p);
  const versions = (page: Page) => page.evaluate(async () => (await caches.keys()).filter((n) => n.startsWith("cortex-wiki:")).sort());
  const wikiFiles = async (page: Page) => (await cached(page)).filter((u) => /^\/(wiki\/.*\/|api\/site\/pages\/.*\.json)$/.test(u));
  // the same site, rebuilt: the service worker looks for an update and installs it, the old version is purged
  async function update(page: Page, to: string) {
    const before = await versions(page);
    current = to;
    await page.evaluate(async () => {
      const reg = (await navigator.serviceWorker.getRegistration())!;
      await reg.update();
      const next = reg.installing ?? reg.waiting;
      if (next && next.state !== "activated") await new Promise<void>((ok) => next.addEventListener("statechange", () => next.state === "activated" && ok()));
    });
    await expect.poll(async () => (await versions(page)).some((n) => before.includes(n))).toBe(false);
    expect(await versions(page)).toHaveLength(2);
  }
  async function install(page: Page) {
    current = out1; down = false;
    await page.goto(`${base}/`);
    await page.evaluate(() => navigator.serviceWorker.ready); // installed: its shell is complete
    await page.reload(); // controlled by the service worker: what it fetches is kept
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }

  test("install precaches the shell only, the setting keeps the whole wiki, and the update downloads only the changed files", async ({ page, context }) => {
    // what changed between the two exports (the service worker's script and the files it never caches left aside)
    const changed = filesOf(out2).filter((f) => !filesOf(out1).includes(f) || sha(join(out1, f)) !== sha(join(out2, f)));
    const expected = changed.filter((f) => !["service-worker.js", "404.html", "_app/version.json"].includes(f)).map(urlPath).sort();
    expect(expected).toEqual(["footer.json", "search-index.json", PAGE, DATA].sort()); // the page, its data, the shared data (no other page's: a mirror file has no site-wide `build`)
    expect(changed.some((f) => f.startsWith("_app/immutable/"))).toBe(false); // the hashed resources are the same files

    current = out1;
    await page.goto(`${base}/`);
    await page.evaluate(() => navigator.serviceWorker.ready); // installed: its shell is complete
    const shell = await cachedEntries(page);
    console.log(`MEASURE install (shell): ${shell.length} files, ${shell.reduce((n, [, b]) => n + b, 0)} bytes`);
    expect(shell.filter(([p]) => ON_DEMAND.test(p)).map(([p]) => p)).toEqual([]); // nothing that grows with the wiki
    expect(shell.some(([p]) => p.startsWith("/_app/immutable/"))).toBe(true);
    expect(shell.some(([p]) => /cascadia/.test(p))).toBe(false);

    // offline mode: the setting keeps the whole wiki (the preferences menu), per device
    await prefs(page);
    await expect(keepItem(page)).toHaveAttribute("aria-checked", "false"); // off by default
    await keepItem(page).click();
    await expect(keepItem(page)).toHaveAttribute("aria-checked", "true");
    await expect.poll(async () => (await wikiFiles(page)).length).toBe(10); // 5 pages, each with its data
    const all = await cached(page);
    for (const p of ["/search-index.json", "/graph.json", "/footer.json", "/tags/", "/log/", "/api/site/home.json", "/api/site/tags.json", "/"]) expect(all, p).toContain(p);
    const before = await versions(page);
    expect(before).toHaveLength(2); // shell and visited pages (the setting has a cache of its own)

    const requests: Request[] = [];
    context.on("request", (r) => { if (r.serviceWorker()) requests.push(r); });
    await update(page, out2);

    const downloaded = requests.map((r) => new URL(r.url())).filter((u) => u.pathname !== "/service-worker.js");
    let bytes = 0;
    for (const r of requests) if (new URL(r.url()).pathname !== "/service-worker.js") bytes += (await (await r.response())?.body())?.length ?? 0;
    const paths = [...new Set(downloaded.map((u) => u.pathname.slice(1)))].sort();
    console.log(`MEASURE update after one changed page: ${downloaded.length} requests, ${bytes} bytes (${paths.join(", ")})`);
    expect(paths).toEqual(expected);
    expect(downloaded).toHaveLength(expected.length); // each once
    expect(downloaded.some((u) => /\/_app\/immutable\//.test(u.pathname) || /cascadia/.test(u.pathname))).toBe(false);
    expect(downloaded.some((u) => u.pathname.startsWith("/api/") && u.pathname !== `/${DATA}`)).toBe(false); // the live API is never fetched (the mirror file of the page is a file of the site)

    // the server goes away: the changed page reads up to date, the pages that did not change are still there
    down = true;
    await page.goto(`${base}/${PAGE}`);
    await expect(page.locator("main")).toContainText(SENTENCE);
    await page.goto(`${base}/wiki/concepts/alpha/`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Alpha concept");
    await page.goto(`${base}/wiki/entities/gamma/`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gamma entity");
    await page.goto(`${base}/`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await prefs(page);
    await expect(page.getByRole("menu")).toContainText("The whole wiki is available offline"); // still the whole wiki, after the update
    await expect(keepItem(page)).toHaveAttribute("aria-checked", "true"); // the setting survives the update
  });

  test("with the setting on, a page added by an update is kept; turned off, nothing is deleted", async ({ page }) => {
    await install(page);
    await prefs(page);
    await keepItem(page).click();
    await expect.poll(async () => (await wikiFiles(page)).length).toBe(10);
    await update(page, out3);
    await expect.poll(async () => await cached(page)).toEqual(expect.arrayContaining([`/${NEW_PAGE}`, `/${NEW_DATA}`])); // new files follow the version
    expect((await wikiFiles(page)).length).toBe(12);

    await prefs(page);
    await keepItem(page).click();
    await expect(keepItem(page)).toHaveAttribute("aria-checked", "false");
    await page.waitForTimeout(500);
    expect((await wikiFiles(page)).length).toBe(12); // turning it off deletes nothing
  });

  test("with the setting off (the default), an update keeps only what was visited", async ({ page }) => {
    await install(page);
    await page.goto(`${base}/wiki/concepts/alpha/`); // visited: kept
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Alpha concept");
    await expect.poll(async () => await cached(page)).toContain("/wiki/concepts/alpha/");
    await update(page, out3);
    const after = await cached(page);
    expect(after).toContain("/wiki/concepts/alpha/");
    for (const p of [`/${NEW_PAGE}`, `/${NEW_DATA}`, `/${PAGE}`, `/${DATA}`, "/search-index.json", "/graph.json", "/tags/", "/api/site/tags.json"]) expect(after, p).not.toContain(p); // never opened: not kept, the new page included
    expect(after.some((p) => p.startsWith("/_app/immutable/"))).toBe(true);
  });
});
