import { isEmpty, matches, parseQuery, wantsFav, type Parsed } from "./query";
import { favQuery } from "./data/page-query";
export { sendable } from "./data/page-query";
import { spaceApi } from "./space";
import { apiHeaders } from "./app-auth";
import { apiCredentials } from "./server-url";
import type { ApiFacets } from "./data/shapes";
import { facetsOf, rank, type Engine, type Facets } from "./search-engine";
import type { SearchDoc } from "./types";

/**
 * Client of `GET /api/search` (`cortex serve`): the hybrid search (words, typos, meaning) and, on a validated search, the judge's
 * ranking. No SvelteKit here (testable by bun test). A static host has no /api/: the probe says so once and everything else
 * stays the site's own, in-browser search.
 */
export type ServerMatch = "lexical" | "semantic" | "both" | "filter";
export type ServerGroup = "retained" | "related" | "other" | "unjudged";
export type ServerHit = { id: string; title: string; type: string; extract: string; match: ServerMatch; relevance?: number; group?: ServerGroup };
export type NotJudged = "not-configured" | "no-text" | "no-hits" | "unavailable";
export type Hybrid = { hits: ServerHit[]; /** operators the server could not apply (`is:fav`: the browser's own list). */ ignored: string[] };
export type Judged = Hybrid & { judged: boolean; model?: string; reason?: NotJudged };

/** Most hits the server returns (`searchMaxLimit`): one request size, so that the palette and the results page share the cache. */
export const SERVER_LIMIT = 50;
/** Wait before the single new attempt of a judged search that found the server busy (429). */
export const RETRY_MS = 1500;
/** Pause after the last keystroke before a live request (the palette and the results page, in api mode). */
export const TYPING_MS = 250;
const api = () => spaceApi("/api/search");

/** The search text of a query: only a query with free words or a phrase has something for the meaning to work on. */
export const worthAsking = (q: string): boolean => /[\p{L}\p{N}]/u.test(q) && hasFreeText(parseQuery(q));
function hasFreeText(p: Parsed): boolean {
	return p.words.length > 0 || p.phrases.length > 0 || p.groups.some((g) => !g.neg && g.alts.some(hasFreeText));
}

let probing: Promise<boolean> | undefined;
let failedAt = 0;
/**
 * Does this server have the search API? One HEAD, memoized: a definite answer (204 or 404) is kept for the page's life; a network
 * failure is not (the visitor may come back online), but is not retried for 30 s.
 */
export function probe(fetcher: typeof fetch = fetch): Promise<boolean> {
	if (probing) return probing;
	if (Date.now() - failedAt < 30_000 && failedAt) return Promise.resolve(false);
	const p = fetcher(api(), { method: "HEAD", credentials: apiCredentials(), headers: apiHeaders() }).then((r) => r.status === 204, () => { failedAt = Date.now(); probing = undefined; return false; });
	return (probing = p);
}
/** For tests, and when the app changes its instance (the memoized probe and the cached answers were the previous one's). */
export function resetServerSearch() { probing = undefined; failedAt = 0; hybridCache.clear(); judgedCache.clear(); }

const hybridCache = new Map<string, Hybrid>();
const judgedCache = new Map<string, Judged>();
const remember = <T>(m: Map<string, T>, k: string, v: T) => { m.delete(k); m.set(k, v); if (m.size > 40) m.delete(m.keys().next().value!); };
/** One answer per query and, in api mode, per list of favourites sent with it (`fav`, only given when the query has `is:fav`: see `usesFav`). */
const key = (q: string, fav?: string[]) => (fav ? `${q.trim()}\n${fav.join(",")}` : q.trim());

export const cachedHybrid = (q: string, fav?: string[]) => hybridCache.get(key(q, fav));
export const cachedJudged = (q: string, fav?: string[]) => judgedCache.get(key(q, fav));

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((ok, no) => {
	if (signal.aborted) return no(new DOMException("aborted", "AbortError"));
	const id = setTimeout(() => { signal.removeEventListener("abort", stop); ok(); }, ms);
	const stop = () => { clearTimeout(id); no(new DOMException("aborted", "AbortError")); };
	signal.addEventListener("abort", stop, { once: true });
});

