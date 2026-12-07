import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { changesOf } from "../site/src/lib/changes";
import { logSearch } from "../site/src/lib/data/log-search";
import { toPathNav } from "../site/src/lib/paths";
import { reviewQueue } from "../site/src/lib/review-queue";
import { buildSiteData } from "./export";
import { SITE_LIMITS, siteApi } from "./site-api";
import { collator } from "./text";
import { AT, bigWiki, fixtureWiki, siteDbOf } from "./site-api-wiki";
import { openSiteDb } from "./site-db";

// The read API over site.db, handler level (no HTTP: src/serve-site-api.test.ts): the shapes, the limits, the keyset paging, the errors.
// Two databases: the UI fixture (plus a verified page, a broken link, an orphan and two tags that share a slug) and a generated wiki of 300 pages made to give paging trouble.

type Model = Awaited<ReturnType<typeof buildSiteData>>;
type Api = { db: Database; build: string; model: Model; get: (path: string) => { status: number; body: any }; walk: (path: string, key?: string) => any[] };

async function api(root: string): Promise<Api> {
  const { file, buildId } = await siteDbOf(root), opened = openSiteDb(file);
  if (!opened.ok) throw new Error(`site.db: ${opened.error}`);
  const get = (path: string) => siteApi(opened.db, new URL(`http://localhost/api/site/${path}`), { build: buildId }) as { status: number; body: any };
  /** Every item of a list, followed by its cursors (never more than 1000 pages of it). */
  const walk = (path: string, key = "items") => {
    const out: any[] = [];
    for (let cursor: string | null = null, n = 0; n < 1000; n++) {
      const r = get(cursor ? `${path}${path.includes("?") ? "&" : "?"}cursor=${cursor}` : path);
      expect(r.status, path).toBe(200);
      out.push(...r.body[key]);
      if (!r.body.next) return out;
      cursor = r.body.next;
    }
    throw new Error(`${path}: the cursors never end`);
  };
  return { db: opened.db, build: buildId, model: await buildSiteData(root, () => {}, AT), get, walk };
}

let fx: Api, big: Api, plain: Api;
beforeAll(async () => {
  const root = fixtureWiki();
  writeFileSync(join(root, "wiki/concepts/delta.md"), [
    "---", "type: Concept", "title: Delta concept", "description: Verified, oddly tagged.", 'tags: [C++, "C#", C++]', "status: stable",
    "generated: { by: test, at: 2026-11-04T10:00:00+01:00 }", "verified: { by: human:test, at: 2026-11-04T12:00:00+01:00 }", "---",
    "Delta cites [Alpha](/wiki/concepts/alpha.md) and a [missing page](/wiki/concepts/absent.md).", "",
  ].join("\n"));
  writeFileSync(join(root, "wiki/concepts/lonely.md"), ["---", "type: Concept", "title: Lonely concept", "description: Nothing links here.", "tags: [alpha]", "status: draft", "---", "Alone.", ""].join("\n"));
  fx = await api(root);
  big = await api(bigWiki(300));
  const off = fixtureWiki();
  writeFileSync(join(off, "cortex.json"), "{}");
  plain = await api(off); // no review notion
}, 60_000);
afterAll(() => { for (const a of [fx, big, plain]) a?.db.close(); });

const bytes = (b: unknown) => new TextEncoder().encode(JSON.stringify(b)).length;
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

test("meta: the contract, the build, the counts of the model and the limits", () => {
  const { status, body } = big.get("meta"), { data, graph, paths } = big.model;
  expect(status).toBe(200);
  expect(body).toMatchObject({ build: big.build, site: 1, schema: 1, generatedAt: AT.toISOString(), space: null, locale: "en", contentLang: "en", features: { review: true, drafts: true }, content: ["resources"], limits: SITE_LIMITS });
  expect(body.counts).toMatchObject({ pages: data.pages.length, links: graph.links.length, tags: data.tags.length, log: data.log.length, paths: paths.length, verified: data.pages.filter((p) => p.verified).length });
  expect(Object.values(body.counts.byType).reduce((a: number, b) => a + (b as number), 0)).toBe(data.pages.length);
  expect(body.counts.byType).toMatchObject({ Concept: expect.any(Number), Entity: expect.any(Number), Synthesis: expect.any(Number), Source: 1 });
  expect(plain.get("meta").body.features.review).toBe(false);
  expect(bytes(body)).toBeLessThan(1024);
});

