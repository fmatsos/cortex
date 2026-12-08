import type { Database } from "bun:sqlite";
import { isEmpty, type Doc, type Parsed } from "../site/src/lib/query";
import { LIMITS } from "./limits";

/**
 * What the search endpoints need of a space, read from its `site.db` (docs/SITE-API.md, "As built (step 5a)"): the pages as the site's matcher
 * sees them (`Doc`), built once per build and kept, so a search or a facet request never re-reads the wiki. Shared by `searchSite`
 * (src/search-api.ts) and `suggest`, `facets` (src/site-api.ts).
 */

/** Markdown as plain text, as the site's index holds a page's text (rendered, tags removed). */
export function plainText(md: string): string {
  const html = Bun.markdown.html(md, { tagFilter: true });
  return html.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/**
 * The same query without the `is:fav` operators, groups included, and whether there were any. An alternative of an OR group that
 * was only `is:fav` is dropped (the group then asks for the others), a group left with none is dropped.
 */
export function withoutFav(p: Parsed): { parsed: Parsed; removed: boolean } {
  let removed = false;
  const isFav = (o: Parsed["ops"][number]) => o.key === "is" && o.value === "fav";
  const hasFav = (x: Parsed): boolean => x.ops.some(isFav) || x.groups.some((g) => g.alts.some(hasFav));
  const strip = (x: Parsed): Parsed => ({
    ...x,
    ops: x.ops.filter((o) => (isFav(o) ? ((removed = true), false) : true)),
    groups: x.groups.flatMap((g) => {
      // `-(alpha is:fav)` cannot be evaluated here, and `-(alpha)` would drop every alpha page: a negated group that holds is:fav is
      // dropped whole (less strict), the browser applies it with the whole query on the hits
      if (g.neg && g.alts.some(hasFav)) return ((removed = true), []);
      // (an alternative left empty by such a drop asks for nothing: it stays, so the group is not made stricter either)
      const alts = g.alts.map((a) => ({ before: isEmpty(a) || a.groups.some((h) => h.neg && h.alts.some(hasFav)), a: strip(a) })).filter((x) => x.before || !isEmpty(x.a)).map((x) => x.a);
      return alts.length ? [{ ...g, alts }] : [];
    }),
  });
  return { parsed: strip(p), removed };
}

/**
 * The `fav` parameter of the search endpoints: the visitor's favourite ids, comma separated (as `pages?ids=`). Absent: `ids` undefined, `is:fav` stays the
 * browser's own (ignored here). Present, even empty: the set `is:fav` is evaluated against. More than `LIMITS.searchFavMax` ids is an `error`.
 */
export function favOf(raw: string | null | undefined): { ids?: Set<string>; error?: string } {
  if (raw === null || raw === undefined) return {};
  const ids = new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  return ids.size > LIMITS.searchFavMax ? { error: `fav: ${LIMITS.searchFavMax} ids at most` } : { ids };
}

/** A page of `site.db` as the matcher reads it; `body()` is its Markdown without the front matter (the judge reads it). */
export type SiteDoc = Doc & { body(): string };
export type SiteDocs = { docs: SiteDoc[]; features: { review: boolean; drafts: boolean } };
/** How many times the docs were built (tests: a second call on the same build must not build them again). */
export const docStats = { builds: 0 };

// the docs of the build of each handle: a handle retired by a rebuild takes its docs with it (the map is weak)
const CACHE = new WeakMap<Database, { build: string; docs: SiteDocs }>();
// the front matter as `parseDoc` (src/lib.ts) cuts it: `page_body.md` is the whole file, links to raw/ rewritten
const FRONT_MATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---\r?\n?/;

export function siteDocs(db: Database, build: string): SiteDocs {
  const hit = CACHE.get(db);
  if (hit?.build === build) return hit.docs;
  docStats.builds++;
  const tags = new Map<string, string[]>();
  for (const r of db.query("SELECT page_id, tag FROM page_tags ORDER BY page_id, tag").all() as { page_id: string; tag: string }[]) (tags.get(r.page_id) ?? tags.set(r.page_id, []).get(r.page_id)!).push(r.tag);
  const md = db.query("SELECT md FROM page_body WHERE id = ?");
  const rows = db.query("SELECT id, type, title, description, status, verified_at, needs_review, partial FROM pages ORDER BY seq").all() as Record<string, any>[];
  const docs = rows.map((r): SiteDoc => {
    const body = () => {
      const t = ((md.get(r.id) as { md: string } | null)?.md ?? "").replace(/^﻿/, "");
      return t.slice(FRONT_MATTER.exec(t)?.[0].length ?? 0);
    };
    let text: string | undefined;
    return {
      id: r.id, title: r.title, description: r.description, type: r.type, tags: tags.get(r.id) ?? [], status: r.status, verified: !!r.verified_at, needsReview: !!r.needs_review, partial: !!r.partial,
      body, get text() { return (text ??= plainText(body())); }, // the text is only made when a phrase, an exclusion or a group asks for it
    };
  });
  const features = JSON.parse((db.query("SELECT value FROM meta WHERE key = 'features'").get() as { value: string } | null)?.value ?? "{}") as { review?: boolean; drafts?: boolean };
  const out = { docs, features: { review: !!features.review, drafts: !!features.drafts } };
  CACHE.set(db, { build, docs: out });
  return out;
}
