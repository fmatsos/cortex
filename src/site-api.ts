import type { Database } from "bun:sqlite";
import { fold } from "../site/src/lib/fold";
import { toPathNav, type PathData } from "../site/src/lib/paths";
import { activeValues, type Doc, isEmpty, matches, parseQuery, type Parsed, STATUS_VALUES, TYPE_VALUES, valueWord } from "../site/src/lib/query";
import { tokens } from "../site/src/lib/search-engine";
import { LIMITS } from "./limits";
import { favOf, siteDocs, withoutFav } from "./site-docs";
import { collator } from "./text";

/**
 * The read API over `site.db` (docs/SITE-API.md, section 3): pure and synchronous handlers `(db, url, ctx) -> { status, body }`, no `Request`,
 * no I/O of their own, so `cortex serve` (src/site-api-route.ts) and, later, the static mirror of the site can run the very same code.
 * `url.pathname` is what the mount leaves: `/api/site/<endpoint>`, whether the site is served at the root or under `/s/<space>`.
 */

/** The contract of `/api/site`: `site` in `GET /api/version`, `meta.site`. Bumped with `API_VERSION` on a breaking change. */
export const SITE_API = 1;

export type SiteApiCtx = { build: string };
export type SiteApiResult = { status: number; body: Record<string, unknown> };

type Range = { default: number; max: number };
/** Defaults and maxima (also published in `meta.limits`). Over a maximum is a 400, never a silent clamp. */
export const SITE_LIMITS = {
  pages: { default: 50, max: 200 }, ids: { max: 200, withBody: 20 }, revs: { default: 1000, max: 5000 }, tags: { default: 500, max: 1000 },
  log: { default: 50, max: 200 }, changes: { default: 100, max: 300 }, review: { default: 100, max: 500 }, maintenance: { default: 50, max: 200 },
  neighbourhood: { default: 150, max: 500 }, area: { default: 500, max: 2000 }, nodes: { max: 200 }, overview: { communities: 300, hubs: 200 },
  facets: { tags: { default: 200, max: 1000 } }, suggest: { titles: 4, values: 8, terms: 4 }, query: { chars: LIMITS.searchQueryChars }, fav: { max: LIMITS.searchFavMax },
} as const;

/** What a request is answered with when it is wrong: `{ error, code, build }` (plus `extra`). */
class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}
const bad = (message: string) => new ApiError(400, "bad_request", message);
const missing = (code: "not_found" | "page_not_found", message: string) => new ApiError(404, code, message);

// ---- parameters -----------------------------------------------------------------------------------------------------

const limitOf = (sp: URLSearchParams, r: Range): number => {
  const v = sp.get("limit");
  if (v === null) return r.default;
  if (!/^\d{1,9}$/.test(v) || Number(v) < 1 || Number(v) > r.max) throw bad(`limit: an integer from 1 to ${r.max}`);
  return Number(v);
};
const oneOf = <T extends string>(sp: URLSearchParams, name: string, allowed: readonly T[], def: T): T => {
  const v = sp.get(name) ?? def;
  if (!allowed.includes(v as T)) throw bad(`${name}: one of ${allowed.join(", ")}`);
  return v as T;
};
const flagOf = (sp: URLSearchParams, name: string): 0 | 1 | undefined => {
  const v = sp.get(name);
  if (v === null) return undefined;
  if (v === "1" || v === "true") return 1;
  if (v === "0" || v === "false") return 0;
  throw bad(`${name}: 1, true, 0 or false`);
};
const listOf = (v: string) => [...new Set(v.split(",").map((s) => s.trim()).filter(Boolean))];

// ---- cursors: base64url of { k: [sort key..., id], b: build }, keyset, never an offset -------------------------------------

type Key = string | number | null;
const encodeCursor = (k: Key[], build: string) => Buffer.from(JSON.stringify({ k, b: build })).toString("base64url");
/** The key of `?cursor=`, or undefined without one. Not a cursor or a key of another shape: 400; a cursor of another build: 409 (positions shift between builds). */
function cursorOf(sp: URLSearchParams, ctx: SiteApiCtx, shape: ("int" | "int?" | "str")[]): Key[] | undefined {
  const raw = sp.get("cursor");
  if (raw === null) return undefined;
  let c: { k?: unknown; b?: unknown } | undefined;
  try { c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); } catch { /* not JSON */ }
  if (!c || typeof c !== "object" || !Array.isArray(c.k) || typeof c.b !== "string") throw bad("cursor: not a cursor of this API");
  if (c.b !== ctx.build) throw new ApiError(409, "stale_cursor", "this cursor comes from another build: start the list again");
  const k = c.k as unknown[];
  const fits = k.length === shape.length && shape.every((s, i) => (s === "str" ? typeof k[i] === "string" : s === "int?" && k[i] === null ? true : Number.isSafeInteger(k[i])));
  if (!fits) throw bad("cursor: not a cursor for this list");
  return k as Key[];
}

// ---- rows -------------------------------------------------------------------------------------------------------------

type Row = Record<string, any>;
type Link = { id: string; title: string; type: string };
const all = (db: Database, sql: string, ...args: (string | number)[]) => db.query(sql).all(...args) as Row[];
const one = (db: Database, sql: string, ...args: (string | number)[]) => db.query(sql).get(...args) as Row | null;
const marks = (n: number) => Array(n).fill("?").join(",");
const json = (s: string | null) => JSON.parse(s ?? "null");
const next = <T extends Row>(rows: T[], limit: number, key: (r: T) => Key[], ctx: SiteApiCtx) => (rows.length > limit ? encodeCursor(key(rows[limit - 1]!), ctx.build) : null);