test("home: the sections of the front page, bounded, from the pages' degrees", () => {
  const { status, body } = big.get("home"), data = big.model.data;
  expect(status).toBe(200);
  expect(Object.keys(body)).toEqual(["build", "day", "content", "seed", "featured", "facts", "hubs", "people", "recent"]);
  expect(body.day).toBe(Math.floor(Date.parse(data.log[0]!.at) / 864e5));
  expect(body.content).toEqual(big.get("meta").body.content);
  expect(body.seed).toMatchObject({ total: data.pages.length, nbTags: data.tags.length });
  expect(body.seed.types.map((t: any) => t.type)).toEqual(["Concept", "Entity", "Synthesis", "Source"]);
  expect(body.seed.tags).toHaveLength(12);
  expect(body.seed.tags.map((t: any) => t.tag)).toEqual(big.get("tags").body.items.slice(0, 12).map((t: any) => t.tag));
  expect(body.seed.examples.map((e: any) => e.hint)).toEqual(expect.arrayContaining(["seed.tag", "seed.syntheses", "seed.drafts", "seed.unverified"]));
  expect(body.featured).toHaveLength(30);
  expect(body.featured.every((c: any) => (c.type === "Concept" || c.type === "Synthesis") && c.description && c.tags.length <= 4)).toBe(true);
  expect(body.featured.map((c: any) => c.degree)).toEqual([...body.featured.map((c: any) => c.degree)].sort((a, b) => b - a)); // best linked first
  expect(body.facts).toHaveLength(60);
  expect(Object.keys(body.facts[0]!)).toEqual(["id", "title", "description"]);
  expect(body.hubs).toHaveLength(6);
  expect(body.hubs.some((c: any) => c.type === "Source")).toBe(false);
  expect(body.people).toHaveLength(12);
  expect(body.people.every((c: any) => c.type === "Entity")).toBe(true);
  expect(bytes(body)).toBeLessThan(25 * 1024);
  const small = fx.get("home").body; // the fixture: the sections are what exists (the entity of the fixture is a note's page)
  expect(small.recent.map((c: any) => c.id).sort()).toEqual(fx.model.data.pages.filter((p) => p.fromNotes).map((p) => p.id).sort());
  expect(small.recent.every((c: any) => typeof c.at === "string" && c.at)).toBe(true);
});

test("pages: a list of cards in title order, with the filters of the doc", () => {
  const { data } = big.model, { body } = big.get("pages?limit=200");
  expect(body.total).toBe(data.pages.length);
  expect(body.items.map((c: any) => c.id)).toEqual(data.pages.slice(0, 200).map((p) => p.id)); // data.json's order
  expect(body.next).toEqual(expect.any(String));
  const alpha = body.items.find((c: any) => c.id === "concepts/alpha");
  expect(alpha).toEqual({ id: "concepts/alpha", type: "Concept", title: "Alpha concept", description: "The first concept of the fixture wiki.", tags: ["alpha", "graph"], status: "stable", needsReview: false, partial: false, fromNotes: true, degree: expect.any(Number), modified: Date.parse("2026-11-04T10:00:00+01:00") });
  const ids = (q: string) => big.walk(`pages?${q}&limit=25`).map((c: any) => c.id);
  const want = (f: (p: (typeof data.pages)[number]) => boolean) => data.pages.filter(f).map((p) => p.id);
  expect(ids("type=Synthesis")).toEqual(want((p) => p.type === "Synthesis"));
  expect(ids("type=synthesis")).toEqual(want((p) => p.type === "Synthesis")); // an open set, matched without regard to case
  expect(ids("type=Nothing")).toEqual([]);
  expect(ids("tag=t3")).toEqual(want((p) => p.tags.includes("t3")));
  expect(ids("status=draft")).toEqual(want((p) => p.status === "draft"));
  expect(ids("from_notes=1")).toEqual(want((p) => !!p.fromNotes));
  expect(ids("from_notes=false")).toEqual(want((p) => !p.fromNotes));
  expect(ids("review=never")).toEqual(want((p) => !p.verified));
  expect(ids("review=modified")).toEqual(want((p) => !!p.verified && p.needsReview));
  expect(ids("review=never,modified&type=Concept&status=stable")).toEqual(want((p) => (!p.verified || p.needsReview) && p.type === "Concept" && p.status === "stable"));
  expect(big.get("pages?tag=t3&limit=3").body.total).toBe(want((p) => p.tags.includes("t3")).length); // `total` counts the filter, not the page
  const verified = fx.get("pages?review=never,modified").body; // delta is reviewed and unchanged since
  expect(verified.items.map((c: any) => c.id)).not.toContain("concepts/delta");
  expect(fx.get("pages?tag=C%2B%2B").body.items.map((c: any) => c.id)).toEqual(["concepts/delta"]);
  expect(fx.get("pages?tag=C%2B%2B").body.items[0].tags).toEqual(["C#", "C++"]); // front-matter order and the repeat are not kept
  expect(plain.get("pages?review=never").body.total).toBe(0); // without the review notion nothing is queued
});

