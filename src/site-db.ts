import { Database } from "bun:sqlite";
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { changesOf } from "../site/src/lib/changes";
import { fold } from "../site/src/lib/fold";
import type { MaintenanceData, PathData } from "../site/src/lib/paths";
import { reviewQueue } from "../site/src/lib/review-queue";
import type { GraphData, SearchIndex, SiteData } from "../site/src/lib/types";
import { sha256 } from "./lib";
import "./sqlite-lib"; // before any Database: it chooses the SQLite library

/**
 * `<space>/.cortex/site.db`: the same model as data.json, graph.json, paths.json and maintenance.json, laid out for queries
 * (see docs/SITE-API.md, section 2). Written by `exportSite` only, from the objects it built for the JSON files (one model, two
 * serializers), and replaced by renaming, never updated: a reader never sees a half-written file. Disposable.
 */

/** `PRAGMA user_version`. Bump on an incompatible change; adding a nullable column or a table the reader tests for does not. 2: the `terms` table (vocabulary completion, v0.28.0). */
export const SITE_DB_VERSION = 2;
/** `PRAGMA application_id`: "CXSI", so another SQLite file is not taken for this one. */
export const SITE_DB_APP_ID = 0x43585349;
/** Fixed, not the SQLite default of the day (which has changed before): the file layout does not depend on the library. */
const PAGE_SIZE = 4096;
/** Edge of a cell of the `graph_nodes` grid, in graph units (`meta.graph_cell`). */
export const GRAPH_CELL = 100;

/** What `exportSite` already builds. `generatedAt` is the export date; `space` the space name (a multi-space instance only). */
export type SiteDbModel = { data: SiteData; graph: GraphData; paths: PathData[]; maintenance: MaintenanceData; generatedAt: Date; space?: string; /** `search-index.json`'s `vocab` (the completion words, most frequent first): all `terms` needs of the search index. */ search: Pick<SearchIndex, "vocab"> };

const SCHEMA = [
  "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID",
  `CREATE TABLE pages (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, title_fold TEXT NOT NULL, description TEXT NOT NULL,
    status TEXT NOT NULL, verified_by TEXT, verified_at TEXT, generated_by TEXT, generated_at TEXT, stale_after TEXT, needs_review INTEGER NOT NULL,
    partial INTEGER NOT NULL, from_notes INTEGER NOT NULL, degree INTEGER NOT NULL, modified_at INTEGER, created_at INTEGER, review TEXT, review_seq INTEGER,
    rev TEXT NOT NULL) WITHOUT ROWID`,
  "CREATE INDEX pages_type ON pages (type, seq)",
  "CREATE INDEX pages_degree ON pages (degree DESC, id)",
  "CREATE INDEX pages_modified ON pages (modified_at DESC, id)",
  "CREATE INDEX pages_review ON pages (review_seq) WHERE review_seq IS NOT NULL",
  "CREATE INDEX pages_fold ON pages (title_fold)",
  "CREATE TABLE page_body (id TEXT PRIMARY KEY, html TEXT NOT NULL, md TEXT NOT NULL, toc TEXT NOT NULL, notes TEXT NOT NULL) WITHOUT ROWID",
  `CREATE TABLE page_sources (page_id TEXT NOT NULL, n INTEGER NOT NULL, source_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT, via_page_id TEXT,
    partial INTEGER NOT NULL, note INTEGER NOT NULL, PRIMARY KEY (page_id, n)) WITHOUT ROWID`,
  "CREATE INDEX page_sources_source ON page_sources (source_id)",
  "CREATE TABLE related (page_id TEXT NOT NULL, rank INTEGER NOT NULL, related_id TEXT NOT NULL, reasons TEXT NOT NULL, PRIMARY KEY (page_id, rank)) WITHOUT ROWID",
  "CREATE TABLE links (src TEXT NOT NULL, dst TEXT NOT NULL, PRIMARY KEY (src, dst)) WITHOUT ROWID",
  "CREATE INDEX links_dst ON links (dst, src)",
  // not UNIQUE on slug (the doc says so): slugify drops every non-ASCII letter, so "C++" and "C#" share a slug and an export must not fail on it
  "CREATE TABLE tags (tag TEXT PRIMARY KEY, slug TEXT NOT NULL, count INTEGER NOT NULL) WITHOUT ROWID",
  "CREATE INDEX tags_slug ON tags (slug)",
  "CREATE TABLE page_tags (tag TEXT NOT NULL, page_id TEXT NOT NULL, PRIMARY KEY (tag, page_id)) WITHOUT ROWID",
  "CREATE INDEX page_tags_page ON page_tags (page_id)",
  `CREATE TABLE log (seq INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, html TEXT NOT NULL, text TEXT, created INTEGER, updated INTEGER,
    search TEXT NOT NULL)`,
  "CREATE INDEX log_kind ON log (kind, seq)",
  "CREATE TABLE log_pages (seq INTEGER NOT NULL, page_id TEXT NOT NULL, ord INTEGER NOT NULL, PRIMARY KEY (seq, ord)) WITHOUT ROWID",
  "CREATE INDEX log_pages_page ON log_pages (page_id, seq)",
  `CREATE TABLE log_sources (seq INTEGER NOT NULL, raw_id TEXT NOT NULL, page_id TEXT, named INTEGER NOT NULL, ord INTEGER NOT NULL,
    PRIMARY KEY (seq, ord)) WITHOUT ROWID`,
  "CREATE INDEX log_sources_page ON log_sources (page_id, seq)",
  "CREATE TABLE paths (slug TEXT PRIMARY KEY, seq INTEGER NOT NULL, title TEXT NOT NULL, goal TEXT NOT NULL, intro TEXT NOT NULL, steps TEXT NOT NULL) WITHOUT ROWID",
  "CREATE TABLE maintenance_items (kind TEXT NOT NULL, seq INTEGER NOT NULL, page_id TEXT NOT NULL, detail TEXT, PRIMARY KEY (kind, seq)) WITHOUT ROWID",
  `CREATE TABLE graph_nodes (id TEXT PRIMARY KEY, x REAL NOT NULL, y REAL NOT NULL, gx INTEGER NOT NULL, gy INTEGER NOT NULL, community TEXT NOT NULL,
    degree INTEGER NOT NULL) WITHOUT ROWID`,
  "CREATE INDEX graph_nodes_grid ON graph_nodes (gx, gy, degree DESC)",
  `CREATE TABLE communities (id TEXT PRIMARY KEY, label TEXT NOT NULL, size INTEGER NOT NULL, representatives TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL,
    continent TEXT NOT NULL, color INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE continents (id TEXT PRIMARY KEY, label TEXT NOT NULL, size INTEGER NOT NULL, x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
    borders TEXT NOT NULL) WITHOUT ROWID`,
  "CREATE TABLE cells (page_id TEXT PRIMARY KEY, continent TEXT NOT NULL, points TEXT NOT NULL) WITHOUT ROWID",
  // the autocomplete vocabulary of search-index.json (its `vocab`, not the inverted index's words): `rank` is the word's place in it (frequency, then alphabetical), the engine's order of completion
  "CREATE TABLE terms (term TEXT PRIMARY KEY, rank INTEGER NOT NULL) WITHOUT ROWID",
];