const CARD = "id, seq, type, title, description, status, verified_by, verified_at, needs_review, partial, from_notes, degree, modified_at";
/** A page as the lists show it. `tags` are the page's own, in tag order (front-matter order and repeats are not kept in `site.db`). */
const cardOf = (r: Row, tags: Map<string, string[]>) => ({
  id: r.id, type: r.type, title: r.title, description: r.description, tags: tags.get(r.id) ?? [], status: r.status,
  ...(r.verified_at && { verified: { by: r.verified_by, at: r.verified_at } }), needsReview: !!r.needs_review, partial: !!r.partial,
  ...(r.from_notes && { fromNotes: true }), degree: r.degree, ...(r.modified_at !== null && { modified: r.modified_at }),
});
function tagsOf(db: Database, ids: string[]) {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  for (const r of all(db, `SELECT page_id, tag FROM page_tags WHERE page_id IN (${marks(ids.length)}) ORDER BY page_id, tag`, ...ids)) (out.get(r.page_id) ?? out.set(r.page_id, []).get(r.page_id)!).push(r.tag);
  return out;
}
const cards = (db: Database, rows: Row[]) => { const t = tagsOf(db, rows.map((r) => r.id)); return rows.map((r) => cardOf(r, t)); };

const PARTS = ["html", "md", "toc", "notes", "sources", "backlinks", "related"] as const;
type Part = (typeof PARTS)[number];
/** `include=a,b` among `PARTS`; absent: `def`; present and empty: none. */
function includeOf(sp: URLSearchParams, def: readonly Part[]): Set<Part> {
  const v = sp.get("include");
  if (v === null) return new Set(def);
  const parts = listOf(v);
  const unknown = parts.find((p) => !(PARTS as readonly string[]).includes(p));
  if (unknown) throw bad(`include: ${PARTS.join(", ")} (not "${unknown}")`);
  return new Set(parts as Part[]);
}

/** The heavy and the related parts of one page, those asked for. `shared`: the titles of the sources each related page has in common with this one. */
function partsOf(db: Database, id: string, include: Set<Part>) {
  const out: Record<string, unknown> = {};
  if (["html", "md", "toc", "notes"].some((p) => include.has(p as Part))) {
    const b = one(db, "SELECT html, md, toc, notes FROM page_body WHERE id = ?", id);
    if (b) {
      if (include.has("html")) out.html = b.html;
      if (include.has("md")) out.md = b.md;
      if (include.has("toc")) out.toc = json(b.toc);
      if (include.has("notes")) out.notes = json(b.notes);
    }
  }
  let sources: Row[] | undefined;
  if (include.has("sources") || include.has("related")) {
    sources = all(db, "SELECT s.source_id, s.title, s.url, s.via_page_id, s.partial, s.note, p.title AS via_title, p.type AS via_type FROM page_sources s LEFT JOIN pages p ON p.id = s.via_page_id WHERE s.page_id = ? ORDER BY s.n", id);
  }
  if (include.has("sources")) {
    out.sources = sources!.map((s) => ({
      id: s.source_id, title: s.title, ...(s.url && { url: s.url }), ...(s.via_title !== null && { page: { id: s.via_page_id, title: s.via_title, type: s.via_type } }),
      ...(s.partial && { partial: true }), ...(s.note && { note: true }),
    }));
  }
  if (include.has("backlinks")) out.backlinks = all(db, "SELECT p.id, p.title, p.type FROM links l JOIN pages p ON p.id = l.src WHERE l.dst = ? ORDER BY p.seq", id);
  if (include.has("related")) {
    const rel = all(db, "SELECT r.related_id AS id, p.title, p.type, r.reasons FROM related r JOIN pages p ON p.id = r.related_id WHERE r.page_id = ? ORDER BY r.rank", id);
    out.related = rel.map((r) => ({ id: r.id, title: r.title, type: r.type, reasons: json(r.reasons) }));
    const mine = new Set(sources!.map((s) => s.source_id)), shared: Record<string, string[]> = {};
    for (const r of rel) {
      const titles = all(db, "SELECT source_id, title FROM page_sources WHERE page_id = ? ORDER BY n", r.id).filter((s) => mine.has(s.source_id)).map((s) => s.title);
      if (titles.length) shared[r.id] = [...new Set(titles)];
    }
    out.shared = shared;
  }
  return out;
}

/** `{ ...card, generated?, stale_after?, rev, ...parts }`: a page as `pages/<id>` and `pages?ids=` give it. `shared` is lifted out of the parts (it belongs next to the page). */
function fullPage(db: Database, id: string, include: Set<Part>) {
  const r = one(db, `SELECT ${CARD}, rev, generated_by, generated_at, stale_after FROM pages WHERE id = ?`, id);
  if (!r) return undefined;
  const { shared, ...parts } = partsOf(db, id, include);
  const page = {
    ...cardOf(r, tagsOf(db, [id])), ...(r.generated_at && { generated: { by: r.generated_by, at: r.generated_at } }), ...(r.stale_after && { stale_after: r.stale_after }), ...parts,
  };
  return { rev: r.rev as string, page, shared: (shared ?? {}) as Record<string, string[]> };
}

// ---- endpoints ----------------------------------------------------------------------------------------------------------

const metaOf = (db: Database) => Object.fromEntries(all(db, "SELECT key, value FROM meta").map((r) => [r.key, r.value as string]));
const TYPES = ["Concept", "Entity", "Synthesis", "Source"]; // the OKF types, in the order of the site's type-meta.ts (a type the wiki adds is listed by `meta.counts.byType`)
const byCount = (a: { tag: string; count: number }, b: { tag: string; count: number }) => b.count - a.count || collator.compare(a.tag, b.tag) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);
const allTags = (db: Database) => (all(db, "SELECT tag, slug, count FROM tags") as { tag: string; slug: string; count: number }[]).sort(byCount);

function meta(db: Database) {
  const m = metaOf(db), n = (k: string) => Number(m[k] ?? 0);
  const byType = Object.fromEntries(all(db, "SELECT type, count(*) AS n FROM pages GROUP BY type ORDER BY type").map((r) => [r.type, r.n]));
  return {
    site: SITE_API, schema: n("schema"), generatedAt: m.generated_at, space: m.space ?? null, locale: m.locale, contentLang: m.content_lang,
    features: JSON.parse(m.features ?? "{}"), content: JSON.parse(m.content ?? "[]"),
    counts: { pages: n("pages"), links: n("links"), tags: n("tags"), log: n("log"), paths: n("paths"), verified: n("verified"), byType },
    limits: SITE_LIMITS,
  };
}

