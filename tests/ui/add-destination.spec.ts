import type { Page, Route } from "@playwright/test";
import { expect, test } from "./helpers";

// The Add page's destination, receipt and protected drafts (lot 2 of the redesign). No `cortex serve` here: the static export (served at the root) is
// mapped under `/s/demo/` and the API answers are mocks. Four spaces: `demo` (notes and resources), `veille` (resources only), `notes` (notes only) and
// `archives` (read-only), so that the destination offered for each tab can be checked. Service workers are blocked so that a reload never lets one answer.
test.use({ serviceWorkers: "block" });

type Share = { space: string; type: string; body: string };
type Reply = { status: number; text?: string };
const SPACES = [
  { name: "demo", title: null, read_only: false, content: ["notes", "resources"] },
  { name: "veille", title: "Veille IA", read_only: false, content: ["resources"] },
  { name: "notes", title: "Réunions", read_only: false, content: ["notes"] },
  { name: "archives", title: "Archives", read_only: true, content: ["notes", "resources"] },
];

/** `answer(n, share)` decides the n-th share request's reply (default 200). */
async function mount(page: Page, opts: { spaces?: unknown[] | null; answer?: (n: number, s: Share) => Reply | undefined } = {}) {
  const origin = new URL(test.info().project.use.baseURL ?? process.env.CORTEX_UI_BASE!).origin;
  const shares: Share[] = [];
  await page.route("**/*", async (route: Route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.continue();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/methods") return json({ providers: [{ id: "oidc", label: "Authelia" }] });
    if (path === "/api/me") return json({ id: "u1", name: "Ada Lovelace", email: "ada@example.org", provider: "oidc" });
    if (path === "/api/spaces") return opts.spaces === null ? json({}, 404) : json({ spaces: opts.spaces ?? SPACES, canCreate: false, default: "demo" });
    const sent = path.match(/^(?:\/s\/([a-z0-9-]+))?\/share\/api$/);
    if (sent && req.method() === "POST") {
      const share = { space: sent[1] ?? "", type: req.headers()["content-type"] ?? "", body: req.postDataBuffer()?.toString("utf8") ?? "" };
      shares.push(share);
      const reply = opts.answer?.(shares.length, share);
      return reply ? route.fulfill({ status: reply.status, contentType: "text/plain", body: reply.text ?? "" }) : json({ paths: ["inbox/partage-x.md"] });
    }
    if (/^(\/s\/[a-z0-9-]+)?\/api\//.test(path)) return json({}, 404);
    const stat = path.match(/^\/s\/demo(\/.*)$/);
    if (!stat) return route.continue();
    const response = await route.fetch({ url: origin + stat[1] + url.search }).catch(() => undefined);
    if (response) await route.fulfill({ response }).catch(() => {});
  });
  return { shares, json: () => shares.map((s) => JSON.parse(s.body)) };
}

const FIELDS = { title: /^(Title|Titre)$/, body: /^(Text|Texte)$/ };
const notePanel = (page: Page) => page.getByRole("tabpanel", { name: "Note" });
const resourcePanel = (page: Page) => page.getByRole("tabpanel", { name: /^(Resource|Ressource)$/ });
const change = (panel: ReturnType<Page["getByRole"]>) => panel.getByRole("button", { name: /^(Change the destination|Changer la destination)/ });
const draftOf = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);

