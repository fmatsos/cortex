import type { Page, Route } from "@playwright/test";
import { expect, test } from "./helpers";

// A share received from another Android app: the native plugin is faked (`window.Capacitor.Plugins.ShareIn`, what the bridge exports), the site is mapped under
// `/s/demo/` as in add.spec.ts. The panel above the tabs is prefilled, sends ONE JSON share and one multipart request, and never touches the saved drafts.
test.use({ serviceWorkers: "block" });

async function mount(page: Page) {
  const origin = new URL(test.info().project.use.baseURL ?? process.env.CORTEX_UI_BASE!).origin;
  const shares: { type: string; body: string }[] = [];
  await page.route("**/*", async (route: Route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.continue();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/methods") return json({ providers: [{ id: "oidc", label: "Authelia" }] });
    if (path === "/api/me") return json({ id: "u1", name: "Ada Lovelace", email: "ada@example.org", provider: "oidc" });
    if (path === "/api/spaces") return json({ spaces: [{ name: "demo", title: null, read_only: false, content: ["notes", "resources"] }], canCreate: false, default: "demo" });
    if (path === "/s/demo/share/api") { shares.push({ type: req.headers()["content-type"] ?? "", body: req.postDataBuffer()?.toString("latin1") ?? "" }); return json({ paths: ["inbox/x.md"] }); }
    if (path === "/received/doc.pdf") return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4 test" });
    if (/^(\/s\/demo)?\/api\//.test(path)) return json({}, 404);
    const stat = path.match(/^\/s\/demo(\/.*)$/);
    if (!stat) return route.continue();
    const response = await route.fetch({ url: origin + stat[1] + url.search }).catch(() => undefined);
    if (response) await route.fulfill({ response }).catch(() => {});
  });
  return shares;
}

test("a share from another app fills a panel above the tabs, sends one JSON share and the files, and leaves the drafts alone", async ({ page }) => {
  const shares = await mount(page);
  const consumed: number[] = [];
  await page.exposeFunction("recordConsume", () => consumed.push(1));
  await page.addInitScript(() => {
    const share = { id: 1, title: "A post", text: "Worth keeping https://www.linkedin.com/posts/x", files: [{ name: "doc.pdf", type: "application/pdf", path: "/received/doc.pdf" }], skipped: [] };
    (window as unknown as { Capacitor: unknown }).Capacitor = { Plugins: { ShareIn: {
      getPending: async () => ({ share }), consume: async () => { void (window as unknown as { recordConsume(): void }).recordConsume(); }, addListener: () => ({}),
    } } };
    try { localStorage.setItem("cortex:add-resource@demo", JSON.stringify({ url: "https://saved.example/draft", why: "my draft" })); } catch { /* the check below tells */ }
  });
  await page.goto("/s/demo/add/");
  const panel = page.locator("[data-incoming-share]");
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel(/^(Link|Lien)$/)).toHaveValue("https://www.linkedin.com/posts/x");
  await expect(panel.getByLabel(/^(Text|Texte)$/)).toHaveValue("Worth keeping");
  await expect(panel.getByText("doc.pdf")).toBeVisible();
  await expect(panel.locator("[data-walled]")).toBeEmpty(); // there is a text: nothing to warn about
  await panel.getByLabel(/^(Why I keep it|Pourquoi je la garde)/).fill("because");
  await panel.getByRole("button", { name: /^(Send|Envoyer)$/ }).click();
  await expect(page.locator("[data-capture-receipt]")).toBeVisible();

  const json = shares.find((s) => s.type.startsWith("application/json")), multipart = shares.find((s) => s.type.startsWith("multipart/form-data"));
  expect(JSON.parse(json!.body)).toEqual({ title: "A post", text: "Worth keeping", url: "https://www.linkedin.com/posts/x", note: "because" });
  expect(multipart!.body).toContain('filename="doc.pdf"');
  expect(multipart!.body).toContain("%PDF-1.4 test");
  expect(consumed.length).toBeGreaterThan(0);
  // the saved draft of the Resource tab is untouched
  await page.getByRole("button", { name: /^(Add something else|Ajouter autre chose)/ }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("tab", { name: /^(Resource|Ressource)$/ }).click();
  await expect(page.getByRole("tabpanel", { name: /^(Resource|Ressource)$/ }).getByLabel(/^(Link|Lien)$/)).toHaveValue("https://saved.example/draft");
});
