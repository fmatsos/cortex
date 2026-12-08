import type { Page, Route } from "@playwright/test";
import { expect, test, mirrorFile } from "./helpers";

// Lot 4 of the redesign: the rail's full height, readable metadata, "Explore links" from what was found, the capability notices and the error
// page's way out, the floating layers (focus return, one modal at a time, the toast above the phone's bar) and one continuity journey.
// No `cortex serve`: the static export is mapped under `/s/demo/` where a signed-in visitor is needed, and the API answers are mocks.
test.use({ serviceWorkers: "block" });

/** Maps the static export under `/s/demo/` and mocks a signed-in visitor of `demo` (`readOnly`: the space does not take writes). */
async function mount(page: Page, opts: { readOnly?: boolean; signedIn?: boolean; many?: boolean } = {}) {
  const origin = new URL(test.info().project.use.baseURL ?? process.env.CORTEX_UI_BASE!).origin;
  await page.route("**/*", async (route: Route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.continue();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/methods") return json({ providers: [{ id: "oidc", label: "Authelia" }] });
    if (path === "/api/me") return opts.signedIn === false ? json({}, 401) : json({ id: "u1", name: "Ada Lovelace", email: "ada@example.org", provider: "oidc" });
    if (path === "/api/spaces") return json({ spaces: [{ name: "demo", title: null, read_only: !!opts.readOnly, content: ["notes", "resources"] }, ...(opts.many ? [{ name: "veille", title: "Veille", read_only: false, content: ["notes"] }] : [])], canCreate: false, default: "demo" });
    if (/^(\/s\/demo)?\/api\/search$/.test(path)) return json({ hits: [], spaces: ["demo", "veille"] });
    if (path === "/s/demo/share/api") return json({ paths: ["inbox/partage-x.md"] });
    if (/^(\/s\/demo)?\/api\//.test(path) && !mirrorFile(req.url())) return json({}, 404); // the mirror of the site API is a file of the build
    const stat = path.match(/^\/s\/demo(\/.*)$/);
    if (!stat) return route.continue();
    const response = await route.fetch({ url: origin + stat[1] + url.search }).catch(() => undefined);
    if (response) await route.fulfill({ response }).catch(() => {});
  });
}

test.describe("the rail", () => {
  test.skip(({ isMobile }) => isMobile, "desktop project only");
  test("its border and its background run the whole height of the page, not the height of its links", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tags/");
    const rail = page.locator(".rail");
    await expect(rail).toBeVisible();
    const header = (await page.getByRole("banner").boundingBox())!.height;
    const box = (await rail.boundingBox())!;
    expect(box.height, "the bordered element is at least the viewport minus the header").toBeGreaterThanOrEqual(900 - header - 1);
    expect(box.y + box.height, "and reaches the bottom of the viewport").toBeGreaterThanOrEqual(900 - 1);
    const style = await rail.evaluate((el) => { const cs = getComputedStyle(el); return { border: cs.borderRightWidth, bg: cs.backgroundColor }; });
    expect(style.border).toBe("1px");
    expect(style.bg).not.toBe("rgba(0, 0, 0, 0)");
    const nav = (await page.getByRole("navigation", { name: "Main navigation", exact: true }).boundingBox())!;
    expect(nav.height, "the links are shorter than the rail").toBeLessThan(box.height);
  });
});

test.describe("readable metadata", () => {
  test.skip(({ isMobile }) => isMobile, "fine pointer: desktop project only");
  test("the provenance and the reasons of related pages are 14 px, visible without a touch screen, and read once", async ({ page }) => {
    await page.goto("/wiki/syntheses/overview/");
    expect(await page.evaluate(() => matchMedia("(pointer: fine)").matches)).toBe(true);
    const reasons = page.locator("aside [data-reasons]");
    await expect(reasons.first()).toBeVisible();
    await expect(reasons.first()).toHaveAttribute("aria-hidden", "true");
    expect(await reasons.first().evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
    const link = page.locator("aside a:has([data-reasons])").first();
    const snapshot = await link.ariaSnapshot();
    const shown = (await reasons.first().innerText()).split(" · ")[0];
    expect(snapshot.split(shown).length - 1, "the reason is in the accessible name once").toBe(1);
    // the provenance labels and the trust wording
    for (const dt of await page.locator("aside section dt").all()) expect(await dt.evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
  });

  test("the review date is written in the header, not only in a title", async ({ page }) => {
    await page.goto("/wiki/concepts/alpha/");
    const trust = page.locator("article header span[title]").filter({ hasText: /reviewed|relue|review|relire/i });
    if (!(await trust.count())) test.skip(true, "this fixture does not carry the review feature");
    await expect(trust.first()).toBeVisible();
    expect(await trust.first().evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
  });

  test("no horizontal overflow at 320 px (200 percent zoom of a 640 px window) on the article", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/wiki/syntheses/overview/");
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth)).toBe(true);
  });
});

