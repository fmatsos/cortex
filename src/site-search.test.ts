import type { Database } from "bun:sqlite";
import Fuse from "fuse.js";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildTerms, createEngine, facetCounts, search, suggest } from "../site/src/lib/search-engine";
import { buildSiteData } from "./export";
import { LIMITS } from "./limits";
import { searchSite, type SearchHit } from "./search-api";
import { SITE_LIMITS, siteApi } from "./site-api";
import { AT, bigWiki, fixtureWiki } from "./site-api-wiki";
import { docStats, siteDocs } from "./site-docs";
import { openSiteDb, publishSiteDb, writeSiteDb } from "./site-db";

// Step 5a: `searchSite` reads its pages from site.db (same answers as through the wiki), and `facets` and `suggest` answer the operator side of the local engine.
// Three wikis: a small French one (a verified page, a draft, a Source with a partial raw), the UI fixture plus two odd pages, and a generated one of 300 pages.

type Wiki = { root: string; db: Database; build: string; engine: ReturnType<typeof createEngine>; get: (path: string) => { status: number; body: any } };
const roots: string[] = [];

/** The export of the wiki at `root`: site.db written where the server reads it, and the local engine over the same export's search index (a tag repeated in one front matter counted once, as site.db has it). */
async function exported(root: string): Promise<Wiki> {
  roots.push(root);
  const model = await buildSiteData(root, () => {}, AT), file = join(root, ".cortex/site.db");
  mkdirSync(join(root, ".cortex"), { recursive: true });
  const w = writeSiteDb(file, { ...model, generatedAt: AT });
  publishSiteDb(w.tmp, file);
  const opened = openSiteDb(file);
  if (!opened.ok) throw new Error(opened.error);
  const docs = model.search.docs.map((d) => ({ ...d, tags: [...new Set(d.tags)] }));
  const engine = createEngine({ docs, terms: buildTerms(docs), vocab: model.search.vocab }, Fuse);
  return { root, db: opened.db, build: w.buildId, engine, get: (path) => siteApi(opened.db, new URL(`http://localhost/api/site/${path}`), { build: w.buildId }) as { status: number; body: any } };
}

