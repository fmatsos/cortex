import { expect, test } from "bun:test";
import { draftKey, isBlank, readDraft, switchPlan, writeDraft } from "../site/src/lib/add-draft";
import { compatible, startDestination, takes } from "../site/src/lib/destination";
import { returnHref } from "../site/src/lib/return-href";

const memory = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const row = (name: string, content: ("notes" | "resources")[] = [], readOnly = false) => ({ name, title: null, readOnly, content });

test("the Add page's drafts: one key per kind and destination, the one of before the destinations where there is none", () => {
  const s = memory();
  expect(draftKey("note", "pro", s)).toBe("cortex:add-note@pro");
  expect(draftKey("resource", "pro", s)).toBe("cortex:add-resource@pro");
  expect(draftKey("note", "", s)).toBe("cortex:add-note");
});

test("a draft is read back only as strings of its kind's fields, and blanks are no draft; writing blanks removes it", () => {
  const s = memory();
  expect(readDraft("note", "a", s)).toBeUndefined();
  expect(writeDraft("note", "a", { title: "T", body: "", why: "" }, s)).toBe(true);
  expect(readDraft("note", "a", s)).toEqual({ title: "T", body: "", why: "" });
  expect(readDraft("note", "b", s)).toBeUndefined(); // another destination's
  s.setItem("cortex:add-note@c", JSON.stringify({ title: 3, body: "ok", extra: "x" }));
  expect(readDraft("note", "c", s)).toEqual({ title: "", body: "ok", why: "" });
  s.setItem("cortex:add-note@d", "not json");
  expect(readDraft("note", "d", s)).toBeUndefined();
  expect(writeDraft("note", "a", { title: "", body: "", why: "" }, s)).toBe(true);
  expect(s.m.has("cortex:add-note@a")).toBe(false);
});

test("a browser that refuses storage: writing something says it was not kept, writing nothing is fine", () => {
  const refuse = { getItem: () => null, removeItem: () => { throw new Error("blocked"); }, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } };
  expect(writeDraft("note", "a", { title: "T", body: "", why: "" }, refuse)).toBe(false);
  expect(writeDraft("note", "a", { title: "", body: "", why: "" }, refuse)).toBe(true);
  expect(readDraft("note", "a", refuse)).toBeUndefined();
  expect(writeDraft("resource", "a", { url: "u", why: "" }, undefined)).toBe(false);
});

test("changing the destination: empty fields load the target's draft, text moves to a space with none, both having text asks", () => {
  const s = memory();
  const mine = { title: "Mon titre", body: "Mon texte", why: "" };
  expect(switchPlan("note", "x", { title: "", body: "", why: "" }, s)).toEqual({ how: "empty" });
  expect(switchPlan("note", "x", mine, s)).toEqual({ how: "move" });
  writeDraft("note", "x", { title: "Le leur", body: "", why: "" }, s);
  expect(switchPlan("note", "x", { title: "", body: "", why: "" }, s)).toEqual({ how: "load", theirs: { title: "Le leur", body: "", why: "" } });
  expect(switchPlan("note", "x", mine, s)).toEqual({ how: "conflict", theirs: { title: "Le leur", body: "", why: "" } });
  expect(switchPlan("note", "x", { title: "Le leur", body: "", why: "" }, s)).toEqual({ how: "move" }); // the same text: nothing to ask
  expect(readDraft("note", "x", s)).toEqual({ title: "Le leur", body: "", why: "" }); // asking writes nothing
  expect(isBlank({ a: "", b: "" })).toBe(true);
});

test("destinations: a space takes a kind when it is not read-only and does not leave it out; an unknown content is allowed", () => {
  const rows = [row("a", ["notes", "resources"]), row("r", ["resources"]), row("n", ["notes"]), row("ro", ["notes"], true), row("unknown")];
  expect(takes(rows[1], "notes")).toBe(false);
  expect(takes(undefined, "notes")).toBe(false);
  expect(compatible(rows, "notes").map((r) => r.name)).toEqual(["a", "n", "unknown"]);
  expect(compatible(rows, "resources").map((r) => r.name)).toEqual(["a", "r", "unknown"]);
  expect(startDestination(rows, "notes", "a")).toBe("a");
  expect(startDestination(rows, "notes", "r")).toBe("a"); // the page's space does not take notes: the first that does
  expect(startDestination(rows, "notes", "ro")).toBe("a");
  expect(startDestination([], "notes", "")).toBe("");
});

test("back to the search: the address the page was given if it is this server's, else the search with the last query and its scope", () => {
  const searchPage = "/s/a/search/";
  expect(returnHref({ back: "/s/a/search/?q=x&spaces=all", searchPage })).toBe("/s/a/search/?q=x&spaces=all");
  expect(returnHref({ back: "https://evil.example/", searchPage, q: "mémoire" })).toBe("/s/a/search/?q=m%C3%A9moire");
  expect(returnHref({ back: "//evil.example/s/", searchPage })).toBe("/s/a/search/");
  expect(returnHref({ searchPage })).toBe("/s/a/search/");
  expect(returnHref({ searchPage, q: " a ", context: { scope: "all", picked: [] } })).toBe("/s/a/search/?q=a&spaces=all");
});
