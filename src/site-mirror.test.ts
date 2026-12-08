import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { sharedSources } from "../site/src/lib/article";
import { changesOf } from "../site/src/lib/changes";
import { drain, drainMaintenance, pageEndpoint, PAGE_INCLUDE, pagesText, siteEndpoint, WHOLE, type Get } from "../site/src/lib/data/page-query";
import { HOME_LOG, homeOf, logOf, maintenanceOf, pathsOf, reviewOf, tagsOf } from "../site/src/lib/data/shapes";
import type { Key } from "../site/src/lib/i18n/index";
import { briefs } from "../site/src/lib/news";
import { withIds } from "../site/src/lib/log-view";
import { TYPES } from "../site/src/lib/type-meta";
import { reviewQueue } from "../site/src/lib/review-queue";
import type { GraphData, LogEntryData, PageData, SiteData } from "../site/src/lib/types";
import { exportSite } from "./export";
import { siteApiRoute, siteDbReader } from "./site-api-route";
import { fixtureWiki } from "./site-api-wiki";

// The static mirror of the page API (`api/site/pages/<id>.json`, site/src/routes/api/site/) and the two build modes (`cortex export --data static|api`).
// The UI fixture is exported for real, once in each mode.
let root: string, staticOut: string, apiOut: string;
beforeAll(async () => {
  root = fixtureWiki();
  // an id with spaces, accents and characters that are special in a URL: the mirror file must be where a host that decodes the request finds it
  await Bun.write(join(root, "wiki/concepts/été c++ & x.md"), "---\ntype: Concept\ntitle: Été en C++\ndescription: Special characters in the id.\ntags: [alpha]\nstatus: stable\n---\nVoir [Alpha](/wiki/concepts/alpha.md).\n");
  staticOut = join(root, ".cortex/site-static");
  apiOut = join(root, ".cortex/site-api");
  await exportSite(root, staticOut, () => {});
  await exportSite(root, apiOut, () => {}, "api");
}, 120_000);
afterAll(() => { for (const o of [staticOut, apiOut]) rmSync(o, { recursive: true, force: true }); });

const files = (d: string) => (readdirSync(d, { recursive: true }) as string[]).filter((f) => statSync(join(d, f)).isFile()).map((f) => f.split("\\").join("/")).sort();
const data = () => JSON.parse(readFileSync(join(root, ".cortex/site-data/data.json"), "utf8")) as SiteData;
const siteFile = (f: string) => JSON.parse(readFileSync(join(root, ".cortex/site-data", f), "utf8"));
const LISTS = ["tags", "log", "changes", "review", "maintenance", "paths"]; // the list routes (step 3, batch A), `paths/<slug>/` included
const HOME = "home"; // its mirror file (batch B), read by `/` and `/search/`
const mirror = (id: string) => JSON.parse(readFileSync(join(staticOut, `api/site/pages/${id}.json`), "utf8"));
const listMirror = (name: string) => JSON.parse(readFileSync(join(staticOut, `api/site/${name}.json`), "utf8"));

test("static mode: one mirror file per page, and no per-page __data.json for the wiki route", () => {
  const ids = data().pages.map((p) => p.id).sort();
  expect(ids.length).toBeGreaterThan(3);
  expect(files(staticOut).filter((f) => f.startsWith("api/site/pages/"))).toEqual(ids.map((id) => `api/site/pages/${id}.json`));
  for (const id of ids) {
    expect(existsSync(join(staticOut, `wiki/${id}/index.html`))).toBe(true);
    expect(existsSync(join(staticOut, `wiki/${id}/__data.json`))).toBe(false);
  }
});

test("the mirror file of a page is the body of the live endpoint (same handler, same parts), without `build`", async () => {
  const reader = siteDbReader(join(root, ".cortex/site.db"));
  expect(reader.get()).toBeDefined(); // published by the export
  for (const p of data().pages) {
    const url = new URL(`http://localhost${pageEndpoint(p.id)}?include=${PAGE_INCLUDE}`);
    const res = siteApiRoute(new Request(url), url, reader, () => {});
    expect(res.status, p.id).toBe(200);
    const { build, ...live } = (await res.json()) as { build: string };
    expect(build).toMatch(/^[0-9a-f]{16}$/);
    expect(mirror(p.id), p.id).toEqual(live);
    expect(JSON.stringify(mirror(p.id))).not.toContain(build); // nothing global: one changed page must not change the others (the offline update)
  }
  reader.close();
});

