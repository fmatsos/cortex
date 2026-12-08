import { join } from "node:path";
import { openWiki } from "./context";
import { pageId, pageState, type Page } from "./doc";
import { clip, judgeConfig, type JudgeConfig } from "./judge";
import { scorePages } from "./judge-scores";
import { isReservedPage } from "./lib";
import { LIMITS } from "./limits";
import { search } from "./search";
import { siteDbReader, type SiteDbReader } from "./site-api-route";
import { favOf, plainText, siteDocs, withoutFav } from "./site-docs";
import { hasText, isEmpty, matches, parseQuery, type Doc, type Parsed } from "../site/src/lib/query";
import { fold } from "../site/src/lib/fold";

export { plainText, withoutFav };

/**
 * `GET /api/search` (cortex serve): the hybrid search of `wiki/` (words, title typos and meaning: search.ts) with the operators of
 * the site's search bar, and, on request, a ranking by the judge.
 *
 * Operators: the site's own parser and matcher (site/src/lib/query.ts, imported, not copied) applied to the same metadata the export
 * puts in the site's search index (`status` and the review notion follow `drafts` and `review` of cortex.json). Free words go to the
 * hybrid search, which finds more than the site's word index (meaning, typos); the operators, exact phrases and exclusions then
 * filter what it found, so the same query keeps the same pages. Two differences: `is:fav` is the browser's own list, evaluated here only when the request carries it (`fav=<ids>`: membership
 * in that set, before the cut at `limit`), else ignored and reported (`ignored: ["is:fav"]`); and the phrases and exclusions are checked against the page's Markdown made plain,
 * not the rendered HTML (a `⚠️` callout title is part of it, and `is:partial` only knows partial raw sources, not the warning
 * callouts of a body). A query with operators only lists the pages that pass them by title, as the site does (`match: "filter"`).
 *
 * The pages come from the space's `site.db` (the metadata and the Markdown of the last export, docs built once per build: site-docs.ts),
 * and from the wiki itself, read at each request, only while there is no usable `site.db` (before the first export). Through `site.db`
 * `is:partial` is the export's own (a partial raw source or a warning callout), and a page edited since the export is the old one until
 * the next export; a hit the export does not know is dropped.
 *
 * The judge (`judge=1`, judge-scores.ts): see `rankByJudge`.
 */
export type SearchMatch = "lexical" | "semantic" | "both" | "filter";
export type Group = "retained" | "related" | "other" | "unjudged";
export type SearchHit = {
  /** The page as the site knows it (`concepts/x`). */
  id: string; path: string; title: string; type: string;
  /** Plain text: the start of the page's best section, or its description for a query with operators only. */
  extract: string;
  match: SearchMatch;
  /** The hybrid score, higher is better; informative: the order of the list is the one to follow. */
  score: number;
  /** With the judge: the probability, 0 to 1, that the page answers what the query looks for; absent when it was not judged. */
  relevance?: number;
  group?: Group;
  /** Only when asked (`trust`): what the site's result row shows of the page's reliability. `partial` is not here: it needs the raw sources of the space. */
  status?: string; verified?: boolean; needsReview?: boolean;
};
export type SearchResult = { status: number; body: Record<string, unknown> };
/** Why a judged search came back without ranking. */
export type NotJudged = "not-configured" | "no-text" | "no-hits" | "unavailable";

/** The question of the judge: « answers what is searched » against « same topic », as for the site's questions (ask-site.ts). */
const RELEVANT = [
  "Decide whether `page` answers what `request.query` searches for.",
  "`request.query` is typed in a search box: a few keywords or a short phrase, not always a full question.",
  "Judge what the query looks for, not only its words: a page on the same subject that says nothing about what is searched is not relevant.",
  "Yes: the page contains at least one statement that answers or directly informs what the query searches for.",
  "No: the page shares the topic or words of the query, but none of its statements concerns what is searched.",
].join(" ");