const page = (fm: Record<string, unknown>, body: string) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n\n${body}\n`;
function miniWiki(): string {
  const root = mkdtempSync(join(tmpdir(), "cortex-site-search-"));
  for (const d of ["wiki/concepts", "wiki/entities", "wiki/sources", "raw/x"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "cortex.json"), JSON.stringify({ drafts: true, review: true }));
  const w = (path: string, fm: Record<string, unknown>, body: string) => writeFileSync(join(root, path), page({ type: "Concept", status: "stable", ...fm }, body));
  w("wiki/concepts/chat.md", { title: "Chat", description: "Le chat dort.", tags: ["animal", "pet"], verified: { by: "human:me", at: "2026-02-01" }, generated: { by: "agent", at: "2026-01-01" } }, "Le chat dort sur le canapé toute la journée.\n\n## Alimentation\n\nCroquettes.");
  w("wiki/concepts/chien.md", { title: "Chien", description: "Le chien aboie.", tags: ["animal"], status: "draft" }, "Le chien aboie et poursuit le chat.");
  w("wiki/entities/garfield.md", { type: "Entity", title: "Garfield", description: "Un matou.", tags: ["pet"], generated: { by: "agent", at: "2026-03-01" }, verified: { by: "human:me", at: "2026-02-01" } }, "Un chat orange, fan de **lasagnes**.");
  w("wiki/concepts/lasagnes.md", { type: "Synthesis", title: "Lasagnes", description: "Un plat.", tags: [] }, "Pâtes, sauce, fromage. Voir [le chat](/wiki/concepts/chat.md).");
  w("wiki/sources/src.md", { type: "Source", title: "Source du chat", description: "Un article.", tags: ["pet"], sources: [{ id: "s1", title: "Article", resource: "/raw/x/source.md" }] }, "Le chat en bref.");
  writeFileSync(join(root, "raw/x/source.md"), "---\nid: s1\ntitle: Article\npartial: true\n---\n\nTexte tronqué.\n");
  return root;
}

let mini: Wiki, fx: Wiki, big: Wiki;
beforeAll(async () => {
  mini = await exported(miniWiki());
  const root = fixtureWiki();
  writeFileSync(join(root, "wiki/concepts/delta.md"), [
    "---", "type: Concept", "title: Delta concept", "description: Verified, oddly tagged.", 'tags: [C++, "C#", C++]', "status: stable",
    "generated: { by: test, at: 2026-11-04T10:00:00+01:00 }", "verified: { by: human:test, at: 2026-11-04T12:00:00+01:00 }", "---",
    "Delta cites [Alpha](/wiki/concepts/alpha.md) and the zebracorn, twice: zebracorn.", "",
  ].join("\n"));
  writeFileSync(join(root, "wiki/concepts/lonely.md"), ["---", "type: Concept", "title: Lonely concept", "description: Nothing links here.", "tags: [alpha]", "status: draft", "---", "Alone.", ""].join("\n"));
  fx = await exported(root);
  big = await exported(bigWiki(300));
}, 120_000);
afterAll(() => { for (const w of [mini, fx, big]) w?.db.close(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const none = { get: () => undefined, close() {} }; // a reader with no site.db: searchSite falls back to the wiki
const both = async (root: string, q: string, o: Parameters<typeof searchSite>[2] = {}) => {
  const viaDb = await searchSite(root, q, { limit: 50, ...o }), viaWiki = await searchSite(root, q, { limit: 50, ...o, siteDb: none });
  return { q, viaDb, viaWiki };
};

test("searchSite through site.db answers what it answers through the wiki: operators, phrases, exclusions, groups, free words, trust", async () => {
  const queries: [Wiki, string[]][] = [
    [mini, [
      "chat", "chat #pet", "#animal", "-#animal", "tag:pet", "type:entity", "-type:source", "status:draft", "statut:stable", "is:verified", "est:relue", "is:unverified", "is:review", "is:partial",
      "chat is:partial", "#pet type:concept", `"chat orange"`, `"chat orange" -lasagnes`, "chat -lasagnes", "lasagnes OR chien", "lasagnes OR type:source", "(#animal OR #pet) -type:source",
      "chat (lasagnes OR type:source)", "chat -(#animal OR type:source)", "-(#animal OR #pet)", "#nope", "chat is:fav", "canapé", "CHÂT",
    ]],
    [fx, ["alpha", "zebracorn", "#alpha", "type:concept", "is:verified", "-is:verified", "#c++", "status:draft", `"zebracorn, twice"`, "alpha -zebracorn", "(beta OR zebracorn) type:concept", "alpha graph", "c++"]],
    [big, ["alpha", "page", "#t3", "type:synthesis", "status:deprecated", "is:review", "is:verified #t0", "page (alpha OR beta)", "page -(alpha OR beta)", `"links to"`, "same title", "t5 -#t5", "(#t1 OR #t2) -type:entity"]],
  ];
  for (const [w, list] of queries) {
    for (const q of list) {
      for (const trust of [false, true]) {
        const { viaDb, viaWiki } = await both(w.root, q, { trust });
        expect([q, viaDb.status, viaDb.body]).toEqual([q, viaWiki.status, viaWiki.body]);
      }
    }
  }
  // not vacuous: the db path found things, and it is the db path (a page edited after the export is the old one there, the new one through the wiki)
  expect(((await searchSite(mini.root, "chat #pet", { limit: 50, trust: true })).body.hits as SearchHit[]).length).toBeGreaterThan(0);
  expect(((await searchSite(mini.root, "is:partial")).body.hits as SearchHit[]).map((h) => h.id)).toEqual(["sources/src"]);
});

test("searchSite falls back to the wiki without a usable site.db, and drops a hit the export does not know", async () => {
  const root = miniWiki();
  roots.push(root);
  expect(((await searchSite(root, "chat")).body.hits as SearchHit[]).length).toBeGreaterThan(0); // no site.db at all: the wiki
  mkdirSync(join(root, ".cortex"), { recursive: true });
  writeFileSync(join(root, ".cortex/site.db"), "not sqlite");
  expect(((await searchSite(root, "chat")).body.hits as SearchHit[]).length).toBeGreaterThan(0); // an invalid file: the wiki
  // an export, then a page added to the wiki: the search finds it, site.db does not know it, so the hit is dropped
  rmSync(join(root, ".cortex/site.db"));
  const model = await buildSiteData(root, () => {}, AT), file = join(root, ".cortex/site.db");
  publishSiteDb(writeSiteDb(file, { ...model, generatedAt: AT }).tmp, file);
  writeFileSync(join(root, "wiki/concepts/nouveau.md"), page({ type: "Concept", title: "Nouveau chat", description: "Un nouveau.", tags: [], status: "stable" }, "Un chat tout neuf."));
  const ids = ((await searchSite(root, "chat")).body.hits as SearchHit[]).map((h) => h.id);
  expect(ids).toContain("concepts/chat");
  expect(ids).not.toContain("concepts/nouveau");
  expect(((await searchSite(root, "chat", { siteDb: none })).body.hits as SearchHit[]).map((h) => h.id)).toContain("concepts/nouveau"); // the wiki path does
});

/** What `facets` answers, in the shape of the engine's `facetCounts` (no `flags.fav`). */
const localFacets = (w: Wiki, q: string) => { const f = facetCounts(w.engine, q, () => false); return { ...f, flags: { unverified: f.flags.unverified, review: f.flags.review, partial: f.flags.partial } }; };
const facetsOf = (w: Wiki, q: string) => { const { status, body } = w.get(`facets?q=${encodeURIComponent(q)}`); expect(status, q).toBe(200); const { build, tagsTotal, ignored, ...f } = body; return f; };

test("facets equals the local engine's facetCounts (minus fav) for operator queries, phrases, exclusions and groups", () => {
  const queries: [Wiki, string[]][] = [
    [mini, ["", "#animal", "-#pet", "type:concept", "-type:source", "status:draft", "is:verified", "is:unverified", "is:review", "is:partial", "#pet type:concept", "(#animal OR #pet) -type:source", "-(#animal OR #pet)", `"chat orange"`, "-is:partial #pet"]],
    [fx, ["", "#alpha", "type:concept", "-type:source", "status:draft", "is:verified", "#alpha -#graph", "(#alpha OR #graph) type:concept", `"zebracorn"`, "#c++"]],
    [big, ["", "#t1", "type:entity", "status:draft", "status:deprecated", "is:review", "is:partial", "is:unverified #t3", "(#t1 OR #t2) -type:synthesis", "-(#t1 OR #t2)", `"links to"`]],
  ];
  for (const [w, list] of queries) for (const q of list) expect([q, facetsOf(w, q)]).toEqual([q, localFacets(w, q)]);
  expect(facetsOf(mini, "").total).toBe(5);
  expect(facetsOf(big, "#t1").total).toBeGreaterThan(0);
});

test("facets: is:fav is the browser's (ignored, said so), free words are word starts of the page, the tags are cut by limit", () => {
  const r = mini.get(`facets?q=${encodeURIComponent("#pet is:fav")}`);
  expect(r.body).toMatchObject({ ignored: ["is:fav"], total: 3 });
  expect(r.body.flags).not.toHaveProperty("fav");
  expect(mini.get("facets?q=%23pet").body.ignored).toBeUndefined();
  // free words: each must start a word of the title, description, tags or text; the local engine's index also tolerates a typo
  expect(mini.get("facets?q=chat").body.total).toBe(5); // chat, chien, garfield, lasagnes (a link text) and the source: « chat » is in all five
  expect(mini.get("facets?q=cha").body.total).toBe(5); // a prefix, as while typing
  expect(mini.get("facets?q=chat%20lasagnes").body.total).toBe(2);
  expect(mini.get("facets?q=chat%20-lasagnes").body.total).toBe(3);
  const cut = big.get("facets?limit=2").body;
  expect([cut.tags.length, cut.tagsTotal]).toEqual([2, big.get("facets?limit=1000").body.tags.length]);
  expect(cut.tagsTotal).toBeGreaterThan(2);
  expect(big.get("facets").body.tags.slice(0, 2)).toEqual(cut.tags);
});

/** `suggest` of the local engine without the operator hints (the client's); `fav` is the visitor's favourites sent with the request. */
const localSuggest = (w: Wiki, q: string, fav?: string[]) => { const s = suggest(w.engine, q, (id) => !!fav?.includes(id)); return { filters: s.filters, terms: s.terms, titles: s.titles.map((d) => ({ id: d.id, title: d.title, type: d.type })) }; };
const suggestOf = (w: Wiki, q: string, fav?: string[]): { filters: any[]; terms: string[]; titles: any[] } => {
  const { status, body } = w.get(`suggest?q=${encodeURIComponent(q)}${fav ? `&fav=${fav.join(",")}` : ""}`);
  expect(status, q).toBe(200);
  const { build, ignored, ...s } = body;
  return s;
};

test("suggest equals the local engine's for the values of # type: status: is: and for the titles by word prefix", () => {
  const queries: [Wiki, string[]][] = [
    [mini, ["#", "#a", "#pe", "#animal #", "type:", "type:c", "type:en", "status:", "status:d", "is:", "is:v", "is:p", "#pet type:", "#pet status:", "-type:source is:", "(#pet OR #animal) type:", "#pet is:",
      "cha", "chat", "gar", "cha -lasagnes", `chat "orange"`, "#pet cha", "-type:source cha", "chat (#pet OR #animal)", "so du", "zzz", "chat "]],
    [fx, ["#", "#al", "type:", "status:", "is:", "#alpha type:", "alp", "alpha c", "del", "#alpha lon", "lonely -#graph"]],
    [big, ["#", "#t1", "#t1 #t", "type:", "status:", "is:", "is:r", "#t1 status:", "page", "page 1", "same", "page (alpha OR beta)", "-#t1 pag"]],
  ];
  for (const [w, list] of queries) for (const q of list) expect([q, suggestOf(w, q)]).toEqual([q, localSuggest(w, q)]);
  // not vacuous
  expect(suggestOf(mini, "type:").filters.length).toBeGreaterThan(1);
  expect(suggestOf(mini, "cha").titles.length).toBeGreaterThan(1);
  expect(suggestOf(big, "page").titles).toHaveLength(SITE_LIMITS.suggest.titles);
});

test("suggest: the vocabulary terms are the local engine's (prefix of the last word, most frequent first, 4 at most), accented, one letter, a typo before, no match", () => {
  const queries: [Wiki, string[]][] = [
    [mini, ["c", "ch", "cha", "chat", "CHÂ", "ca", "can", "canapé", "canape", "a", "l", "le", "le ch", "le chat ch", "chat ", "zzz", "zz", "zzz cha", "cha zzz", "-cha", "#pet cha", "chat (lasagnes OR cro", "p", "pa", "é", "ê"]],
    [fx, ["a", "al", "alp", "alpha", "alpha b", "z", "zeb", "zebr", "delt", "xx", "alpha zeb", "c"]],
    [big, ["1", "11", "p", "pa", "page", "page l", "t", "li", "links to p", "al", "same t", "q"]],
  ];
  for (const [w, list] of queries) for (const q of list) expect([q, suggestOf(w, q).terms]).toEqual([q, localSuggest(w, q).terms]);
  // not vacuous: terms come back, at most SITE_LIMITS.suggest.terms of them, in the vocabulary's order, and none after a word the vocabulary does not know
  expect(suggestOf(mini, "ch").terms.length).toBeGreaterThan(0);
  expect(suggestOf(big, "1").terms).toHaveLength(SITE_LIMITS.suggest.terms);
  expect(suggestOf(mini, "zzz cha").terms).toEqual([]);
  expect(suggestOf(mini, "chat").terms.every((t) => t !== "chat")).toBe(true); // the typed word itself is not offered
  expect(suggestOf(mini, "chat ")).toEqual({ filters: [], terms: [], titles: [] });
});

test("suggest: is:fav ignored and never offered without fav, English spellings in the inserts, the values the space does not use are not offered", async () => {
  expect(mini.get(`suggest?q=${encodeURIComponent("is:fav is:")}`).body).toMatchObject({ ignored: ["is:fav"] });
  expect(suggestOf(mini, "is:").filters.map((f: { label: string }) => f.label)).not.toContain("is:fav");
  expect(mini.get("suggest?q=statut%3A").body.filters.map((f: { insert: string }) => f.insert)).toEqual(["status:stable ", "status:draft "]);
  expect(mini.get("suggest?q=type%3Asyn%20").body).toMatchObject({ filters: [], terms: [], titles: [] });
  expect(mini.get("suggest?q=est%3Aver").body.filters.map((f: { label: string }) => f.label)).toEqual(["is:verified"]);
  expect(mini.get("suggest").body).toMatchObject({ filters: [], terms: [], titles: [] }); // no q: nothing to complete (the operator hints are the client's)
  // without the review and draft notions their values are not offered
  const bare = miniWiki();
  roots.push(bare);
  writeFileSync(join(bare, "cortex.json"), "{}");
  const off = await exported(bare);
  expect(off.get("suggest?q=is%3A").body.filters.map((f: { label: string }) => f.label)).toEqual(["is:partial"]);
  expect(off.get("suggest?q=status%3A").body.filters.map((f: { label: string }) => f.label)).toEqual(["status:stable"]);
  off.db.close();
});

test("limits and errors of facets and suggest: q length, limit, methods are the route's, the limits are published, build in every body", () => {
  const long = "x".repeat(LIMITS.searchQueryChars + 1);
  for (const path of [`facets?q=${long}`, `suggest?q=${long}`, "facets?limit=0", "facets?limit=1001", "facets?limit=abc", "facets?q=a&limit=-1"]) {
    expect([path.slice(0, 20), mini.get(path)]).toEqual([path.slice(0, 20), { status: 400, body: { build: mini.build, error: expect.any(String), code: "bad_request" } }]);
  }
  expect(mini.get(`facets?q=${"x".repeat(LIMITS.searchQueryChars)}`).status).toBe(200);
  expect(mini.get("facets/x").status).toBe(404);
  expect(mini.get("suggest/x").status).toBe(404);
  expect(mini.get("meta").body.limits).toMatchObject({ facets: { tags: { default: 200, max: 1000 } }, suggest: { titles: 4, values: 8, terms: 4 }, fav: { max: LIMITS.searchFavMax }, query: { chars: LIMITS.searchQueryChars } });
  for (const path of ["facets", "suggest", "facets?q=%23pet", "suggest?q=cha"]) expect(mini.get(path).body.build).toBe(mini.build);
  // an unbalanced or odd query is a query, not an error
  for (const q of ["(", ")", '"', "-", "a OR", "|", "\\", "[", "*", "-(", "#"]) {
    expect([q, mini.get(`facets?q=${encodeURIComponent(q)}`).status, mini.get(`suggest?q=${encodeURIComponent(q)}`).status]).toEqual([q, 200, 200]);
  }
});

test("the docs are built once per build: a second call, a facets and a search reuse them; a new build builds them again", async () => {
  const root = miniWiki();
  roots.push(root);
  const model = await buildSiteData(root, () => {}, AT), file = join(root, ".cortex/site.db");
  mkdirSync(join(root, ".cortex"), { recursive: true });
  publishSiteDb(writeSiteDb(file, { ...model, generatedAt: AT }).tmp, file);
  const first = openSiteDb(file);
  if (!first.ok) throw new Error(first.error);
  const at = docStats.builds;
  const ask = (db: Database, build: string, path: string) => siteApi(db, new URL(`http://localhost/api/site/${path}`), { build });
  ask(first.db, first.buildId, "facets?q=%23pet");
  expect(docStats.builds).toBe(at + 1);
  ask(first.db, first.buildId, "facets?q=%23animal");
  ask(first.db, first.buildId, "suggest?q=cha");
  expect(siteDocs(first.db, first.buildId)).toBe(siteDocs(first.db, first.buildId));
  expect(docStats.builds).toBe(at + 1);
  // searchSite, with the reader it keeps for the root: built once for its handle, not again for the second search
  await searchSite(root, "#pet");
  const afterFirst = docStats.builds;
  await searchSite(root, "chat -lasagnes");
  await searchSite(root, "is:verified");
  expect(docStats.builds).toBe(afterFirst);
  // another build (the page edited, the export run again): the file is replaced, the reader reopens it, the docs are made again, and they are the new ones
  writeFileSync(join(root, "wiki/concepts/lasagnes.md"), page({ type: "Concept", title: "Lasagnes", description: "Un plat.", tags: ["pet"], status: "stable" }, "Pâtes."));
  const next = await buildSiteData(root, () => {}, AT);
  publishSiteDb(writeSiteDb(file, { ...next, generatedAt: AT }).tmp, file);
  expect(((await searchSite(root, "#pet")).body.hits as SearchHit[]).map((h) => h.id)).toContain("concepts/lasagnes");
  expect(docStats.builds).toBeGreaterThan(afterFirst);
  const again = docStats.builds;
  await searchSite(root, "#pet");
  expect(docStats.builds).toBe(again);
  // the same handle asked for another build: rebuilt
  siteDocs(first.db, "another-build");
  expect(docStats.builds).toBe(again + 1);
  first.db.close();
});

