import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./helpers";

// The upgrade of an instance whose browsers hold the worker and the caches of a static build (what `cortex serve` built before api became
// its default): a space served under /s/veille/, the visitor downloads the whole wiki, the server stops and starts again on the same
// port, now in api mode. The page must show the current content after one reload at most, with no reload loop, the static version's caches
// gone, and a visited page must still open offline.
const cli = join(import.meta.dirname, "../../src/cortex.ts");
const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });

test.describe("a static build upgraded to api mode", () => {
  test.skip(({ isMobile }) => isMobile, "one scenario, real servers: desktop project only");
  test.setTimeout(240_000);

  test("current content, at most one reload, the old caches gone, a visited page offline", async ({ page, context }) => {
    const root = mkdtempSync(join(tmpdir(), "cortex-upgrade-api-"));
    cpSync(join(import.meta.dirname, "fixture"), root, { recursive: true });
    const env = { ...process.env, CORTEX_ROOT: root, CORTEX_REVIEWER: "t" };
    const m = spawnSync("bun", [cli, "space", "migrate", "veille"], { env, cwd: root, encoding: "utf8" });
    expect(m.status, m.stderr).toBe(0);
    const port = await freePort(), origin = `http://127.0.0.1:${port}`, space = `${origin}/s/veille`;
    let server: ChildProcess | undefined;
    // the first export of `serve` takes the export lock of the machine: another export (a parallel test) makes it fail, so try again
    const serve = async (...args: string[]) => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const child = spawn("bun", [cli, "serve", "--port", String(port), ...args], { env, cwd: root, stdio: "ignore" });
        let exited = false;
        child.on("exit", () => { exited = true; });
        for (let i = 0; i < 240 && !exited; i++) {
          if (await fetch(space + "/", { redirect: "manual" }).then((r) => r.status === 200, () => false)) return (server = child);
          await new Promise((r) => setTimeout(r, 250));
        }
        child.kill();
        await new Promise((r) => setTimeout(r, 1500));
      }
      throw new Error("cortex serve did not start");
    };
    const stop = async () => { const s = server; server = undefined; if (!s) return; const gone = new Promise((r) => s.once("exit", r)); s.kill(); await gone; };
    const cacheNames = () => page.evaluate(async () => (await caches.keys()).filter((n) => n.startsWith("cortex-wiki:/s/veille/:")));
    const workers = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname)).catch(() => undefined);
    try {
      await serve("--data", "static"); // the build of the version before the default changed
      await page.goto(space + "/wiki/concepts/alpha/");
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload(); // controlled by the worker
      await page.getByRole("banner").getByRole("button", { name: /^Preferences/ }).click();
      await page.getByRole("menuitem", { name: "Download the whole wiki" }).click();
      await expect.poll(async () => { // the menu may close when the download starts: open it again to read the state
        if (!(await page.getByRole("menu").isVisible())) await page.getByRole("banner").getByRole("button", { name: /^Preferences/ }).click();
        return page.getByRole("menu").innerText();
      }, { timeout: 60_000 }).toContain("The whole wiki is available offline");
      const before = await cacheNames();
      expect(before.length).toBeGreaterThan(0);
      await page.waitForLoadState("networkidle");
      await stop();
      appendFileSync(join(root, "spaces/veille/wiki/concepts/alpha.md"), "\nA narwhal sentence added after the download.\n");

      let loads = 0, mine = 0; // loads of the page, and the reloads this test asks for
      page.on("load", () => loads++);
      await serve(); // the default: api
      let asked = 0;
      await expect.poll(async () => {
        if (Date.now() - asked > 15_000) { asked = Date.now(); await fetch(origin + "/api/sync", { method: "POST" }).catch(() => {}); }
        mine++;
        await page.reload();
        return page.locator("main").innerText();
      }, { timeout: 120_000 }).toContain("narwhal sentence"); // serve swaps its api build in a few seconds after it started
      await page.waitForLoadState("networkidle");
      const reloads = loads;
      await page.waitForTimeout(3000);
      expect(loads, "no reload of its own after the last one: no loop").toBe(reloads);
      expect(loads - mine, "loads the page made by itself (the worker's update): one at most").toBeLessThanOrEqual(1);
      // the worker of the api build replaced the static one and purged its versions
      await expect.poll(async () => (await cacheNames()).filter((n) => before.includes(n))).toEqual([]);
      await expect.poll(workers).toEqual(["/s/veille/"]);
      // a visited page reopens offline
      await page.goto(space + "/wiki/concepts/alpha/");
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Alpha concept");
      await context.setOffline(true);
      await page.goto(space + "/wiki/concepts/alpha/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Alpha concept");
      await expect(page.locator("main")).toContainText("narwhal sentence");
      await context.setOffline(false);
    } finally {
      await stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
