import { afterEach, expect, test } from "bun:test";
import { apiCredentials, apiUrl, APP_API, checkInstance, normalizeServerUrl, serverBase, setServerBase, takeFirstLaunch } from "../site/src/lib/server-url";
import { spaceApi, spaceApiOf } from "../site/src/lib/space";

test("normalizeServerUrl: http(s) only, no trailing slash, no query nor fragment, a path prefix kept", () => {
  expect(normalizeServerUrl("https://wiki.example.org/")).toBe("https://wiki.example.org");
  expect(normalizeServerUrl("  http://192.168.1.5:8081//  ")).toBe("http://192.168.1.5:8081");
  expect(normalizeServerUrl("https://example.org/cortex/?a=1#b")).toBe("https://example.org/cortex");
  expect(normalizeServerUrl("HTTPS://Wiki.Example.org")).toBe("https://wiki.example.org");
  for (const bad of ["", "wiki.example.org", "ftp://example.org", "javascript:alert(1)", "capacitor://localhost", "https://"]) expect(normalizeServerUrl(bad), bad).toBe("");
});

test("on the web there is no base: URLs and credentials are the site's own", () => {
  expect(serverBase()).toBe("");
  expect(apiUrl("/api/me")).toBe("/api/me");
  expect(apiCredentials()).toBe("same-origin");
});

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, localStorage: g.localStorage, location: g.location };
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; } });
const inApp = (stored?: string, throws = false) => {
  const store = new Map<string, string>(stored ? [["cortex:server", stored]] : []);
  g.window = { Capacitor: { isNativePlatform: () => true } };
  g.location = { origin: "https://localhost", pathname: "/s/pro/" };
  g.localStorage = { getItem: (k: string) => { if (throws) throw new Error("denied"); return store.get(k) ?? null; }, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  return store;
};

test("in the app the base is the stored instance: every server path, a space's too, goes to it, with no cookie (the Bearer carries the session)", () => {
  inApp("https://wiki.example.org/");
  expect(serverBase()).toBe("https://wiki.example.org");
  expect(apiUrl("/api/me")).toBe("https://wiki.example.org/api/me");
  expect(spaceApi("/api/ask")).toBe("https://wiki.example.org/s/pro/api/ask");
  expect(spaceApiOf("perso", "/share/api")).toBe("https://wiki.example.org/s/perso/share/api");
  expect(apiUrl(spaceApi("/api/ask"))).toBe("https://wiki.example.org/s/pro/api/ask"); // `api()` gets a URL already made: not prefixed twice
  expect(apiCredentials()).toBe("omit"); // no cookie crosses origins: the session is a Bearer (apiHeaders)
});

test("in the app with no instance chosen, or storage that fails, the base is empty; setServerBase stores the normalised URL and forgets on an empty one", () => {
  const store = inApp();
  expect(serverBase()).toBe("");
  expect(setServerBase("https://wiki.example.org/")).toBe("https://wiki.example.org");
  expect(store.get("cortex:server")).toBe("https://wiki.example.org");
  expect(serverBase()).toBe("https://wiki.example.org");
  expect(setServerBase("not a url")).toBe("");
  expect(store.has("cortex:server")).toBe(false);
  inApp("https://wiki.example.org", true);
  expect(serverBase()).toBe("");
  expect(() => setServerBase("https://wiki.example.org")).not.toThrow();
});

test("the iOS origin counts as the app even without the Capacitor object", () => {
  inApp("https://wiki.example.org");
  g.window = {}; g.location = { origin: "capacitor://localhost", pathname: "/" };
  expect(serverBase()).toBe("https://wiki.example.org");
});

test("takeFirstLaunch: only in the app, with no instance, and once (a visitor who leaves the server page is not sent back at the next launch)", () => {
  expect(takeFirstLaunch()).toBe(false); // the web
  const store = inApp();
  expect(takeFirstLaunch()).toBe(true);
  expect(store.get("cortex:server-asked")).toBe("1");
  expect(takeFirstLaunch()).toBe(false);
  inApp("https://wiki.example.org"); // an instance is chosen: nothing to ask
  expect(takeFirstLaunch()).toBe(false);
  inApp("", true); // no storage: asked, nothing remembered
  expect(takeFirstLaunch()).toBe(true);
  expect(takeFirstLaunch()).toBe(true);
});

test("checkInstance: ok, instance too old, app too old, and unreachable for an error, a non-answer or a stranger's JSON", async () => {
  const answer = (body: unknown, status = 200) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;
  expect(await checkInstance("https://w", answer({ version: "1.2.3", api: APP_API }))).toEqual({ state: "ok", version: "1.2.3", api: APP_API });
  expect(await checkInstance("https://w", answer({ version: "0.1.0", api: APP_API - 1 }))).toEqual({ state: "instance-old", api: APP_API - 1 });
  expect(await checkInstance("https://w", answer({ version: "9.0.0", api: APP_API + 1 }))).toEqual({ state: "app-old", api: APP_API + 1 });
  expect(await checkInstance("https://w", answer({ version: "1", api: APP_API }, 500))).toEqual({ state: "unreachable" });
  expect(await checkInstance("https://w", answer("<html>"))).toEqual({ state: "unreachable" });
  expect(await checkInstance("https://w", answer({ hello: "world" }))).toEqual({ state: "unreachable" });
  expect(await checkInstance("https://w", (async () => { throw new TypeError("network"); }) as unknown as typeof fetch)).toEqual({ state: "unreachable" });
  let asked = "";
  await checkInstance("https://w", (async (u: string) => { asked = u; return new Response("{}"); }) as unknown as typeof fetch);
  expect(asked).toBe("https://w/api/version");
});

test("setServerBase drops the session token when the instance changes and keeps it when the same one is saved again", () => {
  const store = inApp("https://a.example.org");
  store.set("cortex:token", "token-of-a");
  setServerBase("https://a.example.org/"); // the same instance, differently written
  expect(store.get("cortex:token")).toBe("token-of-a");
  setServerBase("https://b.example.org");
  expect(store.has("cortex:token")).toBe(false);
  expect(store.get("cortex:server")).toBe("https://b.example.org");
  store.set("cortex:token", "token-of-b");
  setServerBase(""); // forgetting the instance forgets its session
  expect(store.has("cortex:token")).toBe(false);
});
