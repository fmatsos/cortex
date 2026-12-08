import type { GraphData, SearchDoc } from "#lib/types.js";
import { docOf, pageText, type PagesResult } from "./shapes.js";

/** Parts of a page that the wiki route reads: all of them, `md` included (Copy the Markdown, journey export). About 8 KB more per page than the default of `pages/<id>`. */
export const PAGE_INCLUDE = "html,md,toc,notes,sources,backlinks,related";
/**
 * `pages/<id>` of `/api/site` (the API decodes the whole tail, slashes kept). `encodeURI`, not `encodeURIComponent` per segment: the prerender saves a
 * mirror file at the path decoded with `decodeURI`, which leaves `%2B` and `%26` in a file name, so a page `c++ & x` would be `c%2B%2B %26 x.json` on
 * disk and never found by a host that decodes the request. Only `?` and `#` must stay encoded to be part of the path.
 */
export const pageEndpoint = (id: string): string => `/api/site/pages/${encodeURI(id).replace(/[?#]/g, encodeURIComponent)}`;

/** `/api/site/<path>[?query]` for a path that carries no page id (a slug, `tags`, ...): the path part is encoded as `pageEndpoint` does, the query is left as written. */
export const siteEndpoint = (path: string): string => {
	const at = path.indexOf("?"), tail = at < 0 ? path : path.slice(0, at);
	return `/api/site/${encodeURI(tail).replace(/[?#]/g, encodeURIComponent)}${at < 0 ? "" : path.slice(at)}`;
};

/** One answer of the API, whatever carried it: a `fetch` (api mode) or the handler itself (the build's mirror). */
export type Answer = { status: number; body: Record<string, any> };
export type Get = (pathAndQuery: string) => Promise<Answer>;

/**
 * The static mirror holds the whole list, as these routes shipped it before the API (the browser filters and sorts them): `limit` is the maximum
 * of each endpoint (`SITE_LIMITS` of src/site-api.ts), so a list of a normal wiki is one request, more are drained by their cursor.
 */
export const WHOLE = { tags: "tags?limit=1000", log: "log?limit=200", changes: "changes?limit=300", review: "review?limit=500", maintenance: "maintenance?limit=200" } as const;

const ok = ({ status, body }: Answer, what: string) => { if (status !== 200) throw new Error(`${what} ${status} ${String(body.code ?? "")}`.trim()); return body; };