test("the mirror gives the page what data.json gave it: the same content, `md` included (Copy the Markdown, journey export)", () => {
  const { pages } = data();
  for (const d of pages) {
    const { page, shared } = mirror(d.id) as { page: PageData; shared: Record<string, string[]> };
    const same = JSON.parse(JSON.stringify({
      id: d.id, type: d.type, title: d.title, description: d.description, status: d.status, verified: d.verified, generated: d.generated, stale_after: d.stale_after,
      needsReview: d.needsReview, partial: d.partial, html: d.html, md: d.md, sources: d.sources, notes: d.notes, toc: d.toc, backlinks: d.backlinks, related: d.related,
    }));
    expect(page, d.id).toMatchObject(same);
    expect(typeof page.md).toBe("string");
    expect([...page.tags].sort(), d.id).toEqual([...d.tags].sort()); // site.db keeps a page's tags in alphabetical order, data.json in the order of the front matter
    expect(shared, d.id).toEqual(sharedSources(d, pages));
  }
});

test("a page id with spaces, accents, `+` and `&`: the mirror file and the page folder carry the decoded id, as a static host looks them up", () => {
  expect(data().pages.map((p) => p.id)).toContain("concepts/été c++ & x");
  expect(existsSync(join(staticOut, "api/site/pages/concepts/été c++ & x.json"))).toBe(true);
  expect(existsSync(join(staticOut, "wiki/concepts/été c++ & x/index.html"))).toBe(true);
  expect(mirror("concepts/été c++ & x").page.title).toBe("Été en C++");
  expect(pageEndpoint("concepts/été c++ & x?#%")).toBe("/api/site/pages/concepts/%C3%A9t%C3%A9%20c++%20&%20x%3F%23%25");
});

test("a page that does not exist is not mirrored: the live handler's 404", () => {
  expect(existsSync(join(staticOut, "api/site/pages/concepts/absent.json"))).toBe(false);
});

test("api mode: the wiki route is not prerendered and no mirror is written; the rest of the site and site.db are the same", () => {
  const api = files(apiOut), stat = files(staticOut);
  expect(api.filter((f) => f.startsWith("api/") || f.startsWith("wiki/"))).toEqual([]);
  expect(api).toContain("404.html"); // the shell that a deep link falls to
  expect(readFileSync(join(apiOut, "index.html"), "utf8")).toBe(readFileSync(join(apiOut, "404.html"), "utf8")); // `/` is not prerendered (batch B): the shell is its index.html (step 6a)
  expect(readFileSync(join(staticOut, "index.html"), "utf8")).not.toBe(readFileSync(join(staticOut, "404.html"), "utf8")); // a static build keeps its prerendered home
  expect(api).not.toContain("search/index.html");
  for (const f of ["graph.json", "paths.json"]) expect(api).toContain(f); // not converted (yet): static files still
  // step 5b: the api site searches through the server (`/api/search`, `facets`, `suggest`): no local index to list, precache or download
  expect(api).not.toContain("search-index.json");
  expect(stat).toContain("search-index.json");
  const converted = (f: string) => f.startsWith("api/") || f.startsWith("wiki/") || LISTS.some((r) => f.startsWith(`${r}/`)) || f === "index.html" || f === "search-index.json" || f.startsWith("search/") || f.startsWith("_app/");
  expect(api.filter((f) => LISTS.some((r) => f.startsWith(`${r}/`)))).toEqual([]); // the list routes are not prerendered either
  expect(stat.filter((f) => !converted(f))).toEqual(api.filter((f) => !converted(f)));
  const sw = (o: string) => readFileSync(join(o, "service-worker.js"), "utf8");
  expect(sw(staticOut)).toContain("api/site/pages/concepts/alpha.json");
  expect(sw(apiOut)).not.toContain("api/site/pages/concepts/alpha.json");
  expect(sw(staticOut)).toContain("search-index.json");
  expect(sw(apiOut)).not.toContain("search-index.json"); // never in the offline manifest: "Download the whole wiki" cannot ask for it
  expect(existsSync(join(root, ".cortex/site.db"))).toBe(true); // written whatever the mode: serve reads it
});