test("pages: every sort walks every page exactly once, in the order of the sort (ties, equal titles and pages with no date included)", () => {
  const { data, graph } = big.model, changes = new Map(changesOf(data.pages, data.log, Infinity).map((c) => [c.id, c.modified]));
  const degree = new Map(graph.nodes.map((n) => [n.id, n.degree]));
  const sorted = (cmp: (a: { id: string }, b: { id: string }) => number) => [...data.pages].sort(cmp).map((p) => p.id);
  const dated = data.pages.filter((p) => changes.has(p.id)), undated = data.pages.filter((p) => !changes.has(p.id));
  expect(undated.length).toBeGreaterThan(10); // NULL `modified`: where a naive keyset loses rows
  expect(new Set(dated.map((p) => changes.get(p.id))).size).toBeLessThan(dated.length / 5); // many equal dates
  expect(new Set(data.pages.map((p) => degree.get(p.id))).size).toBeLessThan(data.pages.length / 10); // many equal degrees
  expect(new Set(data.pages.map((p) => p.title)).size).toBeLessThan(data.pages.length); // equal titles

  const expected = {
    title: data.pages.map((p) => p.id),
    degree: sorted((a, b) => degree.get(b.id)! - degree.get(a.id)! || byId(a, b)),
    modified: sorted((a, b) => (changes.get(b.id) ?? -Infinity) - (changes.get(a.id) ?? -Infinity) || byId(a, b)),
  };
  for (const limit of [7, 50, 200, 1]) {
    for (const [sort, order] of Object.entries(expected)) {
      const ids = big.walk(`pages?sort=${sort}&limit=${limit}`).map((c: any) => c.id);
      expect(ids.length, `${sort} ${limit}`).toBe(data.pages.length);
      expect(new Set(ids).size, `${sort} ${limit}: duplicates`).toBe(ids.length);
      expect(ids, `${sort} ${limit}`).toEqual(order);
    }
  }
  // the same under a filter (the cursor is relative to the sort, the filter is repeated by the client)
  const synth = (sort: string) => big.walk(`pages?sort=${sort}&type=Synthesis&limit=9`).map((c: any) => c.id);
  for (const sort of ["title", "degree", "modified"] as const) expect(synth(sort)).toEqual(expected[sort].filter((id) => data.pages.find((p) => p.id === id)!.type === "Synthesis"));
});

test("pages: limits and parameters are checked (400), never clamped", () => {
  for (const q of ["limit=0", "limit=201", "limit=-1", "limit=abc", "limit=", "limit=1.5", "sort=random", "from_notes=maybe", "review=often", "review="]) {
    const r = big.get(`pages?${q}`);
    expect(r.status, q).toBe(400);
    expect(r.body).toMatchObject({ code: "bad_request", build: big.build, error: expect.any(String) });
  }
  expect(big.get("pages?limit=200").status).toBe(200);
  expect(big.get("pages?limit=1").body.items).toHaveLength(1);
  expect(big.get("pages?type=Concept&limit=3&sort=modified").status).toBe(200);
});