function home(db: Database) {
  const m = metaOf(db), features = JSON.parse(m.features ?? "{}") as { review?: boolean };
  const first = one(db, "SELECT at FROM log ORDER BY seq LIMIT 1"), count = (where: string) => one(db, `SELECT count(*) AS n FROM pages WHERE ${where}`)!.n as number;
  const top = allTags(db).slice(0, 12);
  const types = new Map(all(db, "SELECT type, count(*) AS n FROM pages GROUP BY type").map((r) => [r.type, r.n as number]));
  const examples: { q: string; hint: string }[] = [];
  if (top[0]) examples.push({ q: `#${top[0].tag}`, hint: "seed.tag" });
  if (types.get("Synthesis")) examples.push({ q: "type:synthesis", hint: "seed.syntheses" });
  if (count("status = 'draft'")) examples.push({ q: "status:draft", hint: "seed.drafts" });
  if (features.review && count("verified_at IS NULL")) examples.push({ q: "is:unverified", hint: "seed.unverified" });
  if (count("partial = 1")) examples.push({ q: "is:partial", hint: "seed.partial" });
  const top4 = (rows: Row[]) => cards(db, rows).map((c) => ({ ...c, tags: c.tags.slice(0, 4) }));
  const by = (where: string, limit: number) => all(db, `SELECT ${CARD} FROM pages WHERE ${where} ORDER BY degree DESC, seq LIMIT ${limit}`);
  const day = first ? Math.floor(Date.parse(first.at) / 864e5) || 0 : 0; // the newest log entry's: the same from one build to the next
  const dated = "coalesce(generated_at, verified_at, '')";
  const recent = all(db, `SELECT ${CARD}, ${dated} AS at FROM pages WHERE from_notes = 1 AND ${dated} <> '' ORDER BY at DESC, seq LIMIT 6`);
  return {
    day,
    content: JSON.parse(m.content ?? "[]"), // what the space holds: the home is drawn for it (the same as `meta.content`)
    seed: { total: Number(m.pages ?? 0), nbTags: Number(m.tags ?? 0), types: TYPES.map((type) => ({ type, count: types.get(type) ?? 0 })), tags: top, examples },
    featured: top4(by("type IN ('Synthesis', 'Concept') AND description <> ''", 30)),
    facts: by("type IN ('Concept', 'Entity') AND description <> ''", 60).map(({ id, title, description }) => ({ id, title, description })),
    hubs: top4(by("type <> 'Source'", 6)),
    people: top4(by("type = 'Entity'", 12)),
    recent: top4(recent).map((c, i) => ({ ...c, at: recent[i]!.at })),
  };
}

function pagesList(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const ids = sp.get("ids");
  if (ids !== null) {
    const include = includeOf(sp, []), wanted = listOf(ids), cap = include.has("html") || include.has("md") ? SITE_LIMITS.ids.withBody : SITE_LIMITS.ids.max;
    if (wanted.length > cap) throw bad(`ids: ${cap} at most${cap < SITE_LIMITS.ids.max ? " with include=html or md" : ""}`);
    const items: unknown[] = [], gone: string[] = [];
    for (const id of wanted) {
      const p = fullPage(db, id, include);
      if (p) items.push({ rev: p.rev, ...p.page }); else gone.push(id);
    }
    return { items, missing: gone };
  }
  const limit = limitOf(sp, SITE_LIMITS.pages), sort = oneOf(sp, "sort", ["title", "degree", "modified"], "title");
  const where: string[] = [], args: (string | number)[] = [];
  const type = sp.get("type");
  if (type !== null) { // the types are an open set: matched without regard to case, an unknown one lists nothing
    const known = all(db, "SELECT DISTINCT type FROM pages").map((r) => r.type as string).find((t) => t.toLowerCase() === type.toLowerCase());
    where.push("type = ?"); args.push(known ?? "\0");
  }
  const tag = sp.get("tag");
  if (tag !== null) { where.push("id IN (SELECT page_id FROM page_tags WHERE tag = ?)"); args.push(tag); }
  const status = sp.get("status");
  if (status !== null) { where.push("status = ?"); args.push(status); }
  const notes = flagOf(sp, "from_notes");
  if (notes !== undefined) { where.push("from_notes = ?"); args.push(notes); }
  const review = sp.get("review");
  if (review !== null) {
    const reasons = listOf(review);
    if (!reasons.length || reasons.some((r) => r !== "never" && r !== "modified")) throw bad("review: never, modified or both");
    where.push(`review IN (${marks(reasons.length)})`); args.push(...reasons);
  }
  const filtered = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const total = one(db, `SELECT count(*) AS n FROM pages${filtered}`, ...args)!.n as number;

  // keyset: the sorts mix directions (degree and modified descending, id ascending), so no row-value comparison; a page with no date (NULL) comes last
  const k = cursorOf(sp, ctx, sort === "modified" ? ["int?", "str"] : ["int", "str"]);
  let order: string, after = "";
  const seek: (string | number)[] = [];
  if (sort === "title") {
    order = "seq";
    if (k) { after = "seq > ?"; seek.push(k[0] as number); }
  } else if (sort === "degree") {
    order = "degree DESC, id";
    if (k) { after = "(degree < ? OR (degree = ? AND id > ?))"; seek.push(k[0] as number, k[0] as number, k[1] as string); }
  } else {
    order = "modified_at DESC, id";
    if (k && k[0] === null) { after = "(modified_at IS NULL AND id > ?)"; seek.push(k[1] as string); }
    else if (k) { after = "(modified_at < ? OR (modified_at = ? AND id > ?) OR modified_at IS NULL)"; seek.push(k[0] as number, k[0] as number, k[1] as string); }
  }
  const conds = [...where, ...(after ? [after] : [])];
  const rows = all(db, `SELECT ${CARD} FROM pages${conds.length ? ` WHERE ${conds.join(" AND ")}` : ""} ORDER BY ${order} LIMIT ${limit + 1}`, ...args, ...seek);
  const key = (r: Row): Key[] => [sort === "title" ? r.seq : sort === "degree" ? r.degree : r.modified_at, r.id];
  return { items: cards(db, rows.slice(0, limit)), next: next(rows, limit, key, ctx), total };
}

