import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildSiteData, exportSite } from "./export";
import { openSiteDb, publishSiteDb, SITE_DB_APP_ID, SITE_DB_VERSION, tmpPathOf, writeSiteDb, type SiteDbModel } from "./site-db";

// The export tests freeze SOURCE_DATE_EPOCH: put the environment back so later tests are unaffected.
const epoch0 = process.env.SOURCE_DATE_EPOCH;
afterEach(() => { if (epoch0 === undefined) delete process.env.SOURCE_DATE_EPOCH; else process.env.SOURCE_DATE_EPOCH = epoch0; });

const FIXTURE = join(import.meta.dir, "../tests/ui/fixture");
const AT = new Date("2026-11-04T11:00:00Z");
const EPOCH = String(AT.getTime() / 1000);

/** A copy of the UI fixture with the review notion on, one verified page, a tag repeated in a page and two tags sharing a slug. */
function wiki(): string {
  const root = mkdtempSync(join(tmpdir(), "cortex-sitedb-"));
  cpSync(FIXTURE, root, { recursive: true, filter: (src) => basename(src) !== ".cortex" }); // not the local .cortex/ of earlier UI runs
  writeFileSync(join(root, "cortex.json"), '{ "review": true }');
  writeFileSync(join(root, "wiki/concepts/delta.md"), [
    "---", "type: Concept", "title: Delta concept", "description: Verified, oddly tagged.", 'tags: [C++, "C#", C++]', "status: stable",
    "generated: { by: test, at: 2026-11-04T10:00:00+01:00 }", "verified: { by: human:test, at: 2026-11-04T12:00:00+01:00 }", "---",
    "Delta cites [Alpha](/wiki/concepts/alpha.md) and a [missing page](/wiki/concepts/absent.md).", "",
  ].join("\n"));
  return root;
}
const model = async (root: string, at = AT): Promise<SiteDbModel> => ({ ...(await buildSiteData(root, () => {}, at)), generatedAt: at });
const edit = (root: string, path: string, f: (s: string) => string) => writeFileSync(join(root, path), f(readFileSync(join(root, path), "utf8")));
const tables = (db: Database) => (db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
const count = (db: Database, table: string) => (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const meta = (db: Database) => Object.fromEntries((db.query("SELECT key, value FROM meta").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
/** Every table, every row, in a fixed order, without the clock: what "the same wiki gives the same file" means. */
const dump = (db: Database) => JSON.stringify(tables(db).map((t) => [t, (db.query(`SELECT * FROM ${t} ORDER BY 1, 2`).all() as Record<string, unknown>[]).filter((r) => r.key !== "generated_at")]));
const revs = (db: Database) => Object.fromEntries((db.query("SELECT id, rev FROM pages").all() as { id: string; rev: string }[]).map((r) => [r.id, r.rev]));

function written(m: SiteDbModel, dir = mkdtempSync(join(tmpdir(), "cortex-sitedb-file-"))) {
  const file = join(dir, "site.db"), w = writeSiteDb(file, m);
  publishSiteDb(w.tmp, file);
  return { file, ...w };
}

test("site.db: one row per element of the model, application_id and user_version set, no side file", async () => {
  const m = await model(wiki());
  const { file, buildId, contentHash } = written(m);
  expect(readdirSync(join(file, ".."))).toEqual(["site.db"]); // the temp file is gone, no -wal / -shm / -journal
  const db = new Database(file, { readonly: true });
  expect((db.query("PRAGMA application_id").get() as { application_id: number }).application_id).toBe(SITE_DB_APP_ID);
  expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(SITE_DB_VERSION);
  expect((db.query("PRAGMA page_size").get() as { page_size: number }).page_size).toBe(4096);

  const { data, graph } = m, directed = graph.links.reduce((n, l) => n + (l.mutual ? 2 : 1), 0);
  expect(data.pages.length).toBeGreaterThanOrEqual(6);
  const expected: Record<string, number> = {
    pages: data.pages.length, page_body: data.pages.length, page_sources: data.pages.reduce((n, p) => n + p.sources.length, 0),
    related: data.pages.reduce((n, p) => n + p.related.length, 0), links: directed, tags: data.tags.length,
    page_tags: data.pages.reduce((n, p) => n + new Set(p.tags).size, 0), log: data.log.length,
    log_pages: data.log.reduce((n, e) => n + e.pages.length, 0), log_sources: data.log.reduce((n, e) => n + e.sourceRefs.length, 0),
    paths: m.paths.length, maintenance_items: m.maintenance.orphans.length + m.maintenance.broken.length + m.maintenance.stale.length,
    graph_nodes: graph.nodes.length, communities: graph.communities.length, continents: graph.continents.length, cells: graph.continents.reduce((n, c) => n + c.cells.length, 0), terms: m.search.vocab.length,
  };
  for (const [t, n] of Object.entries(expected)) expect(count(db, t), t).toBe(n);
  expect(Object.keys(expected).sort()).toEqual(tables(db).filter((t) => t !== "meta")); // no table left untested
  expect(SITE_DB_VERSION).toBe(2); // the `terms` table is a schema change
  expect(expected.terms).toBeGreaterThan(0);
  // the vocabulary in the engine's order: `rank` is the place in `search-index.json`'s `vocab`
  expect((db.query("SELECT term FROM terms ORDER BY rank").all() as { term: string }[]).map((r) => r.term)).toEqual(m.search.vocab);
  expect(expected.paths).toBeGreaterThan(0);
  expect(expected.log_sources).toBeGreaterThan(0);
  expect(expected.maintenance_items).toBeGreaterThan(0); // the missing page cited by Delta

  const md = meta(db);
  expect(md).toMatchObject({ schema: String(SITE_DB_VERSION), pages: String(data.pages.length), links: String(graph.links.length), tags: String(data.tags.length), log: String(data.log.length), verified: "1", review: "1", locale: "en", build_id: buildId, content_hash: contentHash, generated_at: AT.toISOString(), graph_cell: "100" });
  expect(md.build_id).toBe(md.content_hash!.slice(0, 16));
  expect(md.space).toBeUndefined(); // a legacy single wiki

  // the tables carry what the JSON files do: backlinks are the `dst` side of `links`, a tag repeated in a page counts it once, two tags may share a slug
  for (const p of data.pages) {
    const back = (db.query("SELECT src FROM links WHERE dst = ? ORDER BY src").all(p.id) as { src: string }[]).map((r) => r.src);
    expect(back, p.id).toEqual(p.backlinks.map((b) => b.id).sort());
  }
  expect(db.query("SELECT tag, slug, count FROM tags WHERE slug = 'c' ORDER BY tag").all()).toEqual([{ tag: "C#", slug: "c", count: 1 }, { tag: "C++", slug: "c", count: 1 }]);
  expect(db.query("SELECT id FROM pages ORDER BY seq").all().map((r: any) => r.id)).toEqual(data.pages.map((p) => p.id)); // title order of data.json
  expect(db.query("SELECT html, md FROM page_body WHERE id = 'concepts/alpha'").get()).toEqual({ html: data.pages.find((p) => p.id === "concepts/alpha")!.html, md: data.pages.find((p) => p.id === "concepts/alpha")!.md });
  expect(db.query("SELECT id FROM pages WHERE review = 'never' ORDER BY review_seq").all().length).toBe(data.pages.length - 1); // Delta is verified
  const node = db.query("SELECT x, gx, gy FROM graph_nodes WHERE id = 'concepts/alpha'").get() as { x: number; gx: number; gy: number };
  expect(node.gx).toBe(Math.floor(node.x / 100));
  db.close();
});

test("site.db: without the review notion no page is queued for review", async () => {
  const root = wiki();
  writeFileSync(join(root, "cortex.json"), "{}");
  const { file } = written(await model(root));
  const db = new Database(file, { readonly: true });
  expect(count(db, "pages")).toBeGreaterThan(0);
  expect(db.query("SELECT count(*) AS n FROM pages WHERE review IS NOT NULL OR review_seq IS NOT NULL").get()).toEqual({ n: 0 });
  expect(meta(db).review).toBe("0");
  db.close();
});

test("site.db: same wiki, same content_hash and same rows (clock excluded); an edited page changes both", async () => {
  const root = wiki();
  const one = written(await model(root)), two = written(await model(root, new Date(AT.getTime() + 3_600_000))); // another export time, same wiki
  expect(two.contentHash).toBe(one.contentHash);
  expect(two.buildId).toBe(one.buildId);
  const [a, b] = [new Database(one.file, { readonly: true }), new Database(two.file, { readonly: true })];
  expect(meta(b).generated_at).not.toBe(meta(a).generated_at);
  expect(dump(b)).toBe(dump(a));

  edit(root, "wiki/entities/gamma.md", (s) => s + "\nOne more sentence.\n");
  const three = written(await model(root));
  expect(three.contentHash).not.toBe(one.contentHash);
  expect(three.buildId).not.toBe(one.buildId);
  for (const d of [a, b]) d.close();
});

test("site.db: a page's rev changes when a backlink appears, although its file did not", async () => {
  const root = wiki();
  const before = written(await model(root)), dbBefore = new Database(before.file, { readonly: true }), r0 = revs(dbBefore);
  edit(root, "wiki/entities/gamma.md", (s) => s + "\nSee also [Beta](/wiki/concepts/beta.md).\n"); // beta gains a backlink
  const after = written(await model(root)), dbAfter = new Database(after.file, { readonly: true }), r1 = revs(dbAfter);
  expect(r1["concepts/beta"]).not.toBe(r0["concepts/beta"]); // new backlink (and degree)
  expect(r1["entities/gamma"]).not.toBe(r0["entities/gamma"]); // its own text
  expect(r1["sources/source-one"]).toBe(r0["sources/source-one"]); // untouched, and not related to the change
  expect(Object.values(r0).every((r) => /^[0-9a-f]{16}$/.test(r))).toBe(true);
  expect(dbAfter.query("SELECT src FROM links WHERE dst = 'concepts/beta' AND src = 'entities/gamma'").all().length).toBe(1);
  dbBefore.close(); dbAfter.close();
});

test("site.db: publish replaces the file atomically, a reader keeps the one it opened", async () => {
  const m = await model(wiki());
  const dir = mkdtempSync(join(tmpdir(), "cortex-sitedb-file-")), file = join(dir, "site.db");
  const first = writeSiteDb(file, m);
  expect(first.tmp).toBe(tmpPathOf(file));
  expect(existsSync(file)).toBe(false); // nothing is in place before the rename
  publishSiteDb(first.tmp, file);
  const reader = openSiteDb(file);
  if (!reader.ok) throw new Error("open failed");
  expect(reader.buildId).toBe(first.buildId);

  const edited = { ...m, data: { ...m.data, pages: m.data.pages.map((p) => (p.id === "entities/gamma" ? { ...p, html: `${p.html}<p>new</p>` } : p)) } };
  const second = writeSiteDb(file, edited);
  expect(second.buildId).not.toBe(first.buildId);
  expect(openSiteDb(file)).toMatchObject({ ok: true, buildId: first.buildId }); // still the old one until the rename
  publishSiteDb(second.tmp, file);
  expect(readdirSync(dir)).toEqual(["site.db"]);
  expect(count(reader.db, "pages")).toBe(m.data.pages.length); // the open handle still reads the replaced file
  expect(meta(reader.db).build_id).toBe(first.buildId);
  const next = openSiteDb(file);
  expect(next).toMatchObject({ ok: true, buildId: second.buildId });
  expect(next.ok && next.key).not.toBe(reader.key); // a reader notices the swap by the file identity
  reader.db.close(); if (next.ok) next.db.close();
});

test("site.db: a failed write leaves the previous file and no temp file", async () => {
  const m = await model(wiki());
  const { file } = written(m), before = readFileSync(file);
  const dup = { ...m, data: { ...m.data, pages: [...m.data.pages, m.data.pages[0]!] } }; // a primary key twice: the insert fails midway
  expect(() => writeSiteDb(file, dup)).toThrow();
  expect(readdirSync(join(file, ".."))).toEqual(["site.db"]);
  expect(readFileSync(file).equals(before)).toBe(true);
});

test("openSiteDb: missing, not a database, another application, another version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cortex-sitedb-open-"));
  expect(openSiteDb(join(dir, "none.db"))).toEqual({ ok: false, error: "missing" });
  writeFileSync(join(dir, "text.db"), "not sqlite at all, but long enough to look like a file".repeat(10));
  expect(openSiteDb(join(dir, "text.db"))).toEqual({ ok: false, error: "invalid" });
  const other = new Database(join(dir, "other.db"), { create: true });
  other.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)"); other.close();
  expect(openSiteDb(join(dir, "other.db"))).toEqual({ ok: false, error: "invalid" }); // application_id 0

  const { file } = written(await model(wiki()), dir);
  const good = openSiteDb(file);
  expect(good).toMatchObject({ ok: true, buildId: expect.stringMatching(/^[0-9a-f]{16}$/) });
  if (good.ok) {
    expect(() => good.db.run("DELETE FROM meta")).toThrow(); // read-only
    good.db.close();
  }
  const rw = new Database(file);
  rw.run(`PRAGMA user_version = ${SITE_DB_VERSION + 1}`); rw.close();
  expect(openSiteDb(file)).toEqual({ ok: false, error: "version", found: SITE_DB_VERSION + 1 });
});