export class Busy extends Error {}

async function call(q: string, judge: boolean, signal: AbortSignal, fetcher: typeof fetch, fav?: string[]): Promise<Judged> {
	const url = `${api()}?q=${encodeURIComponent(q)}&limit=${SERVER_LIMIT}${judge ? "&judge=1" : ""}${favQuery(fav)}`;
	const r = await fetcher(url, { signal, credentials: apiCredentials(), headers: apiHeaders({ accept: "application/json" }) });
	if (r.status === 429) throw new Busy();
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const b = (await r.json()) as Partial<Judged>;
	return {
		hits: Array.isArray(b.hits) ? b.hits : [], ignored: Array.isArray(b.ignored) ? b.ignored : [],
		judged: b.judged === true, model: typeof b.model === "string" ? b.model : undefined, reason: b.reason,
	};
}

/** The hybrid results (no judge). Cached for the session; rejects on a network or server failure (the caller stays silent). */
export async function hybrid(q: string, signal: AbortSignal, fetcher: typeof fetch = fetch, fav?: string[]): Promise<Hybrid> {
	const hit = cachedHybrid(q, fav);
	if (hit) return hit;
	const { hits, ignored } = await call(q.trim(), false, signal, fetcher, fav);
	const out = { hits, ignored };
	remember(hybridCache, key(q, fav), out);
	return out;
}

/**
 * The judged results. A busy server (429: another judged search is running) gets one new attempt after `RETRY_MS`, then `Busy`
 * is thrown and the caller keeps the plain hybrid display. `unavailable` is a passing state: it is not cached.
 */
export async function judged(q: string, signal: AbortSignal, fetcher: typeof fetch = fetch, retryMs = RETRY_MS, fav?: string[]): Promise<Judged> {
	const hit = cachedJudged(q, fav);
	if (hit) return hit;
	let out: Judged;
	try { out = await call(q.trim(), true, signal, fetcher, fav); }
	catch (e) {
		if (!(e instanceof Busy)) throw e;
		await sleep(retryMs, signal);
		out = await call(q.trim(), true, signal, fetcher, fav);
	}
	if (out.reason !== "unavailable") remember(judgedCache, key(q, fav), out);
	return out;
}

const byId = new WeakMap<Engine, Map<string, number>>();
const indexOf = (e: Engine) => { let m = byId.get(e); if (!m) byId.set(e, (m = new Map(e.docs.map((d, i) => [d.id, i])))); return m; };

export type Row = { doc: SearchDoc; hit: ServerHit };

const isFavOp = (o: Parsed["ops"][number]) => o.key === "is" && o.value === "fav" && !o.neg;
/** A branch of an OR (or of a group) is only `is:fav`: the server, which strips it, cannot find the pages that satisfy the query through it. */
const favBranch = (p: Parsed): boolean =>
	p.groups.some((g) => !g.neg && g.alts.some((a) => (a.ops.some(isFavOp) && isEmpty({ ...a, ops: a.ops.filter((o) => !isFavOp(o)) })) || favBranch(a)));

/**
 * The server's hits as the site's pages, in the server's order. A hit the site's index does not know (the wiki changed since the
 * export) is left out. `is:fav` is the browser's own list, which the server ignores (it strips it, groups included, so its hits are a
 * superset): the hits are then checked against the whole Boolean structure of the query with the site's own matcher (`(a is:fav)`,
 * `a OR is:fav`, `-is:fav`), on the page's metadata and favorites. Only the top-level free words, phrases and exclusions are left to the
 * server (it checked them on its own text); the ones inside a group are checked here, on the site's text, as the local search does.
 * `alpha OR is:fav`: the favorites that satisfy the whole query (the site's own ranking) and that the server did not find by their words
 * follow its hits, without duplicates.
 */
export function rows(e: Engine, p: Parsed, res: Hybrid, isFav: (id: string) => boolean): Row[] {
	const idx = indexOf(e);
	const out = rowsFrom((id) => { const i = idx.get(id); return i === undefined ? undefined : { doc: e.docs[i], hay: e.hay[i] }; }, p, res, isFav);
	if (res.ignored.includes("is:fav") && favBranch(p)) {
		const have = new Set(out.map((r) => r.doc.id));
		for (const r of rank(e, p, isFav)) if (isFav(r.doc.id) && !have.has(r.doc.id)) out.push({ doc: r.doc, hit: { id: r.doc.id, title: r.doc.title, type: r.doc.type, extract: "", match: "filter" } });
	}
	return out;
}