function revs(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const limit = limitOf(sp, SITE_LIMITS.revs), k = cursorOf(sp, ctx, ["str"]);
  const rows = all(db, `SELECT id, rev FROM pages${k ? " WHERE id > ?" : ""} ORDER BY id LIMIT ${limit + 1}`, ...(k ? [k[0] as string] : []));
  return { items: rows.slice(0, limit).map((r) => [r.id, r.rev]), next: next(rows, limit, (r) => [r.id], ctx), total: one(db, "SELECT count(*) AS n FROM pages")!.n };
}

function tags(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const limit = limitOf(sp, SITE_LIMITS.tags), k = cursorOf(sp, ctx, ["int", "str"]), list = allTags(db);
  // ordered as data.json is (count, then the French collation of the tag): a collation SQL does not have, so sorted here, the keyset found by the same comparison
  const from = k ? list.findIndex((t) => byCount(t, { count: k[0] as number, tag: k[1] as string }) > 0) : 0;
  const rows = from < 0 ? [] : list.slice(from, from + limit + 1);
  return { items: rows.slice(0, limit), next: next(rows, limit, (t) => [t.count, t.tag], ctx), total: list.length };
}

function log(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const limit = limitOf(sp, SITE_LIMITS.log), k = cursorOf(sp, ctx, ["int"]);
  const where: string[] = [], args: (string | number)[] = [];
  const q = sp.get("q"), page = sp.get("page"), kind = sp.get("kind");
  if (q !== null) {
    if (q.length > 200) throw bad("q: 200 characters at most");
    // the words of the query (folded as `search` is) must all be in the entry's text; the kind's label of the site language is not in `search`
    for (const w of fold(q).split(/\s+/).filter(Boolean)) { where.push("search LIKE ? ESCAPE '\\'"); args.push(`%${w.replace(/[\\%_]/g, "\\$&")}%`); }
  }
  if (page !== null) { where.push("seq IN (SELECT seq FROM log_pages WHERE page_id = ?)"); args.push(page); }
  const kinds = Object.fromEntries(all(db, `SELECT kind, count(*) AS n FROM log${where.length ? ` WHERE ${where.join(" AND ")}` : ""} GROUP BY kind ORDER BY n DESC, kind`, ...args).map((r) => [r.kind, r.n])); // facet: every kind but the filtered one
  if (kind !== null) { where.push("kind = ?"); args.push(kind); }
  const total = one(db, `SELECT count(*) AS n FROM log${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`, ...args)!.n as number;
  if (k) { where.push("seq > ?"); args.push(k[0] as number); }
  const rows = all(db, `SELECT seq, at, kind, html, text, created, updated FROM log${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY seq LIMIT ${limit + 1}`, ...args);
  const shown = rows.slice(0, limit), seqs = shown.map((r) => r.seq as number);
  const pages = new Map<number, Link[]>(), refs = new Map<number, { id: string; page?: Link; named: boolean }[]>();
  if (seqs.length) {
    for (const r of all(db, `SELECT lp.seq, p.id, p.title, p.type FROM log_pages lp JOIN pages p ON p.id = lp.page_id WHERE lp.seq IN (${marks(seqs.length)}) ORDER BY lp.seq, lp.ord`, ...seqs)) (pages.get(r.seq) ?? pages.set(r.seq, []).get(r.seq)!).push({ id: r.id, title: r.title, type: r.type });
    for (const r of all(db, `SELECT ls.seq, ls.raw_id, ls.named, p.id, p.title, p.type FROM log_sources ls LEFT JOIN pages p ON p.id = ls.page_id WHERE ls.seq IN (${marks(seqs.length)}) ORDER BY ls.seq, ls.ord`, ...seqs)) {
      (refs.get(r.seq) ?? refs.set(r.seq, []).get(r.seq)!).push({ id: r.raw_id, named: !!r.named, ...(r.id !== null && { page: { id: r.id, title: r.title, type: r.type } }) });
    }
  }
  const items = shown.map((r) => {
    const sourceRefs = (refs.get(r.seq) ?? []).map(({ id, page }) => ({ id, ...(page && { page }) }));
    const sources = (refs.get(r.seq) ?? []).filter((s) => !s.named).map(({ id, page }) => ({ id, ...(page && { page }) }));
    return { at: r.at, kind: r.kind, html: r.html, ...(r.text !== null && { text: r.text }), pages: pages.get(r.seq) ?? [], sources, sourceRefs, counts: r.created === null ? null : { created: r.created, updated: r.updated } };
  });
  return { items, next: next(rows, limit, (r) => [r.seq], ctx), kinds, total };
}

function changes(db: Database, sp: URLSearchParams) {
  const limit = limitOf(sp, SITE_LIMITS.changes);
  // as `changesOf`: newest change first, then by title (its `localeCompare`, not the numeric collation of `seq`): the rows tied with the last one are all read, so the cut is the same
  const edge = one(db, `SELECT modified_at FROM pages WHERE modified_at IS NOT NULL ORDER BY modified_at DESC LIMIT 1 OFFSET ${limit - 1}`);
  const rows = all(db, `SELECT id, title, type, modified_at, created_at FROM pages WHERE modified_at >= ?`, edge?.modified_at ?? -Number.MAX_SAFE_INTEGER);
  rows.sort((a, b) => b.modified_at - a.modified_at || a.title.localeCompare(b.title, "fr"));
  return { items: rows.slice(0, limit).map((r) => ({ id: r.id, title: r.title, type: r.type, modified: r.modified_at, ...(r.created_at !== null && { created: r.created_at }) })) };
}