test.describe("Explore links from a result", () => {
  test("a result row carries the action, beside the title link and never inside it, and it opens the graph on that page", async ({ page }) => {
    await page.goto("/search/?q=alpha");
    const open = page.locator("[data-row-action=open]").first();
    await expect(open).toBeVisible();
    const explore = page.locator("[data-row-action=explore]").first();
    await expect(explore).toBeVisible();
    expect(await explore.evaluate((el) => !el.closest("a[data-row-action=open]"))).toBe(true);
    expect(await open.evaluate((el) => !el.querySelector("[data-row-action]"))).toBe(true);
    await expect(explore).toHaveAccessibleName(/^(Explore links|Explorer les liens)$/); // the same name as everywhere
    await expect(explore).toHaveAccessibleDescription(await open.innerText()); // the page it is about
    await expect(explore).toHaveAttribute("href", /\/graph\/\?focus=[^&]+$/);
    await explore.click();
    await expect(page).toHaveURL(/\/graph\/\?focus=/);
  });

  test("the article offers the same action, under the same name", async ({ page }) => {
    await page.goto("/wiki/concepts/alpha/");
    const menu = page.getByRole("button", { name: /^(Actions)$/ });
    if (await menu.isVisible()) await menu.click(); // a phone groups the secondary actions behind "Actions"
    await expect(page.getByRole("main").getByRole("link", { name: /^(Explore links|Explorer les liens)$/ }).first()).toHaveAttribute("href", /\/graph\/\?focus=concepts\/alpha$/);
  });
});

test.describe("capability notices", () => {
  test("a static copy: the add and the queue pages say they need an account, the account page says there is no server", async ({ page }) => {
    await page.goto("/add/");
    await expect(page.locator("[data-capability=signed-out]")).toBeVisible();
    await page.goto("/queue/");
    await expect(page.locator("[data-capability=signed-out]")).toBeVisible();
    await page.goto("/account/");
    await expect(page.locator("[data-capability=no-server]")).toBeVisible();
  });

  test("a read-only space: the add and the queue pages say so", async ({ page }) => {
    await mount(page, { readOnly: true });
    await page.goto("/s/demo/add/");
    await expect(page.locator("[data-capability=read-only]")).toContainText(/read-only|lecture seule/);
    await page.goto("/s/demo/queue/");
    await expect(page.locator("[data-capability=read-only]")).toContainText(/read-only|lecture seule/);
  });

  test("signed out of a server: the add page says so", async ({ page }) => {
    await mount(page, { signedIn: false });
    await page.goto("/s/demo/add/");
    await expect(page.locator("[data-capability=signed-out]")).toBeVisible();
  });
});

test("the error page keeps its way out: the home page and the other entries, in its panel", async ({ page, errors }) => {
  const res = await page.goto("/no/such/page/");
  expect(res?.status()).toBe(404);
  const panel = page.locator("[data-state-panel]");
  await expect(panel).toBeVisible();
  for (const to of ["/", "tags/", "log/", "graph/"]) await expect(panel.locator(`a[href$="${to}"]`).first()).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0); // an unknown address is not an incident
  errors.splice(0, errors.length, ...errors.filter((e) => !(e.includes("status of 404") && e.includes("/no/such/page/"))));
});