const collator = new Intl.Collator(undefined);

const uses = (p: Parsed, key: string, value: string): boolean => p.ops.some((o) => o.key === key && o.value === value) || p.groups.some((g) => g.alts.some((a) => uses(a, key, value)));

/** `q` without its `-( … )` groups (nested parentheses respected). */
function dropNegatedGroups(q: string): string {
  let out = "", quote = false;
  for (let i = 0; i < q.length; i++) {
    const c = q[i]!;
    if (c === '"') quote = !quote;
    if (!quote && c === "-" && q[i + 1] === "(" && (i === 0 || /\s/.test(q[i - 1]!))) {
      let depth = 0, j = i + 1;
      for (; j < q.length; j++) { if (q[j] === "(") depth++; else if (q[j] === ")" && --depth === 0) break; }
      i = j; continue; // an unbalanced one runs to the end
    }
    out += c;
  }
  return out;
}

/** What the query looks for, without its operators, exclusions and group syntax: the text sent to the search and to the judge (accents and case kept). */
export function freeText(q: string): string {
  q = dropNegatedGroups(q);
  const keep = (t: string) => { const p = parseQuery(t); return !p.ops.length && !p.exclude.length && !p.groups.length; };
  return (q.replace(/[()|]/g, " ").match(/"[^"]*"|\S+/g) ?? []).filter(keep).map((t) => t.replace(/"/g, "")).join(" ").replace(/\s+/g, " ").trim();
}

/** The page as the site's search index holds it (`SearchDoc`); the text is made when a phrase, an exclusion or a group asks for it. */
function docOf(page: Page, features: { review: boolean; drafts: boolean }, partials: Set<string> | undefined): Doc {
  const fm = page.fm;
  let text: string | undefined;
  return {
    id: pageId(page.path), title: String(fm.title ?? pageId(page.path)), description: String(fm.description ?? ""), type: String(fm.type ?? ""), tags: (fm.tags ?? []).map(String),
    status: features.drafts || (fm.status ?? "draft") !== "draft" ? String(fm.status ?? "draft") : "stable",
    verified: features.review && !!fm.verified?.at,
    needsReview: features.review && pageState(fm).needsReview,
    partial: fm.type === "Source" && (fm.sources ?? []).some((s) => s.resource && partials?.has(String(s.resource).replace(/^\/+/, ""))),
    get text() { return (text ??= plainText(page.body)); },
  };
}

const truthy = (p: unknown) => p != null && p !== false && String(p).trim() !== "" && !/^(false|no|non|0)$/i.test(String(p).trim());

export type SearchOpts = {
  limit?: number;
  /** The caller asked for the judge's ranking. */
  judge?: boolean;
  /** Takes the one judged-search slot of the server: gives the function that frees it, or undefined when it is taken. */
  lock?: () => (() => void) | undefined;
  /** Adds `status` and, when the space reviews its pages, `verified` and `needsReview` to each hit (already known from the front matter, which the search reads anyway). */
  trust?: boolean;
  /** The reader of the space's `site.db` when the caller already keeps one (serve); else one is kept here per root. */
  siteDb?: SiteDbReader;
  /** The `fav` parameter (the visitor's favourite ids, comma separated): `is:fav` is then evaluated here, as membership in it, wherever `matches` meets it; absent, it is ignored (`ignored`). */
  fav?: string | null;
};

/** A page of the search: its path, the doc the matcher reads and its Markdown body (read when the judge asks for it). */
type Item = { path: string; doc: Doc; body: () => string };
const readers = new Map<string, SiteDbReader>();

