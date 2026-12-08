import { afterEach, beforeEach, expect, test } from "bun:test";
import { features } from "../site/src/lib/features";
import { contentLang, defaultLocale, getLocale, setInstance, setLocale } from "../site/src/lib/i18n/index";
import { IS_VALUES, STATUS_VALUES } from "../site/src/lib/query";
import { applyMeta, bootMeta, reloadNeeded, storedMeta } from "../site/src/lib/runtime-meta";

const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, location: g.location };
let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  g.location = { origin: "https://localhost", pathname: "/" };
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; }
  setLocale("en"); setInstance("en", "en"); Object.assign(features, { review: true, drafts: true }); applyMeta({ features: { review: true, drafts: true } });
});

test("applyMeta: the instance's language, its text's language and its features replace the defaults", () => {
  applyMeta({ locale: "fr", contentLang: "fr-CA", features: { review: true, drafts: false } });
  expect(defaultLocale).toBe("fr");
  expect(getLocale()).toBe("fr");
  expect(contentLang).toBe("fr-CA");
  expect(features).toEqual({ review: true, drafts: false });
  expect(STATUS_VALUES).not.toContain("draft");
  expect(IS_VALUES).toContain("verified");
  applyMeta({ locale: "en", features: { review: false, drafts: true } });
  expect(contentLang).toBe("en"); // no contentLang: the locale
  expect(STATUS_VALUES).toContain("draft");
  expect(IS_VALUES).toEqual(["fav", "partial"]);
});

test("applyMeta: an unknown locale is English, absent features leave the features as they are", () => {
  applyMeta({ locale: "de" });
  expect(defaultLocale).toBe("en");
  expect(features).toEqual({ review: true, drafts: true });
});

test("storedMeta: what was kept, nothing for garbage or a refusing storage", () => {
  store.set("k", JSON.stringify({ locale: "fr" }));
  expect(storedMeta("k")).toEqual({ locale: "fr" });
  store.set("bad", "{nope");
  expect(storedMeta("bad")).toBeUndefined();
  expect(storedMeta("none")).toBeUndefined();
  expect(storedMeta("k", { getItem: () => { throw new Error("denied"); } })).toBeUndefined();
});

test("bootMeta offline: the kept meta of that instance is applied, another instance's is not", async () => {
  const key = "cortex:meta@/api/site/meta"; // web, no base: the site's own URL
  store.set(key, JSON.stringify({ locale: "fr", contentLang: "fr", features: { review: false, drafts: false } }));
  store.set("cortex:meta@https://other.example/api/site/meta", JSON.stringify({ locale: "en" }));
  await bootMeta(() => Promise.reject(new TypeError("offline")));
  expect(defaultLocale).toBe("fr");
  expect(features).toEqual({ review: false, drafts: false });
});

test("bootMeta online: applies and keeps the answer; a slow server counts as none", async () => {
  await bootMeta(async () => ({ locale: "fr", contentLang: "fr", features: { review: true, drafts: false } }));
  expect(defaultLocale).toBe("fr");
  expect(JSON.parse(store.get("cortex:meta@/api/site/meta")!)).toEqual({ locale: "fr", contentLang: "fr", features: { review: true, drafts: false } });
  setInstance("en", "en");
  const t0 = Date.now();
  await bootMeta(() => new Promise(() => {}), 50); // never answers: the kept copy applies once the wait is over
  expect(defaultLocale).toBe("fr");
  expect(Date.now() - t0).toBeGreaterThanOrEqual(40);
});

test("bootMeta with nothing kept and no answer: the build-time values stay", async () => {
  await bootMeta(() => Promise.reject(new TypeError("offline")));
  expect(defaultLocale).toBe("en");
  expect(features).toEqual({ review: true, drafts: true });
});

test("reloadNeeded: true only when the new instance's meta changes what the site rendered with", async () => {
  const fr = async () => ({ locale: "fr", contentLang: "fr", features: { review: true, drafts: true } });
  expect(await reloadNeeded(fr)).toBe(true);
  expect(await reloadNeeded(fr)).toBe(false);
  expect(await reloadNeeded(() => Promise.reject(new Error("down")))).toBe(false);
});

test("the visitor's own language stays when a later meta changes the instance's default", () => {
  setLocale("fr"); // picked in the header: the default is "en"
  applyMeta({ locale: "en" });
  expect(getLocale()).toBe("fr");
  expect(defaultLocale).toBe("en");
});
