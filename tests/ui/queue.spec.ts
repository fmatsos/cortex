import type { Page } from "@playwright/test";
import { expect, test, mirrorFile } from "./helpers";

// The "Compile queue" page (/queue/) of a `cortex serve` site: the sources waiting, the start, the exact counters while it runs, the summary, and the
// tracking that survives a network failure (it says it is interrupted, and resuming only reads). There is no server here: the answers of /api/compile
// are mocks, and `net.down` makes the GET fail as a lost network would. Service workers are blocked so that a reload never lets one answer.
test.use({ serviceWorkers: "block" });

type Status = { running: boolean; pending: number; done: number; failed: number; current?: { id: string; title: string }; lastError?: string };

async function mock(page: Page, opts: { reads: Status[]; started?: Status; get?: number }) {
  const reads = [...opts.reads];
  const net = { down: false }, posts: string[] = [], gets: number[] = [];
  await page.route("**/api/**", (route) => {
    if (mirrorFile(route.request().url())) return route.fallback();
    const req = route.request(), path = new URL(req.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/methods") return json({ providers: [{ id: "oidc", label: "Authelia" }] });
    if (path === "/api/me") return json({ id: "u1", name: "Ada Lovelace", email: "ada@example.org", provider: "oidc" });
    if (path === "/api/compile" && req.method() === "POST") { posts.push(req.method()); return json(opts.started, 202); }
    if (path === "/api/compile") {
      gets.push(Date.now());
      if (net.down) return route.abort("failed");
      return opts.get && opts.get !== 200 ? json({ error: "no" }, opts.get) : json(reads.length > 1 ? reads.shift() : reads[0]);
    }
    return json({}, 404);
  });
  return { net, posts, gets };
}
const trigger = (page: Page) => page.locator("[data-prefs-trigger]");
const queue = (page: Page) => page.locator("[data-compile-queue]");
const start = (page: Page) => page.getByRole("button", { name: /^(Compile the queue|Compiler la file d'attente) \(\d+\)$|^(Compiling…|Compilation en cours…)$/ });

test("the queue page: the pending count, the start, exact counters and the source in hand while it runs, then the summary and the way back", async ({ page }) => {
  const idle: Status = { running: false, pending: 3, done: 0, failed: 0 };
  const { posts } = await mock(page, {
    reads: [idle, { running: true, pending: 2, done: 1, failed: 0, current: { id: "a2", title: "Deuxième document" } }, { running: false, pending: 1, done: 2, failed: 1, lastError: "a2-bad: compile exited with code 1" }],
    started: { running: true, pending: 3, done: 0, failed: 0, current: { id: "a1", title: "Premier document" } },
  });
  await page.goto("/queue/");
  await expect(page.getByRole("heading", { level: 1, name: /^(Compile queue|File de compilation)$/ })).toBeVisible();
  await expect(queue(page)).toHaveAttribute("data-compile-queue", "idle");
  await expect(queue(page).getByRole("heading", { level: 2 })).toHaveText(/^(3 sources waiting|3 sources en attente)$/);
  await start(page).click();
  expect(posts).toHaveLength(1);
  await expect(queue(page)).toHaveAttribute("data-compile-queue", "running");
  await expect(queue(page)).toContainText("Premier document");
  await expect(queue(page).locator("[data-queue-counters]")).toHaveText(/^(0 compiled, 0 failed, 3 waiting\.|0 compilée\(s\), 0 en échec, 3 en attente\.)$/);
  await expect(queue(page)).not.toContainText("%"); // no percentage: the total moves while sources arrive
  await expect(queue(page).locator("[aria-busy]").first()).toBeVisible(); // an indeterminate mark, not a bar
  await expect(start(page)).toBeDisabled(); // not again while it runs
  // the next reads (every 3 s): one source done, the current one changes
  await expect(queue(page)).toContainText("Deuxième document", { timeout: 10_000 });
  await expect(queue(page).locator("[data-queue-counters]")).toHaveText(/^(1 compiled, 0 failed, 2 waiting\.|1 compilée\(s\), 0 en échec, 2 en attente\.)$/);
  // then it ends: the summary, the last error and where to go on
  await expect(queue(page)).toHaveAttribute("data-compile-queue", "done", { timeout: 10_000 });
  const summary = queue(page).locator("[data-queue-summary]");
  await expect(summary).toContainText(/2 compiled, 1 failed|2 compilée\(s\), 1 en échec/);
  await expect(summary).toContainText("a2-bad");
  await expect(summary).toContainText(/rebuild of the site|reconstruction du site/);
  await expect(queue(page).getByRole("link", { name: /^(Back to the search|Revenir à la recherche)$/ })).toHaveAttribute("href", /\/search\/$/);
  expect(posts).toHaveLength(1);
  await expect(page.locator("[data-compile-notice]")).toHaveCount(0); // the page tells it all: no second notice
  await expect(page.getByRole("status").filter({ hasText: /2 compiled, 1 failed|2 compilée\(s\), 1 en échec/ })).toHaveCount(1); // one live region
});

test("a network failure while a run is followed says it is interrupted, keeps the counters, and resuming only reads (no new start)", async ({ page }) => {
  const running: Status = { running: true, pending: 2, done: 1, failed: 0, current: { id: "a2", title: "Deuxième document" } };
  const { net, posts, gets } = await mock(page, { reads: [{ running: false, pending: 3, done: 0, failed: 0 }, running, running, { running: false, pending: 0, done: 3, failed: 0 }], started: running });
  await page.goto("/queue/");
  await start(page).click();
  await expect(queue(page)).toHaveAttribute("data-compile-queue", "running");
  net.down = true; // the next read (3 s) is lost
  const alert = queue(page).locator("[data-compile-interrupted]");
  await expect(alert).toBeVisible({ timeout: 10_000 });
  await expect(alert).toContainText(/Tracking interrupted|Suivi interrompu/);
  await expect(queue(page).locator("[data-queue-counters]")).toHaveText(/1 compiled|1 compilée/); // the last known counters stay
  await expect(queue(page)).not.toHaveAttribute("data-compile-queue", "done"); // nothing is announced as finished
  await expect(page.getByRole("status").filter({ hasText: /Tracking interrupted|Suivi interrompu/ })).toHaveCount(1);
  const before = gets.length;
  await page.waitForTimeout(3500);
  expect(gets.length).toBe(before); // no more reads on their own: it waits for the visitor
  net.down = false;
  await alert.getByRole("button", { name: /^(Resume tracking|Reprendre le suivi)$/ }).click();
  await expect(alert).toHaveCount(0);
  await expect(queue(page)).toHaveAttribute("data-compile-queue", "done", { timeout: 10_000 }); // re-read: it finished meanwhile
  expect(gets.length).toBeGreaterThan(before);
  expect(posts).toHaveLength(1); // resuming never starts a run
});

test("a probe lost to the network is asked again at the next page view, and the notice and the menu lead to the queue", async ({ page }) => {
  const { net } = await mock(page, { reads: [{ running: false, pending: 2, done: 0, failed: 0 }] });
  net.down = true;
  await page.goto("/search/");
  await expect(trigger(page)).toHaveAccessibleName("Account: Ada Lovelace");
  await trigger(page).click();
  await expect(page.getByRole("menuitem", { name: /^(Sign out|Se déconnecter)$/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^(Open the queue|Ouvrir la file d'attente)$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  net.down = false;
  await page.locator('nav a[href$="/changes/"]').first().evaluate((a: HTMLElement) => a.click()); // a client-side navigation: no reload, the probe is asked again
  await trigger(page).click();
  const open = page.getByRole("menuitem", { name: /^(Open the queue|Ouvrir la file d'attente)$/ });
  await expect(open).toBeVisible();
  await open.click();
  await expect(page).toHaveURL(/\/queue\/$/);
  await expect(queue(page).getByRole("heading", { level: 2 })).toHaveText(/^(2 sources waiting|2 sources en attente)$/);
});

test("the queue page where the server does not say the visitor may (403, a static site: 404) tells it is not available here", async ({ page }) => {
  for (const get of [403, 404]) {
    await page.unrouteAll();
    await mock(page, { reads: [], get });
    await page.goto("/queue/");
    await expect(page.getByText(/The queue is not available here|La file d'attente n'est pas disponible ici/)).toBeVisible();
    await expect(queue(page)).toHaveCount(0);
  }
});

test("the failed additions: each stuck entry shows its link, reason and date, Remove deletes it and says so; the section is absent when the route is", async ({ page }) => {
  let items = [
    { name: "partage-1.url", kind: "url", url: "https://www.01net.com/a/", reason: "HTTP 403", since: "2026-12-10T08:00:00.000Z" },
    { name: "photo.png", kind: "file", since: "2026-12-11T08:00:00.000Z" },
  ];
  const deleted: string[] = [];
  await mock(page, { reads: [{ running: false, pending: 0, done: 0, failed: 0 }] });
  await page.route("**/api/inbox**", (route) => {
    const req = route.request(), name = new URL(req.url()).searchParams.get("name");
    if (req.method() === "DELETE") { deleted.push(name!); items = items.filter((i) => i.name !== name); }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items }) });
  });
  await page.goto("/queue/");
  const section = page.locator("[data-failed-additions]");
  await expect(section.getByRole("listitem")).toHaveCount(2);
  await expect(section).toContainText("https://www.01net.com/a/");
  await expect(section).toContainText("HTTP 403");
  await section.getByRole("button", { name: /01net\.com/ }).click();
  expect(deleted).toEqual(["partage-1.url"]);
  await expect(section.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: /01net\.com/ })).toHaveCount(1);
  await section.getByRole("button", { name: /photo\.png/ }).click();
  await expect(section).toHaveCount(0); // empty: hidden
});
