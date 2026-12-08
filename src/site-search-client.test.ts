import type { Database } from "bun:sqlite";
import Fuse from "fuse.js";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardsVia, type Get } from "../site/src/lib/data/page-query";
import { facetsBody, suggestBody } from "../site/src/lib/data/shapes";
import { parseQuery } from "../site/src/lib/query";
import { buildTerms, createEngine, facetCounts, search, suggest } from "../site/src/lib/search-engine";
import { apiCounters, favOnly, favRows, rows, rowsFrom, serverAsks, type Hybrid } from "../site/src/lib/server-search";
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

test("the is:fav rule: operators only lists the favourites that pass them, by title, as the engine did; anything else goes to the server", async () => {
  const favIds = new Set(fx.engine.docs.filter((_, i) => i % 2 === 0).map((d) => d.id)), isFav = (id: string) => favIds.has(id);
  const cards = await cardsVia(fx.get, [...favIds]);
  for (const q of ["is:fav", "is:fav #alpha", "is:fav type:concept", "is:fav -status:draft", "type:concept is:fav", "is:fav is:verified", "est:favori type:entity"]) {
    const p = parseQuery(q);
    expect(favOnly(p), q).toBe(true);
    expect(serverAsks(p), q).toBe(false);
    const want = search(fx.engine, q, isFav, 1000).hits.map((h) => h.doc.id);
    expect(favRows(cards, p, isFav).map((r) => r.doc.id), q).toEqual(want);
  }
  expect(favRows(cards, parseQuery("is:fav"), isFav).length).toBeGreaterThan(0); // not vacuous
  for (const q of ["alpha is:fav", `"zebracorn" is:fav`, "is:fav -alpha", "(is:fav OR #alpha)", "#alpha", "-is:fav", "type:concept"]) {
    expect(favOnly(parseQuery(q)), q).toBe(false);
    expect(serverAsks(parseQuery(q)), q).toBe(true);
  }
  expect(serverAsks(parseQuery(""))).toBe(false);
});

test("the is:fav rule on a wiki with trust data: verified, review, partial and draft favourites are listed as the engine lists them", async () => {
  const docs = mini.engine.docs, favIds = new Set(docs.map((d) => d.id)), isFav = (id: string) => favIds.has(id);
  const cards = await cardsVia(mini.get, docs.map((d) => d.id));
  for (const q of ["is:fav is:verified", "is:fav is:unverified", "is:fav is:review", "is:fav is:partial", "is:fav status:draft", "is:fav #pet -type:source", "-is:partial is:fav"]) {
    const want = search(mini.engine, q, isFav, 1000).hits.map((h) => h.doc.id);
    expect(want.length, q).toBeGreaterThan(0);
    expect(favRows(cards, parseQuery(q), isFav).map((r) => r.doc.id), q).toEqual(want);
  }
});

test("apiCounters: the server's counters plus the favourites among the rows shown; computed over the rows when is:fav was left out", async () => {
  const isFav = (id: string) => id === "concepts/chat" || id === "sources/src";
  for (const q of ["", "#pet", "type:concept", "is:verified", "#animal -type:source", "status:draft", "is:partial"]) {
    const shown = q ? search(mini.engine, q, isFav, 1000).hits.map((h) => h.doc) : mini.engine.docs;
    const counters = apiCounters(facetsBody((await mini.get(`facets?q=${encodeURIComponent(q)}`)).body), shown, isFav);
    expect(counters, q).toEqual(facetCounts(mini.engine, q, isFav)); // the engine's own, favourites included, when every match is shown
  }
  const q = "#pet is:fav", a = facetsBody((await mini.get(`facets?q=${encodeURIComponent(q)}`)).body);
  expect(a.ignored).toBe(true);
  const shown = favRows(await cardsVia(mini.get, ["concepts/chat", "sources/src"]), parseQuery(q), isFav).map((r) => r.doc);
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