function review(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const limit = limitOf(sp, SITE_LIMITS.review), k = cursorOf(sp, ctx, ["int"]);
  const enabled = !!(JSON.parse(metaOf(db).features ?? "{}") as { review?: boolean }).review;
  const rows = all(db, `SELECT id, title, type, review, review_seq, generated_at, verified_at FROM pages WHERE review_seq IS NOT NULL${k ? " AND review_seq > ?" : ""} ORDER BY review_seq LIMIT ${limit + 1}`, ...(k ? [k[0] as number] : []));
  const items = rows.slice(0, limit).map((r) => ({ id: r.id, title: r.title, type: r.type, reason: r.review, ...(r.generated_at && { at: r.generated_at }), ...(r.verified_at && { verifiedAt: r.verified_at }) }));
  return { enabled, items, next: next(rows, limit, (r) => [r.review_seq], ctx), total: one(db, "SELECT count(*) AS n FROM pages WHERE review_seq IS NOT NULL")!.n };
}

// ---- graph --------------------------------------------------------------------------------------------------------------

/** Node = `{id, title, type, degree, x, y, community}`, plus `description` and `tags` with `include=description,tags`. */
const NODE = "SELECT g.id, p.title, p.type, p.description, g.degree, g.x, g.y, g.community FROM graph_nodes g JOIN pages p ON p.id = g.id";
/** The tie rule of every cut: higher degree first, then the smaller id (binary order). */
const TOP = "ORDER BY g.degree DESC, g.id";
function graphInclude(sp: URLSearchParams): Set<string> {
  const parts = listOf(sp.get("include") ?? ""), unknown = parts.find((p) => p !== "description" && p !== "tags");
  if (unknown) throw bad(`include: description, tags (not "${unknown}")`);
  return new Set(parts);
}
function nodesOf(db: Database, rows: Row[], include: Set<string>) {
  const t = include.has("tags") ? tagsOf(db, rows.map((r) => r.id)) : undefined;
  return rows.map((r) => ({
    id: r.id, title: r.title, type: r.type, degree: r.degree, x: r.x, y: r.y, community: r.community,
    ...(include.has("description") && { description: r.description }), ...(t && { tags: t.get(r.id) ?? [] }),
  }));
}
const nodeRows = (db: Database, ids: string[]) => (ids.length ? all(db, `${NODE} WHERE g.id IN (${marks(ids.length)})`, ...ids) : []);
/** Links among `ids` as graph.json has them: a reciprocal pair once, `mutual: true`, from the smaller id to the larger; the rest as they are. */
function linksAmong(db: Database, ids: string[]) {
  if (!ids.length) return [];
  const rows = all(db, `SELECT src, dst FROM links WHERE src IN (${marks(ids.length)}) AND dst IN (${marks(ids.length)})`, ...ids, ...ids);
  const has = new Set(rows.map((r) => `${r.src}\t${r.dst}`)), out: { source: string; target: string; mutual?: true }[] = [];
  for (const { src, dst } of rows) {
    if (!has.has(`${dst}\t${src}`)) out.push({ source: src, target: dst });
    else if (src < dst) out.push({ source: src, target: dst, mutual: true });
  }
  return out.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
}
const cellsOf = (db: Database, ids: string[]) => (ids.length
  ? all(db, `SELECT page_id, continent, points FROM cells WHERE page_id IN (${marks(ids.length)}) ORDER BY page_id`, ...ids).map((r) => ({ id: r.page_id, continent: r.continent, points: json(r.points) }))
  : []);

/** The bounding box of the nodes, `{x0, y0, x1, y1}` (inclusive, as `area` reads it): one `area` over it covers every node. */
const frameOf = (db: Database) => {
  const r = one(db, "SELECT min(x) AS x0, min(y) AS y0, max(x) AS x1, max(y) AS y1 FROM graph_nodes")!;
  return { x0: r.x0 ?? 0, y0: r.y0 ?? 0, x1: r.x1 ?? 0, y1: r.y1 ?? 0 };
};

function graphOverview(db: Database, sp: URLSearchParams) {
  const include = graphInclude(sp), { communities: nc, hubs: nh } = SITE_LIMITS.overview;
  const continents = all(db, "SELECT id, label, size, x, y, w, h, borders FROM continents ORDER BY id").map(({ borders, ...c }) => ({ ...c, borders: json(borders) }));
  const total = one(db, "SELECT count(*) AS n FROM communities")!.n as number;
  const communities = all(db, `SELECT id, label, size, representatives, x, y, continent, color FROM communities ORDER BY size DESC, id LIMIT ${nc}`).map(({ representatives, ...c }) => ({ ...c, representatives: json(representatives) }));
  const rest = total > nc ? one(db, `SELECT count(*) AS n, coalesce(sum(size), 0) AS pages FROM (SELECT size FROM communities ORDER BY size DESC, id LIMIT -1 OFFSET ${nc})`)! : { n: 0, pages: 0 };
  const rows = all(db, `${NODE} ${TOP} LIMIT ${nh}`);
  return {
    frame: frameOf(db), continents, communities, misc: { communities: rest.n, pages: rest.pages },
    hubs: { nodes: nodesOf(db, rows, include), links: linksAmong(db, rows.map((r) => r.id)) },
  };
}

