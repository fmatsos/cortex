import type { Database } from "bun:sqlite";
import Fuse from "fuse.js";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardsVia, favQuery, type Get } from "../site/src/lib/data/page-query";
import { facetsBody, suggestBody } from "../site/src/lib/data/shapes";
import { parseQuery } from "../site/src/lib/query";
import { buildTerms, createEngine, facetCounts, search, suggest } from "../site/src/lib/search-engine";
import { apiCounters, favOnly, favRows, rows, rowsFrom, sendable, serverAsks, usesFav, type Hybrid } from "../site/src/lib/server-search";
import { buildSiteData } from "./export";
import { siteApi } from "./site-api";
import { AT, bigWiki, fixtureWiki } from "./site-api-wiki";
import { openSiteDb, publishSiteDb, writeSiteDb } from "./site-db";

// Step 5b: what the site reads in api mode (no search-index.json) is the same thing the local engine gives: the cards of `pages?ids=` are the engine's docs
// (minus the text), `facets` and `suggest` map to the engine's shapes, and the `is:fav` rule lists what the engine listed. Run against the live handler.
type Wiki = { root: string; db: Database; build: string; engine: ReturnType<typeof createEngine>; get: Get; calls: string[] };
const roots: string[] = [], dbs: Database[] = [];

async function exported(root: string): Promise<Wiki> {
  roots.push(root);
  const model = await buildSiteData(root, () => {}, AT), file = join(root, ".cortex/site.db");
  mkdirSync(join(root, ".cortex"), { recursive: true });
  const w = writeSiteDb(file, { ...model, generatedAt: AT });
  publishSiteDb(w.tmp, file);
  const opened = openSiteDb(file);
  if (!opened.ok) throw new Error(opened.error);
  dbs.push(opened.db);
  const docs = model.search.docs.map((d) => ({ ...d, tags: [...new Set(d.tags)].sort() }));
  const engine = createEngine({ docs, terms: buildTerms(docs), vocab: model.search.vocab }, Fuse);
  const calls: string[] = [];
  const get: Get = async (path) => { calls.push(path); return siteApi(opened.db, new URL(`http://localhost/api/site/${path}`), { build: w.buildId }) as { status: number; body: any }; };
  return { root, db: opened.db, build: w.buildId, engine, get, calls };
}