const withCursor = (path: string, cursor: string | null | undefined) => (cursor ? `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : path);

/** Every page of a list endpoint in one body: `items` concatenated, `next` null, the rest (`total`, `kinds`, `enabled`) from the first page. A build that changes mid-way (409) restarts it once. */
export async function drain(get: Get, path: string, start?: string | null, retry = true): Promise<Record<string, any>> {
	const answers = async () => {
		const items: unknown[] = [];
		let body: Record<string, any> | undefined;
		for (let next: string | null | undefined = start; ; ) {
			const answer = await get(withCursor(path, next));
			if (answer.status === 409) return undefined;
			const page = ok(answer, `site api ${path}`);
			body ??= page;
			items.push(...page.items);
			if (!(next = page.next)) return { ...body, items, ...("next" in body && { next: null }) }; // `changes` has no cursor
		}
	};
	const whole = await answers();
	if (whole) return whole;
	if (!retry) throw new Error(`site api ${path} 409 stale_cursor`);
	return drain(get, path, start, false);
}

/** `maintenance`: the first page of each list comes with the summary, the rest of a list is at `maintenance/<list>` (a `cursor` on the bare route is a 400). */
export async function drainMaintenance(get: Get): Promise<Record<string, any>> {
	const body = { ...ok(await get(WHOLE.maintenance), `site api ${WHOLE.maintenance}`) };
	for (const list of ["orphans", "broken", "stale"]) {
		const first = body[list] as { items: unknown[]; next: string | null };
		if (!first.next) continue;
		const rest = await drain(get, `maintenance/${list}?limit=200`, first.next);
		body[list] = { ...first, items: [...first.items, ...rest.items], next: null };
	}
	return body;
}

const WITH_BODY = 20; // `pages?ids=` with `include=md`: at most 20 ids (SITE_LIMITS.ids.withBody of src/site-api.ts)

/**
 * The Markdown of pages through `pages?ids=&include=md`, 20 ids per request. An id the API names in `missing` is not in the wiki; one whose request failed
 * (the network, a status) or that is in neither list could not be read. The ids are joined by commas, as the API reads them: an id with a comma is cut in two.
 */
export async function pagesText(get: Get, ids: readonly string[]): Promise<PagesResult> {
	const out: PagesResult = { found: [], missing: [], failed: [] }, all = [...new Set(ids)];
	for (let i = 0; i < all.length; i += WITH_BODY) {
		const chunk = all.slice(i, i + WITH_BODY);
		const answer = await get(`pages?ids=${chunk.map(encodeURIComponent).join(",")}&include=md`).catch(() => undefined);
		if (answer?.status !== 200) { out.failed.push(...chunk); continue; }
		const items = new Map((answer.body.items as { id: string }[]).map((p) => [p.id, pageText(p)])), gone = new Set(answer.body.missing as string[]);
		for (const id of chunk) {
			const p = items.get(id);
			if (p) out.found.push(p); else if (!items.has(id) && gone.has(id)) out.missing.push(id); else out.failed.push(id);
		}
	}
	return out;
}

const CARDS = 200; // `pages?ids=` without `include`: at most 200 ids (SITE_LIMITS.ids.max of src/site-api.ts)

/** The cards of pages through `pages?ids=`, 200 ids per request, as the search side's docs (no text), in the order of `ids`; a page the wiki does not have is left out. Throws on a non-200. */
export async function cardsVia(get: Get, ids: readonly string[]): Promise<SearchDoc[]> {
	const all = [...new Set(ids)], by = new Map<string, SearchDoc>();
	for (let i = 0; i < all.length; i += CARDS) {
		const body = ok(await get(`pages?ids=${all.slice(i, i + CARDS).map(encodeURIComponent).join(",")}`), "site api pages");
		for (const c of body.items as Record<string, any>[]) by.set(c.id, docOf(c));
	}
	return all.flatMap((id) => by.get(id) ?? []);
}

const FAV_MAX = 500; // `fav=` of the search endpoints: at most 500 ids (SITE_LIMITS.fav.max of src/site-api.ts)
const FAV_CHARS = 6000; // and a URL the server's header limit (16 KB) takes with room to spare: that is the practical ceiling, about 200 favourites
/**
 * Api mode: the favourites to send with a search, facets or suggest request (`favQuery`), or undefined when there are too many for a URL.
 * ponytail: above that nothing is sent, the server then leaves `is:fav` out (`ignored`) and the browser filters the hits it got: `is:fav` alone lists nothing, `alpha is:fav`
 * is `alpha`'s first 50 hits that are favourites. Upgrade path: a POST body for `/api/search`.
 */
export const sendable = (ids: readonly string[]): string[] | undefined => (ids.length <= FAV_MAX && ids.map(encodeURIComponent).join(",").length <= FAV_CHARS ? [...ids] : undefined);
/** `&fav=a,b` (an empty list too: nothing is a favourite), or nothing when `fav` is undefined. */
export const favQuery = (fav: readonly string[] | undefined): string => (fav ? `&fav=${fav.map(encodeURIComponent).join(",")}` : "");

const AREA_MAX = 2000; // SITE_LIMITS.area.max of src/site-api.ts

/**
 * The `GraphData` of `graph.json` from the live API: `graph/overview` and one `graph/area` over its frame, the highest-degree nodes first.
 * A node whose community the overview left out (beyond its 300 largest) gets a community row of its own, made from its nodes and the continent of its
 * cell, so `createGraph` shifts it with its continent instead of leaving it behind; the row has no representatives and takes its id as label.
 * `truncated`: the area held more than the 2 000 it is allowed to return.
 */
export async function graphVia(get: Get): Promise<{ data: GraphData; truncated: boolean }> {
	const ov = ok(await get("graph/overview"), "site api graph/overview"), f = ov.frame;
	const area = ok(await get(`graph/area?x0=${f.x0}&y0=${f.y0}&x1=${f.x1}&y1=${f.y1}&limit=${AREA_MAX}&include=description,tags`), "site api graph/area");
	const cells = new Map<string, { id: string; points: number[] }[]>(), continentOf = new Map<string, string>();
	for (const c of area.cells as { id: string; continent: string; points: number[] }[]) (cells.get(c.continent) ?? cells.set(c.continent, []).get(c.continent)!).push({ id: c.id, points: c.points });
	for (const c of area.cells as { id: string; continent: string }[]) continentOf.set(c.id, c.continent);
	const communities = [...ov.communities as GraphData["communities"]], known = new Set(communities.map((c) => c.id)), left = new Map<string, GraphData["nodes"]>();
	for (const n of area.nodes as GraphData["nodes"]) if (!known.has(n.community)) (left.get(n.community) ?? left.set(n.community, []).get(n.community)!).push(n);
	for (const [id, nodes] of left) {
		const mean = (k: "x" | "y") => nodes.reduce((sum, n) => sum + n[k], 0) / nodes.length;
		communities.push({ id, label: id, size: nodes.length, representatives: [], x: mean("x"), y: mean("y"), continent: continentOf.get(nodes[0]!.id) ?? "", color: 0 });
	}
	return { data: { nodes: area.nodes, links: area.links, communities, continents: (ov.continents as GraphData["continents"]).map((c) => ({ ...c, cells: cells.get(c.id) ?? [] })) }, truncated: area.truncated === true };
}