function graphNeighbourhood(db: Database, sp: URLSearchParams) {
  const id = sp.get("id");
  if (!id) throw bad("id: a page id");
  const limit = limitOf(sp, SITE_LIMITS.neighbourhood), depth = Number(oneOf(sp, "depth", ["1", "2"], "1")), include = graphInclude(sp);
  if (!one(db, "SELECT 1 AS x FROM graph_nodes WHERE id = ?", id)) throw missing("page_not_found", `no page ${id}`);
  const seen = new Set([id]);
  let frontier = [id];
  for (let d = 0; d < depth && frontier.length; d++) {
    const found: string[] = [];
    for (let i = 0; i < frontier.length; i += 400) {
      const part = frontier.slice(i, i + 400), m = marks(part.length);
      for (const r of all(db, `SELECT dst AS n FROM links WHERE src IN (${m}) UNION SELECT src FROM links WHERE dst IN (${m})`, ...part, ...part)) if (!seen.has(r.n)) { seen.add(r.n); found.push(r.n); }
    }
    frontier = found;
  }
  // the centre always stays; the others are cut by degree (the tie rule), across both depths
  const others = [...seen].filter((n) => n !== id), keep = [id];
  if (others.length <= limit - 1) keep.push(...others);
  else keep.push(...all(db, `${NODE} WHERE g.id IN (${marks(others.length)}) ${TOP} LIMIT ${limit - 1}`, ...others).map((r) => r.id as string));
  const byId = new Map(nodeRows(db, keep).map((r) => [r.id as string, r]));
  return { nodes: nodesOf(db, keep.map((k) => byId.get(k)!), include), links: linksAmong(db, keep), truncated: others.length > limit - 1 };
}

function graphArea(db: Database, sp: URLSearchParams) {
  const coord = (name: string) => {
    const v = sp.get(name);
    if (v === null || v.trim() === "" || !Number.isFinite(Number(v))) throw bad(`${name}: a number`);
    return Number(v);
  };
  const [x0, y0, x1, y1] = ["x0", "y0", "x1", "y1"].map(coord) as [number, number, number, number];
  if (x0 > x1 || y0 > y1) throw bad("x0, y0 must not exceed x1, y1");
  const limit = limitOf(sp, SITE_LIMITS.area), include = graphInclude(sp), cell = Number(metaOf(db).graph_cell);
  // the grid index finds the cells, the exact rectangle filters, and the cut is made on the whole rectangle (the index orders by degree within a cell only)
  const rows = all(
    db, `${NODE} WHERE g.gx BETWEEN ? AND ? AND g.gy BETWEEN ? AND ? AND g.x >= ? AND g.x <= ? AND g.y >= ? AND g.y <= ? ${TOP} LIMIT ${limit + 1}`,
    Math.floor(x0 / cell), Math.floor(x1 / cell), Math.floor(y0 / cell), Math.floor(y1 / cell), x0, x1, y0, y1,
  );
  const shown = rows.slice(0, limit), ids = shown.map((r) => r.id as string);
  return { nodes: nodesOf(db, shown, include), links: linksAmong(db, ids), cells: cellsOf(db, ids), truncated: rows.length > limit };
}

function graphNodes(db: Database, sp: URLSearchParams) {
  const v = sp.get("ids");
  if (v === null) throw bad("ids: page ids, comma separated");
  const wanted = listOf(v), include = graphInclude(sp), max = SITE_LIMITS.nodes.max;
  if (wanted.length > max) throw bad(`ids: ${max} at most`);
  const byId = new Map(nodeRows(db, wanted).map((r) => [r.id as string, r])), found = wanted.filter((i) => byId.has(i));
  return { nodes: nodesOf(db, found.map((i) => byId.get(i)!), include), cells: cellsOf(db, found), missing: wanted.filter((i) => !byId.has(i)) };
}

const pathRows = (db: Database): PathData[] => all(db, "SELECT slug, title, goal, intro, steps FROM paths ORDER BY seq").map((r) => ({ slug: r.slug, title: r.title, goal: r.goal, intro: r.intro, steps: json(r.steps) }));

/** The kinds of upkeep list: the URL says `orphans`, the table `orphan`. */
const UPKEEP = { orphans: "orphan", broken: "broken", stale: "stale" } as const;
function upkeepList(db: Database, name: keyof typeof UPKEEP, limit: number, k: Key[] | undefined, ctx: SiteApiCtx) {
  const kind = UPKEEP[name];
  const rows = all(db, `SELECT m.seq, m.detail, p.id, p.title, p.type FROM maintenance_items m JOIN pages p ON p.id = m.page_id WHERE m.kind = ?${k ? " AND m.seq > ?" : ""} ORDER BY m.seq LIMIT ${limit + 1}`, kind, ...(k ? [k[0] as number] : []));
  const items = rows.slice(0, limit).map((r) => {
    const page = { id: r.id, title: r.title, type: r.type }, detail = json(r.detail) as Row | null;
    return name === "orphans" ? page : name === "broken" ? { page, targets: detail?.targets ?? [] } : { page, reasons: detail?.reasons ?? [] };
  });
  return { items, next: next(rows, limit, (r) => [r.seq], ctx), total: one(db, "SELECT count(*) AS n FROM maintenance_items WHERE kind = ?", kind)!.n };
}
function maintenance(db: Database, sp: URLSearchParams, ctx: SiteApiCtx, name?: string) {
  const limit = limitOf(sp, SITE_LIMITS.maintenance), k = cursorOf(sp, ctx, ["int"]);
  if (name !== undefined) {
    if (!(name in UPKEEP)) throw missing("not_found", `maintenance/${name}: orphans, broken or stale`);
    return upkeepList(db, name as keyof typeof UPKEEP, limit, k, ctx);
  }
  if (k) throw bad("cursor: the lists of maintenance are paged at maintenance/<orphans|broken|stale>");
  const m = metaOf(db), lists = Object.fromEntries((Object.keys(UPKEEP) as (keyof typeof UPKEEP)[]).map((n) => [n, upkeepList(db, n, limit, undefined, ctx)]));
  return {
    raw: { pending: Number(m.raw_pending ?? 0), late: Number(m.raw_late ?? 0), lateDays: Number(m.raw_late_days ?? 0) }, staleDays: Number(m.stale_days ?? 0), review: m.review === "1",
    counts: { orphans: lists.orphans!.total, broken: lists.broken!.total, stale: lists.stale!.total }, ...lists,
  };
}

// ---- search: suggest and facets -------------------------------------------------------------------------------------------
// The operator side of the site's search bar, answered from the docs of the build (site-docs.ts) with the site's own parser and matcher. The tallies are
// those of `facetCounts` and `suggest` (site/src/lib/search-engine.ts) over those docs; the inverted index and the fuzzy words are not here, `is:fav` only with `fav=<ids>`.

