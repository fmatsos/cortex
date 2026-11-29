import { afterEach, expect, test } from "bun:test";
import { apiHeaders, challengeOf, clearToken, listenForSignIn, makeVerifier, parseAuthUrl, setToken, signIn, token, type SignInResult } from "../site/src/lib/app-auth";
import { apiCredentials } from "../site/src/lib/server-url";
import { isChallenge, pkceChallenge } from "./accounts";

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, localStorage: g.localStorage, sessionStorage: g.sessionStorage, location: g.location };
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; } });

const memory = (init: [string, string][] = [], throws = false) => {
  const m = new Map<string, string>(init);
  return Object.assign({ getItem: (k: string) => { if (throws) throw new Error("denied"); return m.get(k) ?? null; }, setItem: (k: string, v: string) => { if (throws) throw new Error("denied"); m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }, { m });
};
/** The app with an instance chosen, and fake Browser and App plugins (what `window.Capacitor.Plugins` gives). */
const inApp = (plugins: { opened: string[]; closed: number[]; listeners: ((e: { url: string }) => void)[] }, base = "https://wiki.example.org") => {
  const local = memory(base ? [["cortex:server", base]] : []), session = memory();
  g.window = {
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        Browser: { open: async ({ url }: { url: string }) => { plugins.opened.push(url); }, close: async () => { plugins.closed.push(1); } },
        App: { addListener: async (_: string, cb: (e: { url: string }) => void) => { plugins.listeners.push(cb); return { remove: async () => {} }; } },
      },
    },
  };
  g.location = { origin: "https://localhost", pathname: "/" };
  g.localStorage = local; g.sessionStorage = session;
  return { local: local.m, session: session.m };
};
const fresh = () => ({ opened: [] as string[], closed: [] as number[], listeners: [] as ((e: { url: string }) => void)[] });
const tick = () => new Promise((r) => setTimeout(r, 10));
const tokenAnswer = (body: unknown, status = 200, calls: { url: string; init: RequestInit }[] = []) => (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); }) as unknown as typeof fetch;
const challengeIn = (opened: string) => new URL(opened).searchParams.get("app_challenge")!;

test("parseAuthUrl accepts only com.fmatsos.cortex://auth: a code, or an error (refused or any other as error)", () => {
  expect(parseAuthUrl("com.fmatsos.cortex://auth?code=abc123")).toEqual({ code: "abc123" });
  expect(parseAuthUrl("com.fmatsos.cortex://auth/?code=abc123")).toEqual({ code: "abc123" });
  expect(parseAuthUrl("com.fmatsos.cortex://auth?error=refused")).toEqual({ error: "refused" });
  expect(parseAuthUrl("com.fmatsos.cortex://auth?error=error")).toEqual({ error: "error" });
  expect(parseAuthUrl("com.fmatsos.cortex://auth?error=whatever")).toEqual({ error: "error" });
  expect(parseAuthUrl("com.fmatsos.cortex://auth?error=refused&code=abc")).toEqual({ error: "refused" }); // an error wins
  for (const bad of [
    "", "not a url", "https://auth?code=abc", "com.fmatsos.other://auth?code=abc", "com.fmatsos.cortex://evil?code=abc", "com.fmatsos.cortex://auth/x?code=abc",
    "com.fmatsos.cortex://auth", "com.fmatsos.cortex://auth?code=", "com.fmatsos.cortex://auth?other=1", `com.fmatsos.cortex://auth?code=${"a".repeat(201)}`,
  ]) expect(parseAuthUrl(bad), bad).toBeUndefined();
});

test("challengeOf is the base64url SHA-256: a known vector, and the server's pkceChallenge on the same verifier", async () => {
  expect(await challengeOf("abc")).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  const v = makeVerifier();
  expect(await challengeOf(v)).toBe(pkceChallenge(v));
  expect(isChallenge(await challengeOf(v))).toBe(true);
});

test("makeVerifier: 43 bytes as base64url (58 characters, inside the server's 43 to 128), never twice the same", () => {
  const a = makeVerifier(), b = makeVerifier();
  expect(a).toMatch(/^[A-Za-z0-9_-]{58}$/);
  expect(a).not.toBe(b);
});

test("the token is kept under cortex:token, forgotten by clearToken, and storage that fails never throws", () => {
  const { local } = inApp(fresh());
  expect(token()).toBe("");
  setToken("t0k");
  expect(local.get("cortex:token")).toBe("t0k");
  expect(token()).toBe("t0k");
  clearToken();
  expect(token()).toBe("");
  g.localStorage = memory([], true);
  expect(token()).toBe("");
  expect(() => { setToken("x"); clearToken(); }).not.toThrow();
});