// a small French wiki with what the UI fixture lacks: a verified page, one that needs review, a draft, a Source citing a partial raw source (as in site-search.test.ts)
const page = (fm: Record<string, unknown>, body: string) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n\n${body}\n`;
function miniWiki(): string {
  const root = mkdtempSync(join(tmpdir(), "cortex-site-client-"));
  for (const d of ["wiki/concepts", "wiki/entities", "wiki/sources", "raw/x"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "cortex.json"), JSON.stringify({ drafts: true, review: true }));
  const w = (path: string, fm: Record<string, unknown>, body: string) => writeFileSync(join(root, path), page({ type: "Concept", status: "stable", ...fm }, body));
  w("wiki/concepts/chat.md", { title: "Chat", description: "Le chat dort.", tags: ["animal", "pet"], verified: { by: "human:me", at: "2026-02-01" }, generated: { by: "agent", at: "2026-01-01" } }, "Le chat dort sur le canapé.");
  w("wiki/concepts/chien.md", { title: "Chien", description: "Le chien aboie.", tags: ["animal"], status: "draft" }, "Le chien aboie et poursuit le chat.");
  w("wiki/entities/garfield.md", { type: "Entity", title: "Garfield", description: "Un matou.", tags: ["pet"], generated: { by: "agent", at: "2026-03-01" }, verified: { by: "human:me", at: "2026-02-01" } }, "Un chat orange.");
  w("wiki/concepts/lasagnes.md", { type: "Synthesis", title: "Lasagnes", description: "Un plat.", tags: [] }, "Pâtes. Voir [le chat](/wiki/concepts/chat.md).");
  w("wiki/sources/src.md", { type: "Source", title: "Source du chat", description: "Un article.", tags: ["pet"], sources: [{ id: "s1", title: "Article", resource: "/raw/x/source.md" }] }, "Le chat en bref.");
  writeFileSync(join(root, "raw/x/source.md"), "---\nid: s1\ntitle: Article\npartial: true\n---\n\nTexte tronqué.\n");
  return root;
}

let fx: Wiki, big: Wiki, mini: Wiki;
beforeAll(async () => { fx = await exported(fixtureWiki()); big = await exported(bigWiki(300)); mini = await exported(miniWiki()); }, 120_000);
afterAll(() => { for (const d of dbs) d.close(); for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const noText = <T extends { text: string }>(d: T): T => ({ ...d, text: "" });

test("cardsVia: the cards are the engine's docs without the text, in id order, the missing left out, 200 ids a request", async () => {
  const ids = fx.engine.docs.map((d) => d.id);
  const got = await cardsVia(fx.get, [...ids].reverse().concat("nope/missing", ids[0]!));
  expect(got.map((d) => d.id)).toEqual([...ids].reverse()); // duplicates once, the unknown id absent
  const by = new Map(fx.engine.docs.map((d) => [d.id, noText(d)]));
  for (const d of got) expect(d, d.id).toEqual(by.get(d.id)!);
  expect(got.some((d) => d.tags.length)).toBe(true); // not vacuous
  // 305 pages: two requests (200 and 105), every doc equal to the engine's
  big.calls.length = 0;
  const all = big.engine.docs.map((d) => d.id), docs = await cardsVia(big.get, all);
  expect(docs.length).toBe(all.length); // 305: the generated 300 and the fixture pages
  expect(big.calls.length).toBe(2);
  const bigBy = new Map(big.engine.docs.map((d) => [d.id, noText(d)]));
  for (const d of docs) expect(d, d.id).toEqual(bigBy.get(d.id)!);
  // the trust fields: `verified` is the engine's boolean (the card carries an object), `needsReview`, `partial` and a draft's status survive
  const m = await cardsVia(mini.get, mini.engine.docs.map((d) => d.id));
  expect(m).toEqual(mini.engine.docs.map(noText));
  expect([m.some((d) => d.verified), m.some((d) => !d.verified), m.some((d) => d.needsReview), m.some((d) => d.partial), m.some((d) => d.status === "draft")]).toEqual([true, true, true, true, true]);
  await expect(cardsVia(async () => ({ status: 503, body: { code: "unavailable" } }), ["a"])).rejects.toThrow("503");
  expect(await cardsVia(fx.get, [])).toEqual([]);
});

test("facetsBody keeps the engine's counters (fav is the browser's, said by ignored) and suggestBody the filters, terms and titles", async () => {
  const f = facetsBody((await fx.get(`facets?q=${encodeURIComponent("#alpha")}`)).body);
  const local = facetCounts(fx.engine, "#alpha", () => false);
  expect(f.facets).toEqual({ ...local, flags: { ...local.flags, fav: 0 } });
  expect(f.ignored).toBe(false);
  expect(facetsBody((await fx.get(`facets?q=${encodeURIComponent("#alpha is:fav")}`)).body).ignored).toBe(true);
  const s = suggestBody((await fx.get(`suggest?q=${encodeURIComponent("type:")}`)).body);
  expect(s.filters.map((x) => x.label)).toEqual(suggest(fx.engine, "type:", () => false).filters.map((x) => x.label));
  expect(s.titles).toEqual([]);
  const t = suggestBody((await fx.get(`suggest?q=alp`)).body);
  expect(t.titles.map((x) => x.id)).toEqual(suggest(fx.engine, "alp", () => false).titles.map((x) => x.id));
  expect(t.titles.length).toBeGreaterThan(0);
  expect(t.terms).toEqual(suggest(fx.engine, "alp", () => false).terms); // the vocabulary completion, as the palette shows the engine's
  expect(t.terms.length).toBeGreaterThan(0);
  expect(suggestBody({ filters: [], titles: [] }).terms).toEqual([]); // a server before v0.28.0 has none
});

test("the favourites go with the request: sendable (at most 500, a URL that fits), favQuery, usesFav; the server then answers with the engine's counters, flags.fav included", async () => {
  expect(sendable(Array.from({ length: 500 }, (_, i) => `concepts/page-${i}`))).toBeUndefined(); // 500 ids of this length overrun the URL ceiling
  expect(sendable(Array.from({ length: 500 }, (_, i) => `c/${i}`))).toHaveLength(500); // the maximum itself, short ids
  expect(sendable(Array.from({ length: 501 }, (_, i) => `c/${i}`))).toBeUndefined();
  expect(sendable([])).toEqual([]);
  expect(favQuery(undefined)).toBe("");
  expect(favQuery([])).toBe("&fav=");
  expect(favQuery(["concepts/alpha", "a b"])).toBe("&fav=concepts%2Falpha,a%20b");
  for (const [q, want] of [["is:fav", true], ["alpha is:fav", true], ["-is:fav", true], ["(#alpha OR est:favori)", true], ["alpha", false], ["#alpha is:verified", false], ["", false]] as const) expect([q, usesFav(parseQuery(q))]).toEqual([q, want]);
  // `is:fav` alone is a query for the server now (it lists the favourites that pass the operators, by title)
  for (const q of ["is:fav", "-is:fav", "is:fav #alpha"]) expect(serverAsks(parseQuery(q)), q).toBe(true);
  expect(serverAsks(parseQuery(""))).toBe(false);
  const mine = (w: Wiki, pick: (i: number) => boolean) => w.engine.docs.filter((_, i) => pick(i)).map((d) => d.id);
  for (const [w, favIds, list] of [
    [fx, mine(fx, (i) => i % 2 === 0), ["", "#alpha", "is:fav", "is:fav #alpha", "-is:fav", "type:concept is:fav", "(#alpha OR is:fav)"]],
    [mini, mine(mini, (i) => i !== 1), ["", "#pet", "is:fav", "is:fav is:verified", "is:fav status:draft", "-is:partial is:fav", "#pet is:fav"]],
  ] as const) {
    const isFav = (id: string) => favIds.includes(id);
    for (const q of list) {
      const f = facetsBody((await w.get(`facets?q=${encodeURIComponent(q)}${favQuery(favIds)}`)).body);
      expect([q, f.ignored]).toEqual([q, false]);
      expect([q, f.facets]).toEqual([q, facetCounts(w.engine, q, isFav)]); // flags.fav included, whatever the number of matches
    }
  }
  expect(facetsBody((await fx.get(`facets?q=is%3Afav${favQuery(mine(fx, (i) => i % 2 === 0))}`)).body).facets.flags.fav).toBeGreaterThan(0); // not vacuous
});

test("apiCounters: the server's counters as they are when it was sent the favourites; computed over the rows shown when it left is:fav out (too many to send)", async () => {
  const isFav = (id: string) => id === "concepts/chat" || id === "sources/src";
  for (const q of ["", "#pet", "type:concept", "is:verified", "#animal -type:source", "status:draft", "is:partial"]) {
    const a = facetsBody((await mini.get(`facets?q=${encodeURIComponent(q)}${favQuery(["concepts/chat", "sources/src"])}`)).body);
    expect(apiCounters(a, [], isFav), q).toEqual(facetCounts(mini.engine, q, isFav)); // the rows are not read: the answer is complete
  }
  const q = "#pet is:fav", a = facetsBody((await mini.get(`facets?q=${encodeURIComponent(q)}`)).body);
  expect(a.ignored).toBe(true);
  const shown = search(mini.engine, q, isFav, 1000).hits.map((h) => h.doc);
  const c = apiCounters(a, shown, isFav);
  expect([c.total, c.flags.fav, shown.length]).toEqual([2, 2, 2]); // the server counted #pet (3 pages), the rows are the 2 favourites
  expect(a.facets.total).toBe(3);
});

test("rowsFrom on cards applies is:fav to the server's hits as rows does on the engine's docs (metadata queries)", async () => {
  const docs = fx.engine.docs, favIds = new Set(docs.filter((_, i) => i % 3 === 0).map((d) => d.id)), isFav = (id: string) => favIds.has(id);
  const cards = new Map((await cardsVia(fx.get, docs.map((d) => d.id))).map((d) => [d.id, d]));
  const res: Hybrid = { ignored: ["is:fav"], hits: docs.map((d) => ({ id: d.id, title: d.title, type: d.type, extract: "", match: "lexical" as const })) };
  for (const q of ["is:fav", "type:concept is:fav", "#alpha is:fav", "-is:fav", "-is:fav type:concept", "is:fav status:stable"]) {
    const p = parseQuery(q);
    const viaCards = rowsFrom((id) => { const doc = cards.get(id); return doc && { doc }; }, p, res, isFav).map((r) => r.doc.id);
    const viaEngine = rows(fx.engine, p, res, isFav).map((r) => r.doc.id);
    expect(viaCards, q).toEqual(viaEngine);
  }
  // without is:fav in the answer nothing is filtered (the server did it all)
  expect(rowsFrom((id) => { const doc = cards.get(id); return doc && { doc }; }, parseQuery("#alpha"), { hits: res.hits, ignored: [] }, () => false).length).toBe(docs.length);
});

test("favourites too many to send (sendable undefined): a query of is:fav and operators only is listed from the favourites' cards, as the engine lists it", async () => {
  const favIds = fx.engine.docs.filter((_, i) => i % 2 === 0).map((d) => d.id), isFav = (id: string) => favIds.includes(id);
  expect(sendable(Array.from({ length: 501 }, (_, i) => `c/${i}`))).toBeUndefined();
  const cards = await cardsVia(fx.get, favIds);
  for (const q of ["is:fav", "is:fav #alpha", "is:fav type:concept", "type:concept is:fav", "est:favori type:entity"]) {
    const p = parseQuery(q);
    expect(favOnly(p), q).toBe(true);
    expect(favRows(cards, p, isFav).map((r) => r.doc.id), q).toEqual(search(fx.engine, q, isFav, 1000).hits.map((h) => h.doc.id));
  }
  expect(favRows(cards, parseQuery("is:fav"), isFav).length).toBeGreaterThan(0);
  for (const q of ["alpha is:fav", "is:fav -alpha", "(is:fav OR #alpha)", "-is:fav", "#alpha"]) expect(favOnly(parseQuery(q)), q).toBe(false);
});
