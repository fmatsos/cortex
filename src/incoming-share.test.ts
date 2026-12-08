import { afterEach, expect, test } from "bun:test";
import { consumeShare, hasContent, listenForShares, parseIncoming, readFiles } from "../site/src/lib/incoming-share";

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window };
afterEach(() => { if (saved.window === undefined) delete g.window; else g.window = saved.window; });

test("a link at the end of the text is taken out of it (an Android share)", () => {
  const s = parseIncoming({ title: " A post ", text: "Great read https://example.org/a?b=1" });
  expect(s).toMatchObject({ title: "A post", url: "https://example.org/a?b=1", text: "Great read", walled: false });
});

test("a link inside the text stays there; a text that is only an address is the link", () => {
  expect(parseIncoming({ text: "see https://example.org/a and more" })).toMatchObject({ url: "", text: "see https://example.org/a and more" });
  expect(parseIncoming({ text: "  https://example.org/a \n" })).toMatchObject({ url: "https://example.org/a", text: "" });
});

test("an explicit url wins, and is not repeated at the end of the text", () => {
  expect(parseIncoming({ url: "https://example.org/a", text: "note https://example.org/a" })).toMatchObject({ url: "https://example.org/a", text: "note" });
  expect(parseIncoming({ url: "https://example.org/a", text: "other text" })).toMatchObject({ url: "https://example.org/a", text: "other text" });
});

test("walled: a link of a site that needs a login, with no text", () => {
  for (const u of ["https://www.linkedin.com/posts/x", "https://m.facebook.com/p/1", "https://x.com/a/status/1", "https://old.reddit.com/r/a"]) expect(parseIncoming({ text: u }).walled, u).toBe(true);
  expect(parseIncoming({ text: "the post text https://www.linkedin.com/posts/x" }).walled).toBe(false);
  expect(parseIncoming({ text: "https://example.org/a" }).walled).toBe(false);
  expect(parseIncoming({ text: "https://notlinkedin.com/a" }).walled).toBe(false);
});

test("files only, and empty", () => {
  const files = [{ name: "a.pdf", type: "application/pdf", path: "/cache/shared/a.pdf" }, { name: "b.png", type: "image/png", path: "" }];
  const s = parseIncoming({ files }, 7);
  expect(s).toMatchObject({ id: 7, url: "", text: "", walled: false });
  expect(s.files).toEqual([files[0]]); // no path, nothing to read
  expect(hasContent(s)).toBe(true);
  expect(hasContent(parseIncoming({}))).toBe(false);
  expect(hasContent(parseIncoming({ skipped: ["big.pdf"] }))).toBe(true);
});

test("the bridge is a no-op outside the app, and talks to the plugin inside it", async () => {
  delete g.window;
  listenForShares(() => { throw new Error("no"); });
  await consumeShare();
  const seen: unknown[] = [], calls: string[] = [], plugin = {
    getPending: async () => ({ share: { id: 3, text: "hi" } }),
    consume: async () => { calls.push("consume"); },
    addListener: (e: string, cb: (s: unknown) => void) => { calls.push(e); cb({ id: 4 }); return {}; },
  };
  g.window = { Capacitor: { Plugins: { ShareIn: plugin }, convertFileSrc: (p: string) => `https://localhost/_capacitor_file_${p}` } };
  listenForShares((s) => seen.push(s));
  listenForShares(() => seen.push("twice")); // one listener only
  await Promise.resolve(); await Promise.resolve();
  expect(seen).toEqual([{ id: 4 }, { id: 3, text: "hi" }]);
  await consumeShare();
  expect(calls).toEqual(["shareReceived", "consume"]);
});

test("readFiles: through the WebView's file route, under the original name; a failure is named", async () => {
  g.window = { Capacitor: { convertFileSrc: (p: string) => `https://localhost/_capacitor_file_${p}` } };
  const urls: string[] = [];
  const fetcher = (async (u: string) => { urls.push(u); return u.endsWith("bad.pdf") ? new Response("", { status: 404 }) : new Response("%PDF-1"); }) as unknown as typeof fetch;
  const r = await readFiles([{ name: "ok.pdf", type: "application/pdf", path: "/c/shared/ok.pdf" }, { name: "bad.pdf", type: "", path: "/c/shared/bad.pdf" }], fetcher);
  expect(urls[0]).toBe("https://localhost/_capacitor_file_/c/shared/ok.pdf");
  expect(r.files.map((f) => [f.name, f.type, f.size])).toEqual([["ok.pdf", "application/pdf", 6]]);
  expect(r.failed).toEqual(["bad.pdf"]);
});