test("apiHeaders: the Bearer once the app has an instance and a token; the web, and the app before a token, add nothing", () => {
  g.localStorage = memory([["cortex:token", "t0k"]]);
  g.window = {}; g.location = { origin: "https://wiki.example.org", pathname: "/" };
  expect(apiHeaders({ accept: "x" })).toEqual({ accept: "x" }); // the web ignores a token it has no use for
  expect(apiCredentials()).toBe("same-origin");
  inApp(fresh());
  expect(apiCredentials()).toBe("omit");
  expect(apiHeaders()).toEqual({});
  setToken("t0k");
  expect(apiHeaders()).toEqual({ authorization: "Bearer t0k" });
  const extra = { "content-type": "application/json" };
  expect(apiHeaders(extra)).toEqual({ "content-type": "application/json", authorization: "Bearer t0k" });
  expect(extra).toEqual({ "content-type": "application/json" }); // the caller's object is not touched
  inApp(fresh(), ""); // no instance chosen: nothing to send a token to
  setToken("t0k");
  expect(apiHeaders()).toEqual({});
});

test("signIn: opens the browser on the instance's login with the challenge of a verifier kept in memory and sessionStorage; false outside the app, without an instance or without the plugin", async () => {
  g.window = {}; g.location = { origin: "https://wiki.example.org", pathname: "/" }; g.localStorage = memory();
  expect(await signIn("github")).toBe(false);
  const p = fresh();
  inApp(p, "");
  expect(await signIn("github")).toBe(false);
  expect(p.opened).toEqual([]);
  inApp(fresh());
  delete (g.window as { Capacitor: { Plugins: Record<string, unknown> } }).Capacitor.Plugins.Browser;
  expect(await signIn("github")).toBe(false);
  const r = fresh(), kept = inApp(r);
  expect(await signIn("git hub", 50)).toBe(true);
  const url = new URL(r.opened[0]!);
  expect(url.origin + url.pathname).toBe("https://wiki.example.org/api/auth/login/git%20hub");
  expect(isChallenge(challengeIn(r.opened[0]!))).toBe(true);
  expect(url.searchParams.has("return")).toBe(false);
  expect(kept.session.get("cortex:app-signin")).toMatch(/^[A-Za-z0-9_-]{58}$/);
  expect(pkceChallenge(kept.session.get("cortex:app-signin")!)).toBe(challengeIn(r.opened[0]!));
  await new Promise((r) => setTimeout(r, 80)); // let the 50 ms timeout end this flow: nothing pending leaks into the next test
});

test("a code in the return link: the verifier and the code go to POST /api/auth/app/token with no credentials, the token is stored, the browser closed, the flow cleared", async () => {
  const p = fresh(), { local, session } = inApp(p), done: SignInResult[] = [], calls: { url: string; init: RequestInit }[] = [];
  listenForSignIn((r) => done.push(r), tokenAnswer({ token: "sess-token", expires_at: "2026-12-13T00:00:00.000Z" }, 200, calls));
  listenForSignIn((r) => done.push(r), tokenAnswer({ token: "never" }, 200, [])); // the listener is registered once per plugin
  expect(p.listeners.length).toBe(1);
  expect(await signIn("github")).toBe(true);
  const verifier = session.get("cortex:app-signin")!;
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=the-code" });
  await tick();
  expect(calls.length).toBe(1);
  expect(calls[0]!.url).toBe("https://wiki.example.org/api/auth/app/token");
  expect(calls[0]!.init.method).toBe("POST");
  expect(calls[0]!.init.credentials).toBe("omit");
  expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ code: "the-code", verifier });
  expect(done).toEqual([{ ok: true }]);
  expect(local.get("cortex:token")).toBe("sess-token");
  expect(p.closed.length).toBe(1);
  expect(session.size).toBe(0);
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=the-code" }); // delivered twice: no flow any more, nothing happens
  await tick();
  expect(calls.length).toBe(1);
  expect(done.length).toBe(1);
});

test("an error return, a refused code and a link of something else: refused and error reach the callback, no token is kept, a foreign link leaves the flow pending", async () => {
  const p = fresh(), { local } = inApp(p), done: SignInResult[] = [];
  listenForSignIn((r) => done.push(r), tokenAnswer({ error: "invalid or expired code" }, 400));
  await signIn("github");
  p.listeners[0]!({ url: "https://evil.example/?code=x" });
  p.listeners[0]!({ url: "com.fmatsos.cortex://elsewhere?error=refused" });
  await tick();
  expect(done).toEqual([]);
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?error=refused" });
  await tick();
  expect(done).toEqual([{ ok: false, error: "refused" }]);
  expect(p.closed.length).toBe(1);
  await signIn("github");
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?error=error" });
  await signIn("github");
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=burnt" }); // the server answers 400
  await tick();
  expect(done).toEqual([{ ok: false, error: "refused" }, { ok: false, error: "error" }, { ok: false, error: "error" }]);
  expect(local.has("cortex:token")).toBe(false);
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=late" }); // no flow pending: ignored
  await tick();
  expect(done.length).toBe(3);
});

