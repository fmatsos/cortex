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