/**
 * The `q` of the request (absent: empty) and the parsed query. With `fav=<ids>` (the visitor's favourites, at most `LIMITS.searchFavMax`) `is:fav` is evaluated
 * (`isFav`, membership in that set); without it the query is parsed without `is:fav` (the browser's own list) and `removed` says whether it had any.
 */
function queryOf(sp: URLSearchParams) {
  const q = sp.get("q") ?? "";
  if (q.length > LIMITS.searchQueryChars) throw bad(`q: ${LIMITS.searchQueryChars} characters at most`);
  const { ids, error } = favOf(sp.get("fav"));
  if (error) throw bad(error);
  const isFav = (id: string) => !!ids?.has(id);
  return { q, isFav, hasFav: !!ids, ...(ids ? { parsed: parseQuery(q), removed: false } : withoutFav(parseQuery(q))) };
}
const needsText = (p: Parsed) => p.phrases.length > 0 || p.exclude.length > 0 || p.groups.length > 0; // the text of a page is only made when one of these asks for it
/**
 * The pages that pass the whole query. Operators, phrases, exclusions and groups are `matches`'; the free words, which the local engine finds through its
 * inverted index (exact, prefix or close word), are read as `matches` reads them inside a group: each must start a word of the title, description, tags or text.
 */
function within(docs: Doc[], p: Parsed, isFav: (id: string) => boolean): Doc[] {
  if (isEmpty(p)) return docs;
  const t = needsText(p) || p.words.length ? undefined : "";
  const strict: Parsed = p.words.length ? { words: [], phrases: [], exclude: [], ops: [], groups: [{ neg: false, raw: "", alts: [p] }] } : p;
  return docs.filter((d) => matches(d, strict, isFav, t));
}
/** The same Parsed without the positive operators `keys`: what the facet being modified must not constrain. */
const without = (p: Parsed, ...keys: string[]): Parsed => ({ ...p, ops: p.ops.filter((o) => o.neg || !keys.includes(o.key)) });
const ignoredOf = (removed: boolean) => (removed ? { ignored: ["is:fav"] } : {});