test("the build mode is part of the frontend version: the same wiki built in the two modes does not share its caches", () => {
  const version = (o: string) => JSON.parse(readFileSync(join(o, "_app/version.json"), "utf8")).version as string;
  expect(version(staticOut)).toMatch(/^[0-9a-f]{12}$/);
  expect(version(apiOut)).not.toBe(version(staticOut));
  const bundle = (o: string) => files(o).filter((f) => f.startsWith("_app/immutable/") && f.endsWith(".js")).map((f) => readFileSync(join(o, f), "utf8")).join("\n");
  expect(bundle(apiOut)).toContain("site api"); // http-source is in the api bundle (its error message), the mirror's source is not
  expect(bundle(staticOut)).toContain("site mirror");
});

test("the build mode comes from exportSite, not from the environment: a stray CORTEX_SITE_MODE changes nothing", async () => {
  process.env.CORTEX_SITE_MODE = "api";
  try {
    const out = join(root, ".cortex/site-env");
    await exportSite(root, out, () => {});
    expect(files(out).some((f) => f.startsWith("api/site/pages/"))).toBe(true);
    expect(JSON.parse(readFileSync(join(out, "_app/version.json"), "utf8")).version).toBe(JSON.parse(readFileSync(join(staticOut, "_app/version.json"), "utf8")).version);
    rmSync(out, { recursive: true, force: true });
  } finally { delete process.env.CORTEX_SITE_MODE; }
}, 60_000);

// The list routes (tags, log, changes, review, maintenance, paths, paths/<slug>): their mirror is the whole live list, and what the routes read from it is what data.json gave them.
const liveGet = (reader: ReturnType<typeof siteDbReader>): Get => async (path) => {
  const url = new URL(`http://localhost${siteEndpoint(path)}`), res = siteApiRoute(new Request(url), url, reader, () => {});
  return { status: res.status, body: await res.json() };
};
const noBuild = ({ build: _, ...rest }: Record<string, any>) => rest;

test("static mode: the list mirror files, one `paths/<slug>.json` per reading path, and no __data.json for the list routes", () => {
  const slugs = (siteFile("paths.json") as { slug: string }[]).map((p) => p.slug);
  expect(slugs.length).toBeGreaterThan(0);
  expect(files(staticOut).filter((f) => f.startsWith("api/") && !f.startsWith("api/site/pages/"))).toEqual(
    [...[HOME, ...LISTS].map((n) => `api/site/${n}.json`), ...slugs.map((s) => `api/site/paths/${s}.json`)].sort());
  for (const r of LISTS) {
    expect(existsSync(join(staticOut, `${r}/index.html`)), r).toBe(true);
    expect(existsSync(join(staticOut, `${r}/__data.json`)), r).toBe(false);
  }
  for (const s of slugs) expect(existsSync(join(staticOut, `paths/${s}/__data.json`))).toBe(false);
});