test.describe("floating layers", () => {
  test("the assistant gives the focus back to its toggle when it closes, by Escape and by the toggle", async ({ page }) => {
    await page.route("**/api/ask", (route) => route.fulfill({ status: 204 }));
    await page.goto("/graph");
    const toggle = page.locator("#assistant-toggle");
    await toggle.click();
    await expect(page.locator("#assistant-panel")).toBeVisible();
    await page.locator("#assistant-q").focus();
    await page.keyboard.press("Escape");
    await expect(page.locator("#assistant-panel")).toBeHidden();
    await expect(toggle).toBeFocused();
    // the keyboard shortcut closes it from inside the panel: the focus goes to the toggle too
    await toggle.click();
    await expect(page.locator("#assistant-panel")).toBeVisible();
    await page.locator("#assistant-q").focus();
    await page.keyboard.press("Control+i");
    await expect(page.locator("#assistant-panel")).toBeHidden();
    await expect(toggle).toBeFocused();
  });

  test("the search palette closes on Escape and the focus is back in the field", async ({ page }) => {
    await page.goto("/"); // the large field of the home page: a phone header has none
    const field = page.getByRole("combobox").first();
    await field.click();
    await field.fill("alpha");
    await expect(page.getByRole("option").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(field).toBeFocused();
    // from a control of the panel (a filter chip): closed too, and the focus goes back to the field
    await field.fill("alpha");
    await expect(page.getByRole("option").first()).toBeVisible();
    const inside = page.getByRole("listbox").locator("xpath=..").getByRole("button").first();
    if (await inside.count()) {
      await inside.focus();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("option")).toHaveCount(0);
      await expect(field).toBeFocused();
    }
  });

  test("a modal closes the auto popover that was open, and a second modal never stacks over the first", async ({ page }) => {
    await page.goto("/design-system/");
    await page.locator("#menu-demo").click();
    await expect(page.locator(":popover-open")).toHaveCount(1);
    await page.locator("#dialog-demo").evaluate((el: HTMLElement) => el.click()); // from script: what a shortcut would do
    await expect(page.locator("dialog:modal")).toHaveCount(1);
    await expect(page.locator(":popover-open")).toHaveCount(0);
    await page.locator("#sheet-demo").evaluate((el: HTMLElement) => el.click());
    await expect(page.locator("dialog:modal")).toHaveCount(1);
    await expect(page.locator("dialog:modal")).toHaveAttribute("data-sheet", "");
  });

  test("a phone's More sheet and the space switcher are never open together", async ({ page }) => {
    test.skip(!test.info().project.use.isMobile, "phone only");
    await mount(page, { many: true });
    await page.goto("/s/demo/");
    const switcher = page.getByRole("banner").getByRole("button", { name: /Switch space|Changer d'espace/ });
    await expect(switcher).toBeVisible();
    const more = page.getByRole("navigation", { name: "Main navigation, phone" }).getByRole("button", { name: "More" });
    // the switcher is open, the More sheet is asked for (from script: the page behind a modal cannot be touched)
    await switcher.click();
    await expect(page.locator(":popover-open")).toHaveCount(1);
    await more.evaluate((el: HTMLElement) => el.click());
    await expect(page.locator("dialog:modal")).toHaveCount(1);
    await expect(page.locator(":popover-open")).toHaveCount(0);
    // the sheet is open, the switcher is asked for: it stays closed
    await switcher.evaluate((el: HTMLElement) => el.click());
    await expect(page.locator(":popover-open")).toHaveCount(0);
    await expect(page.locator("dialog:modal")).toHaveCount(1);
  });

  test("the offline toast rides above the phone's bottom bar", async ({ page }) => {
    test.skip(!test.info().project.use.isMobile, "phone only");
    await page.goto("/graph");
    const toast = page.locator("[popover=manual][aria-hidden=true]");
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("offline"))); // once the page is hydrated, the first ones have no listener yet
      await expect(toast).toBeVisible({ timeout: 500 });
    }).toPass();
    const bar = (await page.getByRole("navigation", { name: "Main navigation, phone" }).boundingBox())!;
    const box = (await toast.boundingBox())!;
    expect(box.y + box.height, "the toast ends above the bar").toBeLessThanOrEqual(bar.y);
  });
});