/** Answer of `GET /api/search`. A failing search (broken cortex.json…) is a 500 with a message; the caller adds the headers. */
export async function searchSite(root: string, q: string, opts: SearchOpts = {}): Promise<SearchResult> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? LIMITS.searchLimit) || LIMITS.searchLimit, 1), LIMITS.searchMaxLimit);
  if (!q.trim() || q.length > LIMITS.searchQueryChars) return { status: 400, body: { error: `expected q (1 to ${LIMITS.searchQueryChars} characters)` } };
  const favs = favOf(opts.fav);
  if (favs.error) return { status: 400, body: { error: favs.error } };
  const { parsed, removed } = favs.ids ? { parsed: parseQuery(q), removed: false } : withoutFav(parseQuery(q));
  const isFav = (id: string) => !!favs.ids?.has(id);
  const ignored = removed ? ["is:fav"] : undefined;
  // the pages of the last export (`site.db`); without a usable one (before the first export) the wiki itself, re-read at each request
  const site = (opts.siteDb ?? (readers.get(root) ?? readers.set(root, siteDbReader(join(root, ".cortex/site.db"))).get(root)!)).get();
  let items: Item[], features: { review: boolean; drafts: boolean };
  if (site) {
    const built = siteDocs(site.db, site.buildId);
    features = built.features;
    items = built.docs.map((d) => ({ path: `wiki/${d.id}.md`, doc: d, body: d.body }));
  } else {
    const w = openWiki(root);
    const cfg = await w.config();
    features = { review: !!cfg.review, drafts: !!cfg.drafts };
    const pages = (await w.pages()).filter((p) => !isReservedPage(p.path));
    let partials: Set<string> | undefined;
    if (uses(parsed, "is", "partial")) partials = new Set((await w.raws()).filter((r) => truthy(r.fm.partial)).map((r) => r.path));
    items = pages.map((p) => ({ path: p.path, doc: docOf(p, features, partials), body: () => p.body }));
  }
  const byPath = new Map(items.map((i) => [i.path, i]));
  const needsText = parsed.phrases.length > 0 || parsed.exclude.length > 0 || parsed.groups.length > 0;
  // With a group the query is Boolean and read literally, as the site's local search does: the top-level free words must be in the
  // page too (`chien (a OR b)` is « chien » AND the group). `matches` checks the words of an alternative, so the query is one alternative.
  // Without a group the words only feed the hybrid search, and a hit found by meaning alone stays (README, `GET /api/search`).
  const strict = parsed.words.length > 0 && parsed.groups.length > 0 ? { ...parsed, words: [], phrases: [], exclude: [], ops: [], groups: [{ neg: false, raw: q, alts: [parsed] }] } : parsed;
  const ok = (p: Item) => matches(p.doc, strict, isFav, needsText ? undefined : "");

  type Found = { page: Item; match: SearchMatch; score: number; extract: string };
  /** The pages that pass the whole predicate, by title, listed as the site does a query with operators only. */
  const byFilter = (list: Item[]): Found[] => list.sort((a, b) => collator.compare(a.doc.title, b.doc.title) || a.path.localeCompare(b.path))
    .map((page) => ({ page, match: "filter", score: 0, extract: clip(page.doc.description, LIMITS.snippetChars) }));
  let found: Found[];
  const text = freeText(q);
  if (isEmpty(parsed)) found = [];
  else if (!hasText(parsed) || !text) found = byFilter(items.filter(ok));
  else {
    // all the words, else any of them (a question rarely has every word in one page); an OR group asks for any from the start
    const find = (any: boolean) => search(root, text, { in: "wiki", limit: LIMITS.searchPool, any }).catch(() => []);
    const first = parsed.groups.length ? await find(true) : await find(false);
    const hits = first.length || parsed.groups.length ? first : await find(true);
    found = hits.flatMap((h) => {
      const page = byPath.get(h.path);
      return page && ok(page) ? [{ page, match: h.match, score: Math.round(-h.score * 1e6) / 1e6, extract: h.snippet.replace(/[«»]/g, "").replace(/\s+/g, " ").trim() }] : [];
    });
    // `alpha OR type:Source`: an alternative without free text is satisfied by pages the words never found; they come after the words' hits
    if (!parsed.words.length && parsed.groups.some((g) => !g.neg && g.alts.some((a) => !hasText(a)))) {
      const have = new Set(found.map((f) => f.page.path));
      found.push(...byFilter(items.filter((p) => !have.has(p.path) && ok(p))));
    }
  }

  const view = (f: Found): SearchHit => {
    const d = f.page.doc;
    return { id: pageId(f.page.path), path: f.page.path, title: d.title, type: d.type, extract: f.extract, match: f.match, score: f.score, ...(opts.trust && { status: d.status, ...(features.review && { verified: d.verified, needsReview: d.needsReview }) }) };
  };
  if (!opts.judge) return { status: 200, body: { hits: found.slice(0, limit).map(view), judged: false, ...(ignored && { ignored }) } };
  return rankByJudge(root, text, hasText(parsed) && !!text, found, limit, view, opts.lock, ignored);
}