test("a list mirror is the whole live list (every page of the cursor, whatever the page size), without `build`", async () => {
  const reader = siteDbReader(join(root, ".cortex/site.db")), get = liveGet(reader);
  for (const name of ["tags", "log", "review"] as const) {
    const whole = await drain(get, WHOLE[name]), small = await drain(get, `${name}?limit=1`);
    expect(small.items.length, name).toBe(whole.total); // one request per item: the cursor walk gives the same list
    expect(small, name).toEqual({ ...whole, items: small.items });
    expect(listMirror(name), name).toEqual(noBuild(whole));
    expect(whole.next).toBeNull();
  }
  expect(listMirror("changes")).toEqual(noBuild((await get(WHOLE.changes)).body));
  expect(listMirror("paths")).toEqual(noBuild((await get("paths")).body));
  const m = await drainMaintenance(get), small = noBuild(await drainMaintenance(async (p) => get(p.replace("limit=200", "limit=1"))));
  expect(listMirror("maintenance")).toEqual(noBuild(m));
  for (const list of ["orphans", "broken", "stale"]) expect(small[list].items.length, list).toBe(m[list].total); // lists drained through `maintenance/<list>`
  expect(small).toEqual(noBuild(m));
  for (const p of siteFile("paths.json") as { slug: string }[]) expect(JSON.parse(readFileSync(join(staticOut, `api/site/paths/${p.slug}.json`), "utf8"))).toEqual(noBuild((await get(`paths/${p.slug}`)).body));
  reader.close();
});

test("the list routes read from the mirror what data.json gave them", () => {
  const d = data();
  expect(tagsOf(listMirror("tags"))).toEqual(d.tags.map((t) => ({ tag: t.tag, slug: t.slug, count: t.ids.length })));
  expect(logOf(listMirror("log"))).toEqual(d.log); // `search` included: rebuilt from the entry, so the filter and the permalinks (`withIds`) are the same
  expect(listMirror("changes").items).toEqual(changesOf(d.pages, d.log));
  expect(reviewOf(listMirror("review"))).toEqual({ enabled: d.features.review, items: d.features.review ? reviewQueue(d.pages) : [] });
  expect(maintenanceOf(listMirror("maintenance"))).toEqual(siteFile("maintenance.json"));
  const paths = siteFile("paths.json") as { slug: string; title: string; goal: string; steps: unknown[] }[];
  expect(pathsOf(listMirror("paths"))).toEqual(paths.map((p) => ({ slug: p.slug, title: p.title, goal: p.goal, steps: p.steps.length })));
  for (const p of paths) expect(JSON.parse(readFileSync(join(staticOut, `api/site/paths/${p.slug}.json`), "utf8")).path).toEqual(p);
});

// The home and search routes (step 3, batch B): the mirror of `home`, and what the routes read from it is what their server loads gave.
test("the home mirror is the live `home` body plus the live `log?limit=12` as `log`, without `build`", async () => {
  const reader = siteDbReader(join(root, ".cortex/site.db")), get = liveGet(reader);
  expect(listMirror(HOME)).toEqual({ ...noBuild((await get(HOME)).body), log: noBuild((await get(`log?limit=${HOME_LOG}`)).body) });
  expect(listMirror(HOME).log.items.length).toBe(Math.min(HOME_LOG, data().log.length));
  expect(existsSync(join(staticOut, "__data.json"))).toBe(false);
  expect(existsSync(join(staticOut, "search/__data.json"))).toBe(false);
  reader.close();
});