test("Add: the destination is named, only compatible spaces are offered, and the share goes to the chosen one", async ({ page }) => {
  const { shares, json } = await mount(page);
  await page.goto("/s/demo/add/");
  const note = notePanel(page);
  await expect(note.locator("[data-destination]")).toContainText("demo");
  await note.getByLabel(FIELDS.title).fill("Compte rendu");
  await note.getByLabel(FIELDS.body).fill("Décisions de la réunion");

  // a note: the spaces that hold notes and are not read-only (not the resources-only one, not the read-only one)
  await change(note).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("radio", { name: /demo/ })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: /Réunions/ })).toBeVisible();
  await expect(dialog.getByText(/Veille IA|Archives/)).toHaveCount(0);
  await dialog.getByRole("radio", { name: /Réunions/ }).check();
  await dialog.getByRole("button", { name: /^(Use this destination|Utiliser cette destination)$/ }).click();
  await expect(note.locator("[data-destination]")).toContainText("Réunions");
  await expect(note.getByText(/Your draft now goes to Réunions|Votre brouillon est maintenant destiné à Réunions/)).toBeVisible(); // told, not silent

  // the draft follows: kept under the new destination, no longer under the old one
  expect(JSON.parse((await draftOf(page, "cortex:add-note@notes"))!)).toMatchObject({ title: "Compte rendu" });
  expect(await draftOf(page, "cortex:add-note@demo")).toBeNull();

  await note.getByRole("button", { name: /^(Add the note|Ajouter la note)$/ }).click();
  const receipt = page.locator("[data-capture-receipt]");
  await expect(receipt).toContainText(/Received in Réunions, waiting for compilation|Reçu dans Réunions, en attente de compilation/);
  expect(shares.map((s) => s.space)).toEqual(["notes"]); // POST /s/notes/share/api, not the page's space
  expect(json()).toEqual([{ title: "Compte rendu", text: "Décisions de la réunion", note: "", as: "note" }]);
  await expect(receipt).not.toContainText(/searchable|consultable/i); // never presented as already found
  await expect(receipt.getByRole("link", { name: /^(See the queue|Voir la file d'attente)$/ })).toHaveAttribute("href", /\/s\/notes\/queue\/$/); // that space's own queue
  expect(await draftOf(page, "cortex:add-note@notes")).toBeNull();

  // a resource: the spaces that hold resources (demo and Veille IA), the Réunions note space is not offered
  await page.getByRole("tab", { name: /^(Resource|Ressource)$/ }).click();
  const resource = resourcePanel(page);
  await change(resource).click();
  await expect(page.getByRole("dialog").getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("dialog").getByRole("radio", { name: /Veille IA/ })).toBeVisible();
  await expect(page.getByRole("dialog").getByText("Réunions")).toHaveCount(0);
});

test("Add: changing the destination to a space that has its own draft asks, and neither choice destroys a draft without being asked", async ({ page }) => {
  await mount(page);
  await page.goto("/s/demo/add/");
  await page.evaluate(() => localStorage.setItem("cortex:add-note@notes", JSON.stringify({ title: "Autre brouillon", body: "Celui de Réunions", why: "" })));
  const note = notePanel(page);
  await note.getByLabel(FIELDS.title).fill("Mon brouillon");
  await note.getByLabel(FIELDS.body).fill("Écrit dans demo");

  const pick = async (name: RegExp) => {
    await change(note).click();
    await page.getByRole("dialog").getByRole("radio", { name }).check();
    await page.getByRole("dialog").getByRole("button", { name: /^(Use this destination|Utiliser cette destination)$/ }).click();
  };
  await pick(/Réunions/);
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText(/Réunions already has a draft|Réunions a déjà un brouillon/);
  await ask.getByRole("button", { name: /^(Open its draft|Ouvrir son brouillon)$/ }).click();
  await expect(note.getByLabel(FIELDS.title)).toHaveValue("Autre brouillon");
  // opened: mine stays kept for demo, Réunions' own is untouched
  expect(JSON.parse((await draftOf(page, "cortex:add-note@demo"))!)).toMatchObject({ title: "Mon brouillon" });
  expect(JSON.parse((await draftOf(page, "cortex:add-note@notes"))!)).toMatchObject({ title: "Autre brouillon" });

  // back to demo: both have text again; keeping what is on screen replaces demo's draft and moves it (Réunions' is removed)
  await pick(/demo/);
  await page.getByRole("dialog").getByRole("button", { name: /^(Keep my text|Garder mon texte)$/ }).click();
  await expect(note.getByLabel(FIELDS.title)).toHaveValue("Autre brouillon");
  expect(JSON.parse((await draftOf(page, "cortex:add-note@demo"))!)).toMatchObject({ title: "Autre brouillon" });
  expect(await draftOf(page, "cortex:add-note@notes")).toBeNull();

  // cancelling the question changes nothing
  await page.evaluate(() => localStorage.setItem("cortex:add-note@notes", JSON.stringify({ title: "Encore", body: "x", why: "" })));
  await pick(/Réunions/);
  await page.getByRole("dialog").getByRole("button", { name: /^(Cancel|Annuler)$/ }).click();
  await expect(note.locator("[data-destination]")).toContainText("demo");
  await expect(note.getByLabel(FIELDS.title)).toHaveValue("Autre brouillon");
});

test("Add: the receipt leads to the queue and back to the search the visitor came from", async ({ page }) => {
  await mount(page);
  await page.goto("/s/demo/add/?back=" + encodeURIComponent("/s/demo/search/?q=memoire&spaces=all"));
  const note = notePanel(page);
  await note.getByLabel(FIELDS.title).fill("Idée");
  await note.getByLabel(FIELDS.body).fill("Texte");
  await note.getByRole("button", { name: /^(Add the note|Ajouter la note)$/ }).click();
  const receipt = page.locator("[data-capture-receipt]");
  await expect(receipt).toContainText(/waiting for compilation|en attente de compilation/);
  await expect(receipt.getByRole("link", { name: /^(See the queue|Voir la file d'attente)$/ })).toHaveAttribute("href", /\/s\/demo\/queue\/$/);
  await expect(receipt.getByRole("link", { name: /^(Back to the search|Revenir à la recherche)$/ })).toHaveAttribute("href", "/s/demo/search/?q=memoire&spaces=all");
  await receipt.getByRole("button", { name: /^(Add something else|Ajouter autre chose)$/ }).click();
  await expect(note.getByLabel(FIELDS.title)).toHaveValue("");
  await expect(receipt).toHaveCount(0);
});

test("Add > Note: importing a .md over text asks first; keeping the note leaves it as it was", async ({ page }) => {
  await mount(page);
  await page.goto("/s/demo/add/");
  const note = notePanel(page), body = note.getByLabel(FIELDS.body);
  const file = { name: "idee.md", mimeType: "text/markdown", buffer: Buffer.from("# Titre du fichier\n\nCorps du fichier\n") };
  await body.fill("Ma note");
  await note.locator('input[type="file"]:not([multiple])').setInputFiles(file);
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText(/Replace your text\?|Remplacer votre texte ?/);
  await ask.getByRole("button", { name: /^(Keep my note|Garder ma note)$/ }).click();
  await expect(body).toHaveValue("Ma note");
  await expect(note.getByLabel(FIELDS.title)).toHaveValue("");
  // Escape is the same answer
  await note.locator('input[type="file"]:not([multiple])').setInputFiles(file);
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(body).toHaveValue("Ma note");
  // empty body: no question
  await body.fill("");
  await note.locator('input[type="file"]:not([multiple])').setInputFiles(file);
  await expect(body).toHaveValue("Corps du fichier\n");
  await expect(ask).toHaveCount(0);
});

test("Add: a browser that refuses to keep the draft says so; attached files are said not to be kept", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = function () { throw new DOMException("full", "QuotaExceededError"); };
  });
  await mount(page);
  await page.goto("/s/demo/add/");
  const note = notePanel(page);
  await expect(note.getByText(/refuses to keep the draft|refuse de conserver le brouillon/)).toHaveCount(0);
  await note.getByLabel(FIELDS.body).fill("Du texte");
  await expect(note.getByText(/refuses to keep the draft|refuse de conserver le brouillon/)).toBeVisible();
  await expect(note.getByText(/Attached files are not kept|Les fichiers joints ne sont pas conservés/)).toHaveCount(0);
  await note.locator('input[type="file"][multiple]').setInputFiles({ name: "devis.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 x") });
  await expect(note.getByText(/Attached files are not kept|Les fichiers joints ne sont pas conservés/)).toBeVisible();
  // the resource tab keeps its own draft the same way
  await page.getByRole("tab", { name: /^(Resource|Ressource)$/ }).click();
  await resourcePanel(page).getByLabel(/^(Link|Lien)$/).fill("https://example.org/x");
  await expect(resourcePanel(page).getByText(/refuses to keep the draft|refuse de conserver le brouillon/)).toBeVisible();
});

test("Add > Resource: the link and the note are a draft per destination", async ({ page }) => {
  await mount(page);
  await page.goto("/s/demo/add/");
  await page.getByRole("tab", { name: /^(Resource|Ressource)$/ }).click();
  const panel = resourcePanel(page);
  await panel.getByLabel(/^(Link|Lien)$/).fill("https://example.org/a-lire");
  await panel.getByLabel(/^(Why I keep it|Pourquoi je la garde)/).fill("pour la veille");
  await page.reload();
  await page.getByRole("tab", { name: /^(Resource|Ressource)$/ }).click();
  await expect(panel.getByLabel(/^(Link|Lien)$/)).toHaveValue("https://example.org/a-lire");
  await expect(panel.getByLabel(/^(Why I keep it|Pourquoi je la garde)/)).toHaveValue("pour la veille");
  await change(panel).click();
  await page.getByRole("dialog").getByRole("radio", { name: /Veille IA/ }).check();
  await page.getByRole("dialog").getByRole("button", { name: /^(Use this destination|Utiliser cette destination)$/ }).click();
  expect(JSON.parse((await draftOf(page, "cortex:add-resource@veille"))!)).toMatchObject({ url: "https://example.org/a-lire", why: "pour la veille" });
  expect(await draftOf(page, "cortex:add-resource@demo")).toBeNull();
});

test("Add > Resource: after a partial failure, sending again sends only what failed", async ({ page, errors }) => {
  // the link is accepted, the files are refused once (415), then accepted
  const { shares } = await mount(page, { answer: (n, s) => (s.type.includes("multipart") && n === 2 ? { status: 415, text: "a .exe file is not accepted" } : undefined) });
  await page.goto("/s/demo/add/");
  await page.getByRole("tab", { name: /^(Resource|Ressource)$/ }).click();
  const panel = resourcePanel(page);
  await panel.getByLabel(/^(Link|Lien)$/).fill("https://example.org/article");
  await panel.getByLabel(/^(Why I keep it|Pourquoi je la garde)/).fill("à garder");
  await panel.locator('input[type="file"]').setInputFiles({ name: "rapport.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 x") });
  await panel.getByRole("button", { name: /^(Add the resource|Ajouter la ressource)$/ }).click();

  const receipt = page.locator("[data-capture-receipt]");
  await expect(receipt).toHaveAttribute("data-capture-receipt", "partial");
  await expect(receipt).toContainText("https://example.org/article"); // accepted
  await expect(receipt).toContainText("a .exe file is not accepted"); // refused, with its reason
  await expect(panel.getByText("rapport.pdf")).toBeVisible(); // still in the form
  await expect(panel.getByLabel(/^(Link|Lien)$/)).toHaveValue(""); // the link that went is not sent again
  expect(shares.map((s) => s.type.split(";")[0])).toEqual(["application/json", "multipart/form-data"]);

  await panel.getByRole("button", { name: /^(Add the resource|Ajouter la ressource)$/ }).click();
  await expect(receipt).toHaveAttribute("data-capture-receipt", "received");
  expect(shares.map((s) => s.type.split(";")[0])).toEqual(["application/json", "multipart/form-data", "multipart/form-data"]); // no second link request
  await expect(receipt).toContainText("https://example.org/article");
  await expect(receipt).toContainText(/1 file added|1 fichier ajouté/);
  errors.splice(0, errors.length, ...errors.filter((e) => !/status of 415/.test(e))); // the refusal is the test's own, the browser logs it
});

test("Add: a site without a list of spaces (a space served alone) has no destination to choose and sends to its own share route", async ({ page }) => {
  const { shares } = await mount(page, { spaces: null });
  await page.goto("/add/");
  const note = notePanel(page);
  await expect(note.getByLabel(FIELDS.title)).toBeVisible();
  await expect(page.locator("[data-destination]")).toHaveCount(0);
  await note.getByLabel(FIELDS.title).fill("Idée");
  await note.getByLabel(FIELDS.body).fill("Texte");
  expect(JSON.parse((await draftOf(page, "cortex:add-note"))!)).toMatchObject({ title: "Idée" }); // the key of before the destinations
  await note.getByRole("button", { name: /^(Add the note|Ajouter la note)$/ }).click();
  await expect(page.locator("[data-capture-receipt]")).toBeVisible();
  expect(shares.map((s) => s.space)).toEqual([""]);
});