test("the text of a page is the plain text of its Markdown body: front matter left out, raw links as the export writes them", () => {
  const docs = siteDocs(fx.db, fx.build).docs;
  const delta = docs.find((d) => d.id === "concepts/delta")!;
  expect(delta.text).toBe("Delta cites Alpha and the zebracorn, twice: zebracorn.");
  expect(delta.body()).not.toContain("title:");
  expect(delta.tags).toEqual(["C#", "C++"]); // alphabetical, once each (front-matter order and repeats are not in site.db)
  expect(docs.map((d) => d.id)).not.toContain("index");
});

/** The visitor's favourites in these tests: a few pages of each wiki, some verified or drafts, some not matching the free word. */
const BIG_FAVS = ["entities/p004", "syntheses/p008", "entities/p016", "syntheses/p020", "concepts/p036", "concepts/p001"]; // "alpha" in the titles of the first five (p001 is not one: it ranks for no word)
const favsOf = (w: Wiki, ...pick: number[]) => pick.map((i) => w.engine.docs[i % w.engine.docs.length]!.id);

test("searchSite with fav evaluates is:fav as the local engine does (alone, with words, in OR groups, negated), before the cut at limit", async () => {
  const cases: [Wiki, string[], string[]][] = [
    [mini, favsOf(mini, 0, 2, 4), ["is:fav", "chat is:fav", "chat OR is:fav", "-is:fav", "(#pet OR is:fav)", "est:favori", "chat -is:fav", "-(chat OR is:fav)", "is:fav type:concept", "lasagnes OR (is:fav type:source)"]],
    [fx, ["concepts/alpha", "concepts/delta", "syntheses/overview"], ["is:fav", "alpha is:fav", "alpha OR is:fav", "-is:fav", "(#alpha OR is:fav)", "is:fav -#alpha", "type:concept is:fav"]],
    [big, BIG_FAVS, ["is:fav", "alpha is:fav", "gamma is:fav", "-is:fav #t3 type:synthesis", "(#t1 OR is:fav)", "#t3 OR is:fav"]],
  ];
  for (const [w, fav, list] of cases) {
    const isFav = (id: string) => fav.includes(id);
    for (const q of list) {
      const r = await searchSite(w.root, q, { limit: 50, fav: fav.join(",") });
      expect([q, r.status]).toEqual([q, 200]);
      expect([q, r.body.ignored]).toEqual([q, undefined]);
      const local = search(w.engine, q, isFav, 1000);
      expect(local.total, `${q}: over the 50 of the server`).toBeLessThanOrEqual(50);
      expect([q, (r.body.hits as SearchHit[]).map((h) => h.id).sort()], q).toEqual([q, local.hits.map((h) => h.doc.id).sort()]);
    }
  }
  // not vacuous, and before the cut: with the limit at 1 the one hit is a favourite, though the best word match of `chat` is not
  expect((await searchSite(mini.root, "-is:fav", { fav: favsOf(mini, 0).join(",") })).body.hits).toHaveLength(4);
  expect(((await searchSite(fx.root, "alpha is:fav", { fav: favsOf(fx, 0, 1, 3, 6).join(",") })).body.hits as SearchHit[]).length).toBeGreaterThan(0);
  const first = ((await searchSite(mini.root, "chat is:fav", { limit: 1, fav: "sources/src" })).body.hits as SearchHit[]).map((h) => h.id);
  expect(first).toEqual(["sources/src"]);
  // an empty set is a set: nothing is a favourite; no fav: is:fav ignored and said so
  expect((await searchSite(mini.root, "is:fav", { fav: "" })).body).toMatchObject({ hits: [], judged: false });
  expect((await searchSite(mini.root, "is:fav chat", { fav: "" })).body.hits).toEqual([]);
  expect((await searchSite(mini.root, "chat is:fav")).body).toMatchObject({ ignored: ["is:fav"] });
  expect((await searchSite(mini.root, "chat", { fav: "sources/src" })).body.ignored).toBeUndefined();
});