test("pages: a cursor is opaque and keyset; another build gives 409, a malformed or foreign key 400", () => {
  const first = big.get("pages?limit=5&sort=degree").body, cursor = first.next as string;
  const raw = JSON.parse(Buffer.from(cursor, "base64url").toString());
  expect(raw).toEqual({ k: [first.items[4].degree, first.items[4].id], b: big.build });
  const make = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const other = big.get(`pages?limit=5&sort=degree&cursor=${make({ ...raw, b: "0000000000000000" })}`);
  expect(other).toEqual({ status: 409, body: { build: big.build, error: expect.any(String), code: "stale_cursor" } });
  for (const bad of ["!!!", make("x"), make({ k: "x", b: big.build }), make({ k: [1], b: big.build }), make({ k: ["x", "y"], b: big.build }), make({ k: [1.5, "a"], b: big.build }), make({ k: [1, 2], b: big.build }), make({ k: [1, "a"] })]) {
    expect(big.get(`pages?limit=5&sort=degree&cursor=${bad}`).status, bad).toBe(400);
  }
  expect(big.get(`pages?limit=5&sort=modified&cursor=${make({ k: [null, "concepts/alpha"], b: big.build })}`).status).toBe(200); // the key of a page with no date
  expect(big.get(`pages?limit=5&sort=title&cursor=${make({ k: [null, "concepts/alpha"], b: big.build })}`).status).toBe(400); // but not for the other sorts
  // a stale cursor is refused on every list that has one
  for (const path of ["revs", "tags", "log", "review", "maintenance/stale"]) expect(big.get(`${path}?limit=1&cursor=${make({ k: [1, "x"], b: "other" })}`).status, path).toBe(409);
});

test("pages?ids=: cards in the order asked, the unknown listed apart, include= for the bodies", () => {
  const r = fx.get("pages?ids=concepts/beta,nope,concepts/alpha,concepts/beta").body;
  expect(r.items.map((c: any) => c.id)).toEqual(["concepts/beta", "concepts/alpha"]); // no duplicate
  expect(r.missing).toEqual(["nope"]);
  expect(r.items[0]).toMatchObject({ rev: expect.stringMatching(/^[0-9a-f]{16}$/), title: "Beta concept", tags: expect.any(Array) });
  expect(r.items[0].html).toBeUndefined(); // cards only by default
  const body = fx.get("pages?ids=concepts/alpha&include=html,md").body.items[0];
  expect(body.html).toContain("<");
  expect(body.md).toContain("Alpha links to");
  expect(body.toc).toBeUndefined();
  expect(fx.get("pages?ids=").body).toMatchObject({ items: [], missing: [] });
  const many = (n: number, extra = "") => big.get(`pages?ids=${big.model.data.pages.slice(0, n).map((p) => p.id).join(",")}${extra}`);
  expect(many(200).status).toBe(200);
  expect(many(201).status).toBe(400);
  expect(many(20, "&include=html").status).toBe(200);
  expect(many(21, "&include=html").status).toBe(400);
  expect(many(21, "&include=md").status).toBe(400);
  expect(many(21, "&include=toc,sources").status).toBe(200); // the 20 is for the heavy bodies only
  expect(many(1, "&include=nonsense").status).toBe(400);
});