/** `facetCounts` of the local engine, `flags.fav` only with `fav=<ids>`: the number of pages that choosing each value would give, in the context of the query. */
function facets(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const { parsed: p, removed, isFav, hasFav } = queryOf(sp), limit = limitOf(sp, SITE_LIMITS.facets.tags), { docs } = siteDocs(db, ctx.build);
  const cur = within(docs, p, isFav);
  const tally = (list: Doc[], by: (d: Doc) => string) => {
    const out: Record<string, number> = {};
    for (const d of list) out[by(d)] = (out[by(d)] ?? 0) + 1;
    return out;
  };
  const tags = new Map<string, { tag: string; count: number }>();
  for (const d of cur) for (const t of d.tags) {
    const k = fold(t), c = tags.get(k);
    if (c) c.count++; else tags.set(k, { tag: t, count: 1 });
  }
  const list = [...tags.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return {
    total: cur.length,
    type: tally(within(docs, without(p, "type"), isFav), (d) => d.type),
    status: tally(within(docs, without(p, "status"), isFav), (d) => fold(d.status)),
    flags: { ...(hasFav && { fav: cur.filter((d) => isFav(d.id)).length }), unverified: cur.filter((d) => !d.verified).length, review: cur.filter((d) => d.needsReview).length, partial: cur.filter((d) => d.partial).length },
    tags: list.slice(0, limit), tagsTotal: list.length, ...ignoredOf(removed),
  };
}

/** How an operator is typed in a suggestion: always in English (the parser takes either language), where the local engine writes the site language. */
const typed = (key: "tag" | "type" | "status" | "is", value: string) => (key === "tag" ? (/[\s"]/.test(value) ? `tag:"${value.replace(/"/g, "")}"` : `#${value}`) : `${key}:${valueWord(key, value, "en")}`);

/**
 * The vocabulary completions of the engine's `suggest`, prefix only (no fuzzy words, the engine has none here either): the last word of `q` (folded) as the
 * start of a word of `terms`, the first four by frequency (`rank`), the word itself left out, each behind the folded text that precedes it; none when a
 * word before it starts no word of the vocabulary (a typo: the engine's fuzzy search takes care of it).
 */
function termsOf(db: Database, q: string): string[] {
  const mm = fold(q).match(/^(.*?)([\p{L}\p{N}]+)$/u);
  if (!mm) return [];
  const [, pre, last] = mm, from = db.query("SELECT 1 FROM terms WHERE term >= ? AND term < ? || char(1114111) LIMIT 1");
  if (!(pre!.match(/[\p{L}\p{N}]+/gu) ?? []).every((h) => from.get(h, h))) return [];
  return all(db, "SELECT term FROM terms WHERE term >= ? AND term < ? || char(1114111) AND term <> ? ORDER BY rank LIMIT ?", last!, last!, last!, SITE_LIMITS.suggest.terms).map((r) => pre + r.term);
}

/**
 * `suggest` of the local engine for the last word of `q`: the values of `#`, `type:`, `status:` and `is:` with their page counts in the context of the rest of the input,
 * the titles whose words start with the typed words and that pass the query's conditions, and `terms`. No operator hints
 * (static and in the site language: the client's), no `is:fav` value.
 */
function suggest(db: Database, sp: URLSearchParams, ctx: SiteApiCtx) {
  const { q, parsed, removed, isFav, hasFav } = queryOf(sp), { docs, features } = siteDocs(db, ctx.build);
  const out = (filters: unknown[], titles: unknown[] = [], terms: string[] = []) => ({ filters, terms, titles, ...ignoredOf(removed) });
  const m = q.match(/(^|\s)(-?\(*)(\S*)$/);
  if (!m) return out([]); // empty, or the query ends with a space: nothing to complete
  const cut = m.index! + m[1].length, head = q.slice(0, cut) + m[2], t = fold(m[3]);
  const rest = hasFav ? parseQuery(q.slice(0, cut)) : withoutFav(parseQuery(q.slice(0, cut))).parsed;
  const values = (all: [string, string, number][], prefix: string) =>
    all.filter(([v]) => v.startsWith(prefix)).sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0])).slice(0, SITE_LIMITS.suggest.values)
      .map(([, ins, n]) => ({ label: ins.trim(), insert: head + ins, count: n }));
  if (t.startsWith("#") || t.startsWith("tag:")) {
    const have = activeValues(rest, "tag"), c = new Map<string, [string, number]>();
    for (const d of within(docs, rest, isFav)) for (const tag of d.tags) if (!have.has(fold(tag))) c.set(fold(tag), [tag, (c.get(fold(tag))?.[1] ?? 0) + 1]);
    const all = [...c].map(([k, [tag, n]]) => [k, tag, n] as [string, string, number]);
    return out(values(all, t.replace(/^#|^tag:/, "")).map((f) => ({ ...f, label: `#${f.label}`, insert: `${head}${typed("tag", f.label)} ` })));
  }
  const op = t.match(/^([a-z]+):(.*)$/), key = op ? parseQuery(`${op[1]}:x`).ops[0]?.key : undefined;
  if (op && key && key !== "tag") {
    // a value matches by its English or French spelling, whatever the language the input started in
    const starts = (canon: string) => [valueWord(key, canon, "en"), valueWord(key, canon, "fr")].some((w) => w.startsWith(op[2]!));
    const list = within(docs, key === "is" ? rest : without(rest, key), isFav), n = (f: (d: Doc) => boolean) => list.filter(f).length;
    const reviewed = features.review ? [["verified", (d: Doc) => !!d.verified], ["unverified", (d: Doc) => !d.verified], ["review", (d: Doc) => !!d.needsReview]] as const : [];
    const all: [string, string, number][] =
      key === "type" ? TYPE_VALUES.filter(starts).map((ty) => [ty, `${typed("type", ty)} `, n((d) => d.type === ty)])
      : key === "status" ? STATUS_VALUES.filter((s) => features.drafts || s !== "draft").filter(starts).map((s) => [s, `${typed("status", s)} `, n((d) => fold(d.status) === s)])
      : [...(hasFav ? [["fav", (d: Doc) => isFav(d.id)] as const] : []), ...reviewed, ["partial", (d: Doc) => !!d.partial] as const].filter(([v]) => starts(v)).map(([v, f]) => [v, `${typed("is", v)} `, n(f)]);
    return out(values(all, "").filter((f) => f.count !== 0)); // a value with no page would lead to a dead end
  }
  if (/^[a-z]+:/.test(t) || t.startsWith('"')) return out([]);
  const terms = termsOf(db, q);
  if (!parsed.words.length || !/[\p{L}\p{N}]$/u.test(fold(q))) return out([], [], terms);
  const hay = needsText(parsed) ? undefined : "", titles: { id: string; title: string; type: string }[] = [];
  for (const d of docs) {
    if (titles.length >= SITE_LIMITS.suggest.titles) break;
    const words = tokens(d.title);
    if (parsed.words.every((x) => words.some((w) => w.startsWith(x))) && matches(d, parsed, isFav, hay)) titles.push({ id: d.id, title: d.title, type: d.type });
  }
  return out([], titles, terms);
}

/** `/api/site/<endpoint>` of `url` answered from `db`. Never throws for a request: a wrong one is a 400, 404 or 409 body. */
export function siteApi(db: Database, url: URL, ctx: SiteApiCtx): SiteApiResult {
  const ok = (body: Record<string, unknown>): SiteApiResult => ({ status: 200, body: { build: ctx.build, ...body } });
  try {
    const at = /^\/api\/site(?:\/(.*?))?\/?$/.exec(url.pathname);
    if (!at) throw missing("not_found", "not a route of /api/site");
    const [head = "", ...rest] = (at[1] ?? "").split("/"), tail = rest.join("/"), sp = url.searchParams;
    let id: string;
    try { id = decodeURIComponent(tail); } catch { throw bad("the path is not valid UTF-8 percent-encoding"); }
    if (head === "graph") {
      switch (tail) {
        case "overview": return ok(graphOverview(db, sp));
        case "neighbourhood": return ok(graphNeighbourhood(db, sp));
        case "area": return ok(graphArea(db, sp));
        case "nodes": return ok(graphNodes(db, sp));
        default: throw missing("not_found", `no such endpoint: graph/${tail}`);
      }
    }
    if (tail && !["pages", "paths", "maintenance"].includes(head)) throw missing("not_found", `no such endpoint: ${head}/${tail}`); // only these three have a sub-path
    switch (head) {
      case "meta": return ok(meta(db));
      case "home": return ok(home(db));
      case "pages": {
        if (!tail) return ok(pagesList(db, sp, ctx));
        const p = fullPage(db, id, includeOf(sp, ["html", "toc", "notes", "sources", "backlinks", "related"]));
        if (!p) throw missing("page_not_found", `no page ${id}`);
        return ok(p);
      }
      case "revs": return ok(revs(db, sp, ctx));
      case "tags": return ok(tags(db, sp, ctx));
      case "log": return ok(log(db, sp, ctx));
      case "changes": return ok(changes(db, sp));
      case "review": return ok(review(db, sp, ctx));
      case "path-nav": return ok({ items: pathRows(db).map(toPathNav) });
      case "paths": {
        if (!tail) return ok({ items: pathRows(db).map(({ steps, ...p }) => ({ ...p, stepCount: steps.length })) });
        const path = pathRows(db).find((p) => p.slug === id);
        if (!path) throw missing("not_found", `no reading path ${id}`);
        return ok({ path });
      }
      case "maintenance": return ok(maintenance(db, sp, ctx, tail ? id : undefined));
      case "facets": return ok(facets(db, sp, ctx));
      case "suggest": return ok(suggest(db, sp, ctx));
      default: throw missing("not_found", `no such endpoint: ${at[1] ?? ""}`);
    }
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    return { status: e.status, body: { build: ctx.build, error: e.message, code: e.code, ...e.extra } };
  }
}