test("a token answer without a token, or a network failure, is an error", async () => {
  const p = fresh(), { local } = inApp(p), done: SignInResult[] = [];
  let mode: "empty" | "down" = "empty";
  listenForSignIn((r) => done.push(r), (async () => { if (mode === "down") throw new TypeError("network"); return new Response(JSON.stringify({ expires_at: "x" })); }) as unknown as typeof fetch);
  await signIn("github");
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=c1" });
  await tick();
  mode = "down";
  await signIn("github");
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=c2" });
  await tick();
  expect(done).toEqual([{ ok: false, error: "error" }, { ok: false, error: "error" }]);
  expect(local.has("cortex:token")).toBe(false);
});

test("a flow nobody answers ends with an error after the timeout and clears its verifier; a new signIn replaces the pending one", async () => {
  const p = fresh(), { session } = inApp(p), done: SignInResult[] = [];
  listenForSignIn((r) => done.push(r));
  expect(await signIn("github", 20)).toBe(true);
  expect(session.has("cortex:app-signin")).toBe(true);
  await new Promise((r) => setTimeout(r, 60));
  expect(done).toEqual([{ ok: false, error: "error" }]);
  expect(session.has("cortex:app-signin")).toBe(false);
  expect(p.closed.length).toBe(1);
  await signIn("github", 20);
  const first = session.get("cortex:app-signin");
  await signIn("google", 20);
  expect(session.get("cortex:app-signin")).not.toBe(first);
  await new Promise((r) => setTimeout(r, 60));
  expect(done.length).toBe(2); // the replaced flow's timer did not fire as well
});

test("the verifier kept in sessionStorage serves a WebView recreated while the browser was open", async () => {
  const p = fresh(), { local } = inApp(p), done: SignInResult[] = [], calls: { url: string; init: RequestInit }[] = [];
  g.sessionStorage = memory([["cortex:app-signin", "v".repeat(58)]]);
  listenForSignIn((r) => done.push(r), tokenAnswer({ token: "back" }, 200, calls));
  p.listeners[0]!({ url: "com.fmatsos.cortex://auth?code=c" });
  await tick();
  expect(JSON.parse(String(calls[0]!.init.body)).verifier).toBe("v".repeat(58));
  expect(done).toEqual([{ ok: true }]);
  expect(local.get("cortex:token")).toBe("back");
});

/** The listener of the legacy `window.Capacitor.Plugins.App` answers with the handle itself, not a Promise; a plugin may also throw or reject. */
const withAddListener = (addListener: (e: string, cb: (e: { url: string }) => void) => unknown) => {
  inApp(fresh());
  ((g.window as { Capacitor: { Plugins: { App: { addListener: unknown } } } }).Capacitor.Plugins.App).addListener = addListener;
};

test("listenForSignIn: a plugin that returns the handle synchronously, throws, or rejects never breaks the caller (and a failed registration is tried again)", async () => {
  const urls: ((e: { url: string }) => void)[] = [];
  withAddListener((_, cb) => { urls.push(cb); return { remove: () => {} }; }); // sync handle: no `.catch` on it
  expect(() => listenForSignIn(() => {})).not.toThrow();
  expect(urls.length).toBe(1);
  listenForSignIn(() => {});
  expect(urls.length).toBe(1); // registered once

  let calls = 0;
  withAddListener(() => { calls++; throw new Error("native bridge down"); });
  expect(() => listenForSignIn(() => {})).not.toThrow();
  expect(() => listenForSignIn(() => {})).not.toThrow();
  expect(calls).toBe(2); // not marked as listening: the next call registers again

  calls = 0;
  withAddListener(() => { calls++; return Promise.reject(new Error("refused")); });
  expect(() => listenForSignIn(() => {})).not.toThrow();
  await tick();
  listenForSignIn(() => {});
  expect(calls).toBe(2);
});

test("signIn and the end of a flow tolerate Browser.open and Browser.close that answer synchronously, throw or reject", async () => {
  const r = fresh();
  inApp(r);
  const browser = (g.window as { Capacitor: { Plugins: { Browser: { open: unknown; close: unknown } } } }).Capacitor.Plugins.Browser;
  browser.open = () => { throw new Error("no browser"); };
  expect(await signIn("github", 50)).toBe(false);
  browser.open = () => undefined; // sync, no Promise
  browser.close = () => { throw new Error("no tab"); };
  expect(await signIn("github", 20)).toBe(true);
  await new Promise((r) => setTimeout(r, 60)); // the timeout settles the flow: close throws, nothing escapes
  browser.close = () => Promise.reject(new Error("no tab"));
  expect(await signIn("github", 20)).toBe(true);
  await new Promise((r) => setTimeout(r, 60));
});
