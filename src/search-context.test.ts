import { expect, test } from "bun:test";
import { contextOf, HERE, hitHref, rootOf, safeBack, sameContext, searchQuery, spacesParam, validContext } from "../site/src/lib/search-context";

// The scope of a search in its address (`spaces=`), the address of a search, a hit's link and the return address of an article.
const params = (qs: string) => new URLSearchParams(qs);

test("the scope of an address: none is this space, all, or the names; unknown names dropped once the spaces are known", () => {
  expect(contextOf(params("q=a"))).toEqual(HERE);
  expect(contextOf(params("q=a&spaces="))).toEqual(HERE);
  expect(contextOf(params("spaces=all"))).toEqual({ scope: "all", picked: [] });
  expect(contextOf(params("spaces=a,b,a, c "))).toEqual({ scope: "set", picked: ["a", "b", "c"] });
  expect(contextOf(params("spaces=a,ghost,b"), ["a", "b", "c"])).toEqual({ scope: "set", picked: ["a", "b"] });
  expect(contextOf(params("spaces=ghost"), ["a"])).toEqual(HERE);
  expect(contextOf(params("spaces=all"), ["a"])).toEqual({ scope: "all", picked: [] });
});

test("validContext: names the visitor does not have are dropped, a choice not made yet stays", () => {
  expect(validContext({ scope: "set", picked: ["a", "x"] }, ["a"])).toEqual({ scope: "set", picked: ["a"] });
  expect(validContext({ scope: "set", picked: ["x"] }, ["a"])).toEqual(HERE);
  expect(validContext({ scope: "set", picked: [] }, ["a"])).toEqual({ scope: "set", picked: [] });
  expect(validContext({ scope: "all", picked: [] }, [])).toEqual({ scope: "all", picked: [] });
});

test("the address of a search keeps the scope: spaces=all, spaces=a,b, nothing for this space", () => {
  expect(spacesParam({ scope: "all", picked: [] })).toBe("all");
  expect(spacesParam({ scope: "set", picked: ["a", "b"] })).toBe("a,b");
  expect(spacesParam({ scope: "set", picked: [] })).toBeUndefined();
  expect(spacesParam(HERE)).toBeUndefined();
  expect(searchQuery("chat noir")).toBe("?q=chat%20noir");
  expect(searchQuery("chat", { scope: "all", picked: [] })).toBe("?q=chat&spaces=all");
  expect(searchQuery("#a b", { scope: "set", picked: ["x", "y"] })).toBe("?q=%23a%20b&spaces=x,y");
  expect(searchQuery("", { scope: "all", picked: [] })).toBe("?spaces=all");
  expect(searchQuery("")).toBe("");
  // what is written reads back
  const c = { scope: "set" as const, picked: ["x", "y"] };
  expect(contextOf(new URLSearchParams(searchQuery("q", c)))).toEqual(c);
  expect(sameContext({ scope: "set", picked: [] }, HERE)).toBe(true);
  expect(sameContext({ scope: "all", picked: [] }, HERE)).toBe(false);
  expect(sameContext({ scope: "set", picked: ["a", "b"] }, { scope: "set", picked: ["b", "a"] })).toBe(false); // the order is the address's
});

test("rootOf: the server's root, under which every space's site is mounted", () => {
  expect(rootOf("/s/demo")).toBe("");
  expect(rootOf("")).toBe("");
  expect(rootOf("/cortex/s/demo")).toBe("/cortex");
  expect(rootOf("/cortex")).toBe("/cortex");
});

test("a hit's link: the space's own site, the query for the highlight (only when there is text), the way back", () => {
  const h = { space: "carnet", id: "journal/x" };
  expect(hitHref(h)).toBe("/s/carnet/wiki/journal/x/");
  expect(hitHref(h, { q: "alpha" })).toBe("/s/carnet/wiki/journal/x/?q=alpha");
  expect(hitHref(h, { q: "type:Concept" })).toBe("/s/carnet/wiki/journal/x/"); // operators only: nothing to highlight
  expect(hitHref(h, { root: "/cortex", q: "alpha", back: "/cortex/s/demo/search/?q=alpha&spaces=all" })).toBe("/cortex/s/carnet/wiki/journal/x/?q=alpha&back=%2Fcortex%2Fs%2Fdemo%2Fsearch%2F%3Fq%3Dalpha%26spaces%3Dall");
  expect(hitHref(h, { back: "/s/demo/search/?spaces=all" })).toBe("/s/carnet/wiki/journal/x/?back=%2Fs%2Fdemo%2Fsearch%2F%3Fspaces%3Dall");
});

test("safeBack: only a path of this origin that leads to a space's site or to the site's own base", () => {
  expect(safeBack("/s/demo/search/?q=a&spaces=all")).toBe("/s/demo/search/?q=a&spaces=all");
  expect(safeBack("/s/demo/search/?q=http://x.example/&spaces=all")).toBe("/s/demo/search/?q=http://x.example/&spaces=all"); // `//` in a query is only text
  expect(safeBack("/cortex/s/demo/search/", ["/cortex/s/"])).toBe("/cortex/s/demo/search/");
  expect(safeBack("/wiki/x/", ["/s/", "/wiki/"])).toBe("/wiki/x/");
  for (const bad of [undefined, null, "", "//evil.example/x", "/s//evil.example", "https://evil.example/", "javascript:alert(1)", "s/demo/", "/etc/passwd", "/\\evil.example", "/s/demo/\u0000", "/s/demo/\n", "/" + "s/".repeat(2000)])
    expect(safeBack(bad as string)).toBeUndefined();
  expect(safeBack("/", ["/"])).toBeUndefined(); // the bare root is not a base
});