test.describe("the build notice", () => {
  test("it stays clear of the phone's bottom bar, and its buttons are 44 px on a touch screen", async ({ page }) => {
    test.skip(!test.info().project.use.isMobile, "phone only");
    let building = true;
    await page.route("**/api/status", (route) => route.fulfill({ contentType: "application/json", headers: { "cache-control": "no-store" }, body: JSON.stringify({ building, ...(building && { since: new Date().toISOString() }), last: { at: new Date().toISOString(), ok: true, ms: 4000 } }) }));
    await page.goto("/graph");
    await expect(page.locator("[data-build-status=building]")).toBeVisible({ timeout: 10_000 });
    building = false;
    const notice = page.locator("[data-build-status=updated]");
    await expect(notice).toBeVisible({ timeout: 15_000 });
    const bar = (await page.getByRole("navigation", { name: "Main navigation, phone" }).boundingBox())!;
    const box = (await notice.boundingBox())!;
    expect(box.y + box.height, "the notice ends above the bar").toBeLessThanOrEqual(bar.y);
    for (const b of await notice.getByRole("button").all()) {
      const h = await b.evaluate((el) => { const r = el.getBoundingClientRect(), a = getComputedStyle(el, "::after"); return Math.max(r.height, parseFloat(a.height) || 0); });
      expect(h, "a touch target of 44 px").toBeGreaterThanOrEqual(43);
    }
  });
});

test.describe("the rail beside the docked assistant", () => {
  test.skip(({ isMobile }) => isMobile, "desktop project only");
  test("at 1280 px with the assistant docked, the rail keeps its border and runs the whole height", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.route("**/api/ask", (route) => route.fulfill({ status: 204 }));
    await page.goto("/tags/");
    await page.locator("#assistant-toggle").click();
    await expect(page.locator("#assistant-panel")).toBeVisible();
    const rail = page.locator(".rail");
    const header = (await page.getByRole("banner").first().boundingBox())!.height;
    const box = (await rail.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(800 - header - 1);
    expect(await rail.evaluate((el) => getComputedStyle(el).borderRightWidth)).toBe("1px");
    const nav = (await page.getByRole("navigation", { name: "Main navigation", exact: true }).boundingBox())!;
    expect(nav.width, "the icons-only rail does not grow").toBeLessThan(64);
  });
});

test("continuity: a search with no result offers to add, and the receipt leads back to that very search", async ({ page }) => {
  await mount(page);
  await page.goto("/s/demo/search/?q=zzzzqqq");
  const add = page.locator("[data-search-add]");
  await expect(add).toBeVisible();
  await add.click();
  await expect(page).toHaveURL(/\/s\/demo\/add\/\?back=/);
  const note = page.getByRole("tabpanel", { name: "Note" });
  await note.getByLabel(/^(Title|Titre)$/).fill("Idée");
  await note.getByLabel(/^(Text|Texte)$/).fill("Texte");
  await note.getByRole("button", { name: /^(Add the note|Ajouter la note)$/ }).click();
  const receipt = page.locator("[data-capture-receipt]");
  await expect(receipt).toBeVisible();
  const back = receipt.getByRole("link", { name: /^(Back to the search|Revenir à la recherche)$/ });
  await expect(back).toHaveAttribute("href", "/s/demo/search/?q=zzzzqqq");
  await back.click();
  await expect(page).toHaveURL(/\/s\/demo\/search\/\?q=zzzzqqq$/);
  await expect(page.getByRole("combobox").first()).toHaveValue("zzzzqqq");
});

test("continuity with a scope: across spaces, nothing found offers to add and the receipt leads back with the query and the scope", async ({ page }) => {
  await mount(page, { many: true });
  await page.goto("/s/demo/search/?q=zzzzqqq&spaces=all");
  const add = page.locator("[data-search-add]");
  await expect(add).toBeVisible();
  await add.click();
  const note = page.getByRole("tabpanel", { name: "Note" });
  await note.getByLabel(/^(Title|Titre)$/).fill("Idée");
  await note.getByLabel(/^(Text|Texte)$/).fill("Texte");
  await note.getByRole("button", { name: /^(Add the note|Ajouter la note)$/ }).click();
  await expect(page.locator("[data-capture-receipt]").getByRole("link", { name: /^(Back to the search|Revenir à la recherche)$/ })).toHaveAttribute("href", "/s/demo/search/?q=zzzzqqq&spaces=all");
});