test("pages/<id>: the whole page of an id with slashes, the parts asked for, the shared sources", () => {
  const { data } = fx.model, src = data.pages.find((p) => p.id === "concepts/alpha")!;
  const r = fx.get("pages/concepts/alpha");
  expect(r.status).toBe(200);
  expect(r.body.build).toBe(fx.build);
  expect(r.body.rev).toBe(fx.get("revs").body.items.find(([id]: string[]) => id === "concepts/alpha")[1]);
  const { page } = r.body;
  expect(page).toMatchObject({ id: "concepts/alpha", type: "Concept", title: src.title, status: "stable", generated: src.generated, html: src.html, toc: src.toc, notes: src.notes, needsReview: false, partial: false });
  expect(page.md).toBeUndefined(); // include=md only
  expect(page.sources).toEqual(src.sources);
  expect(page.backlinks).toEqual(src.backlinks);
  expect(page.related).toEqual(src.related);
  expect(Object.keys(r.body.shared).sort()).toEqual(src.related.filter((x) => data.pages.find((p) => p.id === x.id)!.sources.some((s) => src.sources.some((m) => m.id === s.id))).map((x) => x.id).sort());
  for (const [id, titles] of Object.entries<string[]>(r.body.shared)) expect(titles.length, id).toBeGreaterThan(0);
  expect(r.body.shared).toEqual(sharedOf(fx, src));

  const only = fx.get("pages/concepts/alpha?include=md,toc").body.page;
  expect(only.md).toBe(src.md);
  expect(only.toc).toEqual(src.toc);
  expect(only.html).toBeUndefined();
  expect(only.related).toBeUndefined();
  const bare = fx.get("pages/concepts/alpha?include=").body;
  expect(Object.keys(bare.page)).not.toContain("html");
  expect(bare.shared).toEqual({});
  expect(fx.get("pages/concepts%2Falpha").status).toBe(200); // an encoded slash
  expect(fx.get("pages/concepts/alpha/").status).toBe(200);
  expect(fx.get("pages/concepts/alpha?include=bogus").status).toBe(400);
  const gone = fx.get("pages/concepts/absent");
  expect(gone).toEqual({ status: 404, body: { build: fx.build, error: expect.any(String), code: "page_not_found" } });
  expect(fx.get("pages/%E0%A4%A").status).toBe(400); // not valid percent-encoding
  const sizes = big.model.data.pages.map((p) => bytes(big.get(`pages/${p.id}`).body));
  expect(Math.max(...sizes)).toBeLessThan(12 * 1024); // the budget of one page, uncompressed
});
test("pages/<id> with every part gives what data.json gives, for every page of a wiki with ties and repeats; only `tags` differ (alphabetical, once each)", () => {
  // what the static mirror of the wiki route is made of: the same fields, in the same order, so the same page is drawn (the fixture alone has no equal titles)
  const parts = "html,md,toc,notes,sources,backlinks,related", { pages } = big.model.data;
  expect(pages.length).toBeGreaterThan(300);
  let reordered = 0;
  for (const d of pages) {
    const { page, shared } = big.get(`pages/${d.id}?include=${parts}`).body;
    for (const k of ["html", "md", "toc", "notes", "sources", "backlinks", "related", "title", "description", "status", "type", "partial", "needsReview", "verified", "generated", "stale_after"] as const) expect(page[k], `${d.id}: ${k}`).toEqual(d[k]);
    expect(shared, d.id).toEqual(sharedOf(big, d));
    expect(page.tags, d.id).toEqual([...new Set(d.tags)].sort());
    if (JSON.stringify(page.tags) !== JSON.stringify(d.tags)) reordered++;
  }
  expect(reordered).toBeGreaterThan(0); // the generated front matters do repeat and unsort tags: the difference is real, and it is the only one
});

/** `sharedSources` of the site, computed from the model: what `shared` must be. */
function sharedOf(a: Api, page: Model["data"]["pages"][number]) {
  const mine = new Set(page.sources.map((s) => s.id)), out: Record<string, string[]> = {};
  for (const r of page.related) {
    const titles = a.model.data.pages.find((p) => p.id === r.id)!.sources.filter((s) => mine.has(s.id)).map((s) => s.title);
    if (titles.length) out[r.id] = [...new Set(titles)];
  }
  return out;
}

test("revs: every page's id and rev, by id, paged", () => {
  const { data } = big.model, all = big.walk("revs?limit=100");
  expect(all.map(([id]) => id)).toEqual(data.pages.map((p) => p.id).sort());
  expect(all.every(([, rev]) => /^[0-9a-f]{16}$/.test(rev))).toBe(true);
  expect(big.get("revs").body).toMatchObject({ total: data.pages.length, next: null }); // 305 pages: one page of 1000
  expect(big.get("revs?limit=5000").status).toBe(200);
  expect(big.get("revs?limit=5001").status).toBe(400);
  expect(bytes(big.get("revs?limit=5000").body)).toBeLessThan(150 * 1024);
});

test("tags: by count of distinct pages, then the French collation, every tag once, paged", () => {
  // data.json counts a tag repeated in one front matter twice (`ids`); site.db counts pages: the order follows that count
  const { data } = big.model, tags = data.tags.map((t) => ({ tag: t.tag, slug: t.slug, count: new Set(t.ids).size })).sort((a, b) => b.count - a.count || collator.compare(a.tag, b.tag));
  const order = tags.map((t) => t.tag), r = big.get("tags").body;
  expect(data.tags.some((t) => t.ids.length !== new Set(t.ids).size)).toBe(true);
  expect(r.items).toEqual(tags);
  expect(big.walk("tags?limit=4").map((t: any) => t.tag)).toEqual(order);
  expect(big.walk("tags?limit=1").map((t: any) => t.tag)).toEqual(order);
  expect(r.total).toBe(order.length);
  expect(fx.walk("tags?limit=1")).toHaveLength(fx.model.data.tags.length); // two tags share a slug: both are listed
  expect(fx.get("tags").body.items.filter((t: any) => t.slug === "c")).toHaveLength(2);
  expect(big.get("tags?limit=1001").status).toBe(400);
  expect(bytes(big.get("tags?limit=500").body)).toBeLessThan(25 * 1024);
});