/** Tables in the order their rows are hashed and written (the order is part of `content_hash`). */
const TABLES = ["pages", "page_body", "page_sources", "related", "links", "tags", "page_tags", "log", "log_pages", "log_sources", "paths", "maintenance_items", "graph_nodes", "communities", "continents", "cells", "terms"];

type Value = string | number | null;
type Row = Record<string, Value | undefined>;
const bit = (b: unknown) => (b ? 1 : 0);
const json = (v: unknown) => JSON.stringify(v);

/** Where the writer works: next to the target (same folder, so the final rename stays on one file system). */
export const tmpPathOf = (file: string) => `${file}.tmp-${process.pid}`;

/**
 * Writes the model to `<file>.tmp-<pid>` and returns that path with the ids of the content. Journal and fsync are off (the file
 * is rebuilt, never repaired: a crash leaves a temp file nobody reads), one transaction, rows in primary-key order, so the
 * file is packed and no `-wal` / `-shm` / `-journal` is ever created. `publishSiteDb` puts it in place.
 * `content_hash` = sha256 of every inserted row (canonical JSON, fixed table, column and row order), without the clock
 * (`generated_at`) and without itself and `build_id` (its first 16 hex digits). SQLite bytes are not promised (the header carries
 * the library's version), this hash is.
 */
