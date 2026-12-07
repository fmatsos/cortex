import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { sharedSources } from "../site/src/lib/article";
import { changesOf } from "../site/src/lib/changes";
import { drain, drainMaintenance, pageEndpoint, PAGE_INCLUDE, siteEndpoint, WHOLE, type Get } from "../site/src/lib/data/page-query";
import { logOf, maintenanceOf, pathsOf, reviewOf, tagsOf } from "../site/src/lib/data/shapes";
import { reviewQueue } from "../site/src/lib/review-queue";
import type { LogEntryData, PageData, SiteData } from "../site/src/lib/types";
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
  expect(api).toContain("index.html");
  for (const f of ["graph.json", "search-index.json", "paths.json"]) expect(api).toContain(f); // not converted (yet): static files still
  const converted = (f: string) => f.startsWith("api/") || f.startsWith("wiki/") || LISTS.some((r) => f.startsWith(`${r}/`)) || f.startsWith("_app/");
  expect(api.filter((f) => LISTS.some((r) => f.startsWith(`${r}/`)))).toEqual([]); // the list routes are not prerendered either
  expect(stat.filter((f) => !converted(f))).toEqual(api.filter((f) => !converted(f)));
  const sw = (o: string) => readFileSync(join(o, "service-worker.js"), "utf8");
  expect(sw(staticOut)).toContain("api/site/pages/concepts/alpha.json");
  expect(sw(apiOut)).not.toContain("api/site/pages/concepts/alpha.json");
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
    [...LISTS.map((n) => `api/site/${n}.json`), ...slugs.map((s) => `api/site/paths/${s}.json`)].sort());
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