test("log: the entries as the model has them (minus `search`), newest first, filtered and paged", () => {
  const { data } = big.model, expected = data.log.map(({ search, ...e }) => ({ ...e, counts: e.counts }));
  const all = big.walk("log?limit=13");
  expect(all).toEqual(expected);
  expect(all.some((e) => e.counts)).toBe(true);
  expect(all.some((e) => e.sources.length)).toBe(true);
  expect(all.some((e) => e.sourceRefs.length > e.sources.length) || data.log.every((e) => e.sourceRefs.length === e.sources.length)).toBe(true);
  expect(all.every((e) => !("search" in e))).toBe(true);
  expect(all.map(logSearch)).toEqual(data.log.map((e) => e.search)); // what the site rebuilds from an entry (lib/data/log-search.ts) is the `search` of data.json
  const r = big.get("log").body;
  expect(r.items).toHaveLength(50);
  expect(r.total).toBe(data.log.length);
  expect(Object.values<number>(r.kinds).reduce((a, b) => a + b, 0)).toBe(data.log.length);
  expect(big.walk("log?kind=lint&limit=9")).toEqual(expected.filter((e) => e.kind === "lint"));
  expect(big.get("log?kind=lint").body.kinds).toEqual(r.kinds); // the counts of the kinds ignore the kind filter, as a facet does
  const page = "concepts/p000";
  expect(big.walk(`log?page=${page}&limit=5`)).toEqual(expected.filter((e) => e.pages.some((p) => p.id === page)));
  expect(big.walk("log?q=about wiki&limit=10")).toEqual(data.log.filter((e) => ["about", "wiki"].every((w) => e.search.includes(w))).map(({ search, ...e }) => e)); // every word, anywhere
  expect(big.walk("log?q=50%25&limit=10").length).toBe(data.log.filter((e) => e.search.includes("50%")).length); // % is a character, not a wildcard
  expect(big.walk("log?q=50%25&limit=10").length).toBeGreaterThan(0);
  expect(big.get("log?q=ENTRY").body.total).toBe(data.log.filter((e) => e.search.includes("entry")).length); // folded
  expect(big.get(`log?q=${"a".repeat(201)}`).status).toBe(400);
  expect(big.get("log?limit=201").status).toBe(400);
  expect(bytes(big.get("log?limit=50").body)).toBeLessThan(25 * 1024);
});

test("changes: newest first, as changesOf", () => {
  const { data } = big.model, want = changesOf(data.pages, data.log, 300);
  expect(big.get("changes?limit=300").body.items).toEqual(want);
  expect(big.get("changes").body.items).toHaveLength(100);
  expect(big.get("changes?limit=3").body.items.map((c: any) => c.id)).toEqual(want.slice(0, 3).map((c) => c.id));
  expect(big.get("changes?limit=301").status).toBe(400);
  expect(big.get("changes").body.next).toBeUndefined(); // no cursor: a window
});

test("review: the queue of the site, paged; off without the review notion", () => {
  const queue = reviewQueue(big.model.data.pages);
  expect(queue.length).toBeGreaterThan(10);
  const items = big.walk("review?limit=11");
  expect(items).toEqual(queue);
  expect(big.get("review").body).toMatchObject({ enabled: true, total: queue.length });
  expect(plain.get("review").body).toMatchObject({ enabled: false, items: [], next: null, total: 0 });
  expect(big.get("review?limit=501").status).toBe(400);
});

test("paths: the list without steps, one path with them, the nav form; 404 for an unknown slug", () => {
  const { paths } = fx.model, list = fx.get("paths").body.items;
  expect(list).toEqual(paths.map(({ steps, ...p }) => ({ ...p, stepCount: steps.length })));
  expect(fx.get(`paths/${paths[0]!.slug}`).body.path).toEqual(paths[0]);
  expect(fx.get("path-nav").body.items).toEqual(paths.map(toPathNav));
  expect(fx.get("paths/no-such-path")).toEqual({ status: 404, body: { build: fx.build, error: expect.any(String), code: "not_found" } });
  expect(fx.get("paths/learn-the-fixture/").status).toBe(200);
});