export function writeSiteDb(file: string, m: SiteDbModel): { tmp: string; buildId: string; contentHash: string } {
  const tmp = tmpPathOf(file);
  rmSync(tmp, { force: true });
  const db = new Database(tmp, { create: true });
  try {
    db.run("PRAGMA journal_mode = OFF");
    db.run("PRAGMA synchronous = OFF");
    db.run(`PRAGMA page_size = ${PAGE_SIZE}`); // before the first table
    db.run(`PRAGMA application_id = ${SITE_DB_APP_ID}`);
    db.run(`PRAGMA user_version = ${SITE_DB_VERSION}`);
    for (const sql of SCHEMA) db.run(sql);

    // the columns and the primary key of each table come from the schema above, once
    const cols = new Map<string, string[]>(), keys = new Map<string, string[]>(), stmts = new Map<string, ReturnType<Database["prepare"]>>();
    for (const t of ["meta", ...TABLES]) {
      const info = db.query(`PRAGMA table_info(${t})`).all() as { name: string; pk: number }[];
      cols.set(t, info.map((c) => c.name));
      keys.set(t, info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name));
      stmts.set(t, db.prepare(`INSERT INTO ${t} (${info.map((c) => c.name).join(", ")}) VALUES (${info.map(() => "?").join(", ")})`));
    }
    const hasher = new Bun.CryptoHasher("sha256");
    /** The values of a row in column order (an unknown key is a bug here, a missing one is NULL); the hash is fed with them. */
    const values = (table: string, row: Row, hashed = true): Value[] => {
      const names = cols.get(table)!;
      for (const k of Object.keys(row)) if (!names.includes(k)) throw new Error(`site.db: ${table} has no column ${k}`);
      const v = names.map((c) => row[c] ?? null);
      if (hashed) hasher.update(`${JSON.stringify([table, ...v])}\n`);
      return v;
    };
    const compare = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a - b : a! < b! ? -1 : a! > b! ? 1 : 0);

    const { data, graph } = m;
    const changes = new Map(changesOf(data.pages, data.log, Infinity).map((c) => [c.id, c]));
    // without the review notion every page would be "never reviewed": the queue exists only with it (as the /review route)
    const queue = data.features.review ? reviewQueue(data.pages) : [];
    const review = new Map(queue.map((q, i) => [q.id, { reason: q.reason, seq: i }]));
    const degree = new Map(graph.nodes.map((n) => [n.id, n.degree]));

    const rows = Object.fromEntries(TABLES.map((t) => [t, [] as Row[]])) as Record<string, Row[]>;
    data.pages.forEach((p, seq) => {
      const ch = changes.get(p.id), rv = review.get(p.id), deg = degree.get(p.id) ?? 0;
      // rev = the whole payload of the page (a backlink or a related page appearing changes it although the file did not), plus what its card carries
      const rev = sha256(json([p, deg, ch?.modified ?? null, ch?.created ?? null, rv?.reason ?? null])).slice(0, 16);
      rows.pages.push({
        id: p.id, seq, type: p.type, title: p.title, title_fold: fold(p.title), description: p.description, status: p.status,
        verified_by: p.verified?.by, verified_at: p.verified?.at, generated_by: p.generated?.by, generated_at: p.generated?.at, stale_after: p.stale_after,
        needs_review: bit(p.needsReview), partial: bit(p.partial), from_notes: bit(p.fromNotes), degree: deg,
        modified_at: ch?.modified, created_at: ch?.created, review: rv?.reason, review_seq: rv?.seq, rev,
      });
      rows.page_body.push({ id: p.id, html: p.html, md: p.md, toc: json(p.toc), notes: json(p.notes) });
      p.sources.forEach((s, n) => rows.page_sources.push({ page_id: p.id, n, source_id: s.id, title: s.title, url: s.url, via_page_id: s.page?.id, partial: bit(s.partial), note: bit(s.note) }));
      p.related.forEach((r, rank) => rows.related.push({ page_id: p.id, rank, related_id: r.id, reasons: json(r.reasons) }));
      for (const t of new Set(p.tags)) rows.page_tags.push({ tag: t, page_id: p.id }); // a tag repeated in one front matter lists the page twice in data.json
    });
    // directed links: graph.json merges a reciprocal pair into one `mutual` link, the table keeps both directions (backlinks = dst)
    for (const l of graph.links) {
      rows.links.push({ src: l.source, dst: l.target });
      if (l.mutual) rows.links.push({ src: l.target, dst: l.source });
    }
    for (const t of data.tags) rows.tags.push({ tag: t.tag, slug: t.slug, count: new Set(t.ids).size }); // distinct pages, like page_tags
    data.log.forEach((e, seq) => {
      rows.log.push({ seq, at: e.at, kind: e.kind, html: e.html, text: e.text, created: e.counts?.created, updated: e.counts?.updated, search: e.search });
      e.pages.forEach((p, ord) => rows.log_pages.push({ seq, page_id: p.id, ord }));
      const unnamed = new Set(e.sources.map((s) => s.id)); // `sources` = the refs the text does not already name
      e.sourceRefs.forEach((s, ord) => rows.log_sources.push({ seq, raw_id: s.id, page_id: s.page?.id, named: bit(!unnamed.has(s.id)), ord }));
    });
    m.paths.forEach((p, seq) => rows.paths.push({ slug: p.slug, seq, title: p.title, goal: p.goal, intro: p.intro, steps: json(p.steps) }));
    m.maintenance.orphans.forEach((p, seq) => rows.maintenance_items.push({ kind: "orphan", seq, page_id: p.id }));
    m.maintenance.broken.forEach((b, seq) => rows.maintenance_items.push({ kind: "broken", seq, page_id: b.page.id, detail: json({ targets: b.targets }) }));
    m.maintenance.stale.forEach((s, seq) => rows.maintenance_items.push({ kind: "stale", seq, page_id: s.page.id, detail: json({ reasons: s.reasons }) }));
    for (const n of graph.nodes) rows.graph_nodes.push({ id: n.id, x: n.x, y: n.y, gx: Math.floor(n.x / GRAPH_CELL), gy: Math.floor(n.y / GRAPH_CELL), community: n.community, degree: n.degree });
    for (const c of graph.communities) rows.communities.push({ id: c.id, label: c.label, size: c.size, representatives: json(c.representatives), x: c.x, y: c.y, continent: c.continent, color: c.color });
    for (const c of graph.continents) {
      rows.continents.push({ id: c.id, label: c.label, size: c.size, x: c.x, y: c.y, w: c.w, h: c.h, borders: json(c.borders) });
      for (const cell of c.cells) rows.cells.push({ page_id: cell.id, continent: c.id, points: json(cell.points) });
    }
    m.search.vocab.forEach((term, rank) => rows.terms.push({ term, rank }));
    const meta: Record<string, string> = {
      schema: String(SITE_DB_VERSION), locale: data.locale, content_lang: data.contentLang, features: json(data.features), content: json(data.content),
      // counts of the footer; `links` = graph.links (a mutual pair counts once, as build.json), the `links` table holds both directions
      pages: String(data.pages.length), links: String(graph.links.length), tags: String(data.tags.length), log: String(data.log.length),
      paths: String(m.paths.length), verified: String(data.pages.filter((p) => p.verified).length), graph_cell: String(GRAPH_CELL),
      raw_pending: String(m.maintenance.raw.pending), raw_late: String(m.maintenance.raw.late), raw_late_days: String(m.maintenance.raw.lateDays),
      stale_days: String(m.maintenance.staleDays), review: m.maintenance.review ? "1" : "0",
      ...(m.space !== undefined && { space: m.space }), // none for a legacy single wiki
    };

    const result = db.transaction(() => {
      for (const t of TABLES) {
        const key = keys.get(t)!;
        rows[t].sort((a, b) => { for (const k of key) { const c = compare(a[k] ?? null, b[k] ?? null); if (c) return c; } return 0; });
        for (const r of rows[t]) stmts.get(t)!.run(...values(t, r));
      }
      // meta last, the hash of everything above being one of its rows: generated_at (clock), content_hash and build_id (itself) are not hashed
      for (const k of Object.keys(meta).sort()) values("meta", { key: k, value: meta[k] });
      const contentHash = hasher.digest("hex");
      Object.assign(meta, { generated_at: m.generatedAt.toISOString(), content_hash: contentHash, build_id: contentHash.slice(0, 16) });
      for (const k of Object.keys(meta).sort()) stmts.get("meta")!.run(...values("meta", { key: k, value: meta[k] }, false));
      return { contentHash, buildId: contentHash.slice(0, 16) };
    })();
    db.close();
    return { tmp, ...result };
  } catch (e) {
    try { db.close(); } catch { /* already closed */ }
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Puts the written file in place: one rename, atomic on a POSIX file system. A reader keeps the old file until it reopens. */
export const publishSiteDb = (tmp: string, file: string) => renameSync(tmp, file);

/** Identity of the file on disk: an inode alone can be reused by the next file created after a delete (it happens on CI runners), so the mtime and size count too. */
export const siteDbKey = (file: string) => { try { const s = statSync(file); return `${s.dev}:${s.ino}:${s.mtimeMs}:${s.size}`; } catch { return undefined; } };

export type SiteDbOpen =
  | { ok: true; db: Database; buildId: string; key: string }
  /** `missing`: no file; `invalid`: not SQLite or another application's file; `version`: `user_version` is not `SITE_DB_VERSION` (`found`). */
  | { ok: false; error: "missing" | "invalid" | "version"; found?: number };

/** Opens `site.db` read-only for the API. Never creates, writes or migrates: a file of another version is the writer's to replace. */
export function openSiteDb(file: string): SiteDbOpen {
  if (!existsSync(file)) return { ok: false, error: "missing" };
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const pragma = (name: string) => (db!.query(`PRAGMA ${name}`).get() as Record<string, number>)[name]!;
    if (pragma("application_id") !== SITE_DB_APP_ID) { db.close(); return { ok: false, error: "invalid" }; }
    const found = pragma("user_version");
    if (found !== SITE_DB_VERSION) { db.close(); return { ok: false, error: "version", found }; }
    const buildId = (db.query("SELECT value FROM meta WHERE key = 'build_id'").get() as { value: string } | null)?.value;
    if (!buildId) { db.close(); return { ok: false, error: "invalid" }; }
    return { ok: true, db, buildId, key: siteDbKey(file)! };
  } catch {
    try { db?.close(); } catch { /* not opened */ }
    return { ok: false, error: "invalid" };
  }
}