// The slow ones run the whole export (Vite).
test("export: site.db is written next to the JSON files, which are exactly what the model says; no temp file is left, a killed export's leftover is swept", async () => {
  const root = wiki();
  process.env.SOURCE_DATE_EPOCH = EPOCH;
  mkdirSync(join(root, ".cortex"), { recursive: true });
  writeFileSync(join(root, ".cortex/site.db.tmp-1"), "left by an export that was killed");
  await exportSite(root, join(root, ".cortex/site"), () => {});
  expect(readdirSync(join(root, ".cortex")).sort()).toEqual(["site", "site-data", "site.db"]);
  const fresh = await buildSiteData(root, () => {}, AT); // data.json etc. are the model's JSON, byte for byte: the db writer did not touch it
  const data = (f: string) => readFileSync(join(root, ".cortex/site-data", f), "utf8");
  expect(data("data.json")).toBe(JSON.stringify(fresh.data));
  expect(data("graph.json")).toBe(JSON.stringify(fresh.graph));
  expect(data("search-index.json")).toBe(JSON.stringify(fresh.search));
  expect(data("paths.json")).toBe(JSON.stringify(fresh.paths));
  expect(data("maintenance.json")).toBe(JSON.stringify(fresh.maintenance));
  expect(data("build.json")).toBe(JSON.stringify({ generatedAt: AT.toISOString(), links: fresh.graph.links.length }));
  const opened = openSiteDb(join(root, ".cortex/site.db"));
  if (!opened.ok) throw new Error(`site.db: ${opened.error}`);
  expect(count(opened.db, "pages")).toBe(fresh.data.pages.length);
  expect(meta(opened.db).generated_at).toBe(AT.toISOString());
  opened.db.close();
}, 120_000);