test("the home and the search seed read from the mirror what the server loads gave them (cards, picks, briefs, seed), tag order apart", () => {
  const d = data(), graph = siteFile("graph.json") as GraphData, { pages, log } = d;
  const degree = new Map(graph.nodes.map((n) => [n.id, n.degree])), deg = (id: string) => degree.get(id) ?? 0;
  const byDegree = [...pages].sort((a, b) => deg(b.id) - deg(a.id) || a.title.localeCompare(b.title, "fr"));
  // the tags of a card: site.db keeps them alphabetical, data.json in the order of the front matter
  const card = (p: (typeof pages)[number]) => ({ id: p.id, type: p.type, title: p.title, description: p.description, tags: [...p.tags].sort().slice(0, 4), links: deg(p.id) });
  const got = homeOf(listMirror(HOME), listMirror(HOME).log);
  expect(got.day).toBe(log.length ? Math.floor(Date.parse(log[0]!.at) / 864e5) || 0 : 0);
  expect(got.featured).toEqual(byDegree.filter((p) => (p.type === "Synthesis" || p.type === "Concept") && p.description).slice(0, 30).map(card));
  expect(got.facts).toEqual(byDegree.filter((p) => (p.type === "Concept" || p.type === "Entity") && p.description).slice(0, 60).map(({ id, title, description }) => ({ id, title, description })));
  expect(got.hubs).toEqual(byDegree.filter((p) => p.type !== "Source").slice(0, 6).map(card));
  expect(got.people).toEqual(byDegree.filter((p) => p.type === "Entity").slice(0, 12).map(card));
  const recent = pages.filter((p) => p.fromNotes).map((p) => ({ p, at: p.generated?.at ?? p.verified?.at ?? "" })).filter((x) => x.at).sort((a, b) => b.at.localeCompare(a.at) || a.p.title.localeCompare(b.p.title, "fr")).slice(0, 6);
  expect(got.recent).toEqual(recent.map(({ p, at }) => ({ ...card(p), at })));
  expect(got.news).toEqual(briefs(withIds(log.slice(0, 12)), 3));
  expect(got.news.length).toBeGreaterThan(0);
  expect(got.content).toEqual(d.content);
  // the seed (what `searchSeed()` computed at export): counts, the 12 most frequent tags, the examples that give results
  const n = (f: (p: (typeof pages)[number]) => boolean) => pages.filter(f).length;
  const top = [...d.tags].sort((a, b) => b.ids.length - a.ids.length || a.tag.localeCompare(b.tag, "fr")).slice(0, 12).map((t) => ({ tag: t.tag, slug: t.slug, count: t.ids.length }));
  const examples: { q: string; hint: Key }[] = [];
  if (top[0]) examples.push({ q: `#${top[0].tag}`, hint: "seed.tag" });
  if (n((p) => p.type === "Synthesis")) examples.push({ q: "type:synthesis", hint: "seed.syntheses" });
  if (n((p) => p.status === "draft")) examples.push({ q: "status:draft", hint: "seed.drafts" });
  if (d.features.review && n((p) => !p.verified)) examples.push({ q: "is:unverified", hint: "seed.unverified" });
  if (n((p) => p.partial)) examples.push({ q: "is:partial", hint: "seed.partial" });
  expect(got.seed).toEqual({ total: pages.length, nbTags: d.tags.length, types: TYPES.map((t) => ({ type: t.type, count: n((p) => p.type === t.type) })), tags: top, examples });
});

test("the journey export reads the Markdown of pages by `pages?ids=&include=md`, 20 ids a request, and tells a missing page from an unreadable one", async () => {
  const reader = siteDbReader(join(root, ".cortex/site.db")), live = liveGet(reader), asked: string[] = [];
  const get: Get = async (p) => { asked.push(p); return p.includes("alpha") && p.includes("boom") ? { status: 503, body: {} } : live(p); };
  const pages = data().pages, ids = pages.map((p) => p.id);
  const many = [...ids, ...Array.from({ length: 45 }, (_, i) => `concepts/absent-${i}`)];
  const r = await pagesText(get, many);
  expect(r.found.map((p) => p.id).sort()).toEqual([...ids].sort());
  for (const p of r.found) expect(p.md, p.id).toBe(pages.find((x) => x.id === p.id)!.md); // the Markdown of data.json, whole
  expect(r.missing.sort()).toEqual(many.slice(ids.length).sort());
  expect(r.failed).toEqual([]);
  expect(asked).toHaveLength(Math.ceil(many.length / 20));
  expect(asked.every((p) => p.startsWith("pages?ids=") && p.endsWith("&include=md") && p.split("&")[0]!.split(",").length <= 20)).toBe(true);
  // a request that fails leaves its ids unread (partial), whatever they are
  const down = await pagesText(async () => ({ status: 503, body: {} }), ["concepts/alpha", "concepts/absent"]);
  expect(down).toEqual({ found: [], missing: [], failed: ["concepts/alpha", "concepts/absent"] });
  const throws = await pagesText(async () => { throw new Error("network"); }, ["concepts/alpha"]);
  expect(throws.failed).toEqual(["concepts/alpha"]);
  expect(await pagesText(get, ["concepts/alpha", "concepts/alpha"])).toMatchObject({ found: [{ id: "concepts/alpha" }] }); // an id once
  reader.close();
});