test("facets and suggest with fav: flags.fav and the is: values are the local engine's, is:fav is evaluated and not ignored", () => {
  const cases: [Wiki, string[], string[]][] = [
    [mini, favsOf(mini, 0, 2, 4), ["", "#pet", "is:fav", "-is:fav", "(#pet OR is:fav)", "#animal -is:fav", "-(#animal OR is:fav)", "is:fav type:source", "est:favori #pet"]],
    [fx, favsOf(fx, 0, 1, 3, 6), ["", "#alpha", "is:fav", "-is:fav", "(#alpha OR is:fav)", "type:concept is:fav"]],
    [big, BIG_FAVS, ["", "#t1", "is:fav", "-is:fav", "(#t1 OR is:fav)", "is:fav status:draft", "is:fav #t3"]],
  ];
  for (const [w, fav, list] of cases) {
    const isFav = (id: string) => fav.includes(id);
    for (const q of list) {
      const { status, body } = w.get(`facets?q=${encodeURIComponent(q)}&fav=${fav.join(",")}`);
      expect([q, status]).toEqual([q, 200]);
      const { build, tagsTotal, ignored, ...f } = body;
      expect([q, ignored]).toEqual([q, undefined]);
      expect([q, f]).toEqual([q, facetCounts(w.engine, q, isFav)]);
    }
    // the values of `is:` count the favourites, in the context of the rest of the input
    for (const q of ["is:", "is:f", "#pet is:", "-is:fav is:", "is:fav is:", "(is:fav OR #pet) is:"]) {
      const local = localSuggest(w, q, fav), got = suggestOf(w, q, fav);
      expect([q, got.filters.filter((x) => /fav/.test(x.label))]).toEqual([q, local.filters.filter((x) => /fav/.test(x.label))]);
    }
    // titles pass the conditions with the favourites: `cha is:fav` offers only favourites
    for (const q of ["is:fav a", "a is:fav", "-is:fav a", "(is:fav OR #pet) a"]) expect([q, suggestOf(w, q, fav).titles]).toEqual([q, localSuggest(w, q, fav).titles]);
  }
  expect(suggestOf(mini, "is:f", favsOf(mini, 0)).filters.map((f) => f.label)).toEqual(["is:fav"]);
  expect(facetsOf(mini, "#pet").flags).not.toHaveProperty("fav");
});

test("fav is at most LIMITS.searchFavMax ids: more is a 400 on search, facets and suggest, the limit is published, the maximum itself passes", async () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `x/p${i}`).join(",");
  expect(SITE_LIMITS.fav.max).toBe(LIMITS.searchFavMax);
  expect(mini.get("meta").body.limits.fav).toEqual({ max: LIMITS.searchFavMax });
  const over = ids(LIMITS.searchFavMax + 1), at = ids(LIMITS.searchFavMax);
  for (const path of ["facets?q=a", "suggest?q=a"]) {
    expect(mini.get(`${path}&fav=${over}`)).toEqual({ status: 400, body: { build: mini.build, error: expect.stringContaining(`${LIMITS.searchFavMax}`), code: "bad_request" } });
    expect(mini.get(`${path}&fav=${at}`).status).toBe(200);
  }
  expect(await searchSite(mini.root, "chat", { fav: over })).toEqual({ status: 400, body: { error: expect.stringContaining(`${LIMITS.searchFavMax}`) } });
  expect((await searchSite(mini.root, "chat", { fav: at })).status).toBe(200);
  // repeats count once, empty items not at all
  expect((await searchSite(mini.root, "chat", { fav: `${at},x/p1,,` })).status).toBe(200);
});