test("maintenance: upkeep scalars, counts and the first of each list; the rest at maintenance/<kind>", () => {
  const m = fx.model.maintenance, r = fx.get("maintenance").body;
  expect(m.orphans.length).toBeGreaterThan(0);
  expect(m.broken.length).toBeGreaterThan(0);
  expect(r).toMatchObject({ raw: m.raw, staleDays: m.staleDays, review: true, counts: { orphans: m.orphans.length, broken: m.broken.length, stale: m.stale.length } });
  expect(r.orphans.items).toEqual(m.orphans);
  expect(r.broken.items).toEqual(m.broken);
  expect(r.stale.items).toEqual(m.stale);
  expect(fx.get("maintenance?limit=1").body.stale).toMatchObject({ items: m.stale.slice(0, 1), total: m.stale.length });
  expect(fx.walk("maintenance/stale?limit=1")).toEqual(m.stale);
  expect(fx.walk("maintenance/orphans?limit=1")).toEqual(m.orphans);
  expect(fx.walk("maintenance/broken")).toEqual(m.broken);
  const long = big.model.maintenance;
  expect(long.stale.length).toBeGreaterThan(50);
  expect(big.get("maintenance").body.stale.items).toHaveLength(50); // the first `limit`, 50 by default
  expect(big.get("maintenance").body.stale.next).toEqual(expect.any(String));
  expect(big.walk("maintenance/stale?limit=7")).toEqual(long.stale);
  expect(big.get("maintenance/other")).toEqual({ status: 404, body: { build: big.build, error: expect.any(String), code: "not_found" } });
  expect(big.get(`maintenance?cursor=${Buffer.from(JSON.stringify({ k: [1], b: big.build })).toString("base64url")}`).status).toBe(400);
  expect(big.get("maintenance?limit=201").status).toBe(400);
  expect(bytes(big.get("maintenance").body)).toBeLessThan(20 * 1024);
});

test("routes: every body carries the build, the unknown is a 404, the graph and the search are not here yet", () => {
  for (const path of ["meta", "home", "pages", "pages/concepts/alpha", "pages/absent", "revs", "tags", "log", "changes", "review", "paths", "paths/x", "path-nav", "maintenance", "maintenance/orphans", "nope", "meta/x", "pages?limit=0", "graph/overview", "suggest?q=a", "facets", ""]) {
    expect(fx.get(path).body.build, path).toBe(fx.build);
  }
  for (const path of ["nope", "meta/x", "home/x", "graph/overview", "graph/area?x0=0", "suggest?q=a", "facets", "", "tags/x", "log/x"]) {
    expect(fx.get(path), path).toEqual({ status: 404, body: { build: fx.build, error: expect.any(String), code: "not_found" } });
  }
  expect(fx.get("meta/").status).toBe(200); // a trailing slash is the same route
  expect(siteApi(fx.db, new URL("http://localhost/elsewhere"), { build: fx.build }).status).toBe(404);
  expect(siteApi(fx.db, new URL("http://localhost/api/sitemap"), { build: fx.build }).status).toBe(404);
});

test("payload budgets (uncompressed) at the scale of the fixture and of 300 generated pages", () => {
  for (const a of [fx, big]) {
    expect(bytes(a.get("meta").body)).toBeLessThan(1 * 1024);
    expect(bytes(a.get("home").body)).toBeLessThan(25 * 1024);
    expect(bytes(a.get("pages?limit=50").body)).toBeLessThan(15 * 1024);
    expect(bytes(a.get("log?limit=50").body)).toBeLessThan(25 * 1024);
    expect(bytes(a.get("tags?limit=500").body)).toBeLessThan(25 * 1024);
    expect(bytes(a.get("revs?limit=5000").body)).toBeLessThan(150 * 1024);
    expect(bytes(a.get("maintenance").body)).toBeLessThan(20 * 1024);
    expect(bytes(a.get("pages?limit=200").body)).toBeLessThan(400 * 1024); // a hard cap of the doc: 2 MB, 400 KB above which a call is a smell
  }
});