test("export: a failed build keeps the previous site.db and removes the temp file", async () => {
  const root = wiki();
  mkdirSync(join(root, ".cortex"), { recursive: true });
  const { file } = written(await model(root), join(root, ".cortex")); // the previous export's site.db
  const before = readFileSync(file);
  writeFileSync(join(root, "afile"), "x");
  process.env.SOURCE_DATE_EPOCH = EPOCH;
  await expect(exportSite(root, join(root, "afile/site"), () => {})).rejects.toThrow(); // the output cannot be created: the build fails
  expect(readdirSync(join(root, ".cortex")).filter((f) => f.startsWith("site.db"))).toEqual(["site.db"]);
  expect(readFileSync(file).equals(before)).toBe(true);
  expect(Object.keys(process.env).filter((k) => k.startsWith("CORTEX_SITE"))).toEqual([]);
}, 120_000);

test("export: in a multi-space instance each space has its own .cortex/site.db and knows its name", async () => {
  const instance = mkdtempSync(join(tmpdir(), "cortex-sitedb-inst-"));
  writeFileSync(join(instance, "cortex.json"), "{}");
  cpSync(join(FIXTURE, "wiki"), join(instance, "spaces/notes/wiki"), { recursive: true });
  cpSync(join(FIXTURE, "raw"), join(instance, "spaces/notes/raw"), { recursive: true });
  const space = join(instance, "spaces/notes");
  process.env.SOURCE_DATE_EPOCH = EPOCH;
  await exportSite(space, join(space, ".cortex/site"), () => {});
  expect(existsSync(join(instance, ".cortex/site.db"))).toBe(false);
  const opened = openSiteDb(join(space, ".cortex/site.db"));
  if (!opened.ok) throw new Error(`site.db: ${opened.error}`);
  expect(meta(opened.db).space).toBe("notes");
  expect(count(opened.db, "pages")).toBe(5);
  opened.db.close();
}, 120_000);