/**
 * The judge's ranking of the hits that passed the operators (never judged before: a candidate the operators drop is not paid for).
 * The best `search_candidates` hybrid hits, whatever `limit` is, each judged alone against the free text of the query (judge-scores.ts:
 * at most `concurrency` calls at once, scores cached on disk, a failed call leaves that hit unjudged). Order: retained (at
 * `search_retained` or more) then related (from `search_related`), each by decreasing relevance, then the others, judged below
 * the bars or not judged, in the hybrid order; then `limit`. A query with no free text is not judged (`no-text`). The caller
 * gets `judged: false` and a `reason` when nothing was judged, and a 429 when another judged search is running.
 */
async function rankByJudge<F extends { page: Item }>(
  root: string, text: string, hasFree: boolean, found: F[], limit: number, view: (f: F) => SearchHit,
  lock: SearchOpts["lock"], ignored: string[] | undefined,
): Promise<SearchResult> {
  const plain = (reason: NotJudged): SearchResult => ({ status: 200, body: { hits: found.slice(0, limit).map(view), judged: false, reason, ...(ignored && { ignored }) } });
  if (!hasFree) return plain("no-text");
  const jc: JudgeConfig | undefined = await judgeConfig(root);
  if (!jc) return plain("not-configured");
  const candidates = found.slice(0, jc.searchCandidates);
  if (!candidates.length) return plain("no-hits");
  const release = lock?.();
  if (lock && !release) return { status: 429, body: { error: "a judged search is already running" } };
  try {
    const scores = await scorePages(root, jc, {
      purpose: "search", question: { type: "noul", instructions: RELEVANT }, request: { query: text }, key: [text],
      pages: candidates.map((c) => ({ path: c.page.path, page: { title: c.page.doc.title, description: c.page.doc.description, text: clip(c.page.body(), LIMITS.searchJudgeChars) } })),
      what: (p) => `search « ${text} », « ${p.page.title} »`,
    });
    if (scores.every((s) => s === undefined)) return plain("unavailable");
    const rated = found.map((f, i) => ({ f, i, relevance: i < candidates.length ? scores[i] : undefined }));
    const group = (r: number | undefined): Group => (r === undefined ? "unjudged" : r >= jc.searchRetained ? "retained" : r >= jc.searchRelated ? "related" : "other");
    const rank = { retained: 0, related: 1, other: 2, unjudged: 2 };
    const hits = rated.map((x) => ({ ...x, group: group(x.relevance) }))
      .sort((a, b) => rank[a.group] - rank[b.group] || (rank[a.group] < 2 ? b.relevance! - a.relevance! : 0) || a.i - b.i)
      .slice(0, limit)
      .map((x): SearchHit => ({ ...view(x.f), ...(x.relevance !== undefined && { relevance: Math.round(x.relevance * 100) / 100 }), group: x.group }));
    return { status: 200, body: { hits, judged: true, model: jc.model, unjudged: hits.filter((h) => h.relevance === undefined).length, ...(ignored && { ignored }) } };
  } finally { release?.(); }
}