/**
 * The part of `rows` that only needs to find a page by its id: `find` gives the doc and, when it has the text, its folded text (`hay`; without it the
 * matcher reads title, description and tags). Api mode has cards, no text.
 * A server that evaluated `is:fav` (the favourites were sent: `fav=`) says nothing in `ignored` and its hits are the answer. One that left it out (the list was too long to
 * send, `sendable`) has its hits checked here against the whole Boolean structure of the query, with the site's own matcher on the page's metadata, the words inside a
 * group being checked on title, description and tags (the cards have no text).
 */
export function rowsFrom(find: (id: string) => { doc: SearchDoc; hay?: string } | undefined, p: Parsed, res: Hybrid, isFav: (id: string) => boolean): Row[] {
	const fav = res.ignored.includes("is:fav") ? { ...p, words: [], phrases: [], exclude: [] } : undefined;
	const out: Row[] = [];
	for (const hit of res.hits) {
		const f = find(hit.id);
		if (!f) continue;
		if (fav && !matches(f.doc, fav, isFav, f.hay)) continue;
		out.push({ doc: f.doc, hit });
	}
	return out;
}

/** The query has an `is:fav` anywhere (negated or in a group): only then does a search carry the favourites (`sendable`), and its cached answer depends on them. */
export const usesFav = (p: Parsed): boolean => p.ops.some((o) => o.key === "is" && o.value === "fav") || p.groups.some((g) => g.alts.some(usesFav));

/**
 * Api mode: the counters of the page. With the favourites sent, `facets` is the whole answer (`flags.fav` included). Without them (too many to send) it counted the query
 * without `is:fav`: when the server left it out (`ignored`) the rows shown are the answer and the counters are computed over them, as the local engine's.
 */
export const apiCounters = (a: ApiFacets, shown: SearchDoc[], isFav: (id: string) => boolean): Facets => (a.ignored ? facetsOf(shown, isFav) : a.facets);

/**
 * Api mode, favourites too many to send (`sendable` undefined): a query that is `is:fav` and operators only (no free word, phrase, exclusion or group) is answered here,
 * the favourites' cards (`pages?ids=`) filtered by the site's matcher and sorted by title, as the local engine listed it.
 * ponytail: only this case; `alpha is:fav` stays the server's hits filtered here (`rowsFrom`). Upgrade path: a POST body for `/api/search`, so the list need not fit a URL.
 */
export const favOnly = (p: Parsed): boolean => wantsFav(p) && !p.words.length && !p.phrases.length && !p.exclude.length && !p.groups.length;
export function favRows(cards: SearchDoc[], p: Parsed, isFav: (id: string) => boolean): Row[] {
	return cards.filter((d) => matches(d, p, isFav)).sort((a, b) => a.title.localeCompare(b.title))
		.map((doc) => ({ doc, hit: { id: doc.id, title: doc.title, type: doc.type, extract: "", match: "filter" as const } }));
}

/** Api mode: does the server have something to search for? Not an empty query. */
export const serverAsks = (p: Parsed): boolean => !isEmpty(p);

/** The judge's three sections of the rows: retained, related, and the rest (judged below the bars, or not judged) in the hybrid order. */
export function sections(rs: Row[]): { retained: Row[]; related: Row[]; other: Row[] } {
	return {
		retained: rs.filter((r) => r.hit.group === "retained"),
		related: rs.filter((r) => r.hit.group === "related"),
		other: rs.filter((r) => r.hit.group !== "retained" && r.hit.group !== "related"),
	};
}

/** Only for the palette: the pages the meaning found that the words did not (never the ones already shown). */
export const semanticOnly = (rs: Row[], shown: Set<string>, max = 3): Row[] => rs.filter((r) => r.hit.match === "semantic" && !shown.has(r.doc.id)).slice(0, max);

