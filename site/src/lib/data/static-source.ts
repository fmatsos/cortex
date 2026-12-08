import { resolve } from "$app/paths";
import { loadEngine } from "#lib/search-client.js";
import { pageEndpoint, siteEndpoint } from "./page-query.js";
import { changesOf, homeOf, logOf, maintenanceOf, pageText, pathOf, pathsOf, reviewOf, tagsOf } from "./shapes.js";
import type { PagesResult } from "./shapes.js";
import type { Fetch, SiteSource } from "./source.js";

/** The static mirror of the API: the very JSON of the live endpoints, saved by the `+server.ts` routes of `routes/api/site/` at build time (`.json` suffix, see there). */
const mirror = async (f: Fetch, endpoint: string) => {
	const res = await f(resolve(`${endpoint}.json` as "/"));
	if (res.status === 404) return undefined;
	if (!res.ok) throw new Error(`site mirror ${res.status}`);
	return res.json();
};
const whole = async (f: Fetch, name: string) => (await mirror(f, siteEndpoint(name))) ?? Promise.reject(new Error(`site mirror ${name} 404`));

export const staticSource: SiteSource = {
	async page(id, f) {
		const found = await mirror(f, pageEndpoint(id));
		return found && { page: found.page, shared: found.shared };
	},
	async tags(f) { return tagsOf(await whole(f, "tags")); },
	async log(f) { return logOf(await whole(f, "log")); },
	async changes(f) { return changesOf(await whole(f, "changes")); },
	async review(f) { return reviewOf(await whole(f, "review")); },
	async maintenance(f) { return maintenanceOf(await whole(f, "maintenance")); },
	async paths(f) { return pathsOf(await whole(f, "paths")); },
	async path(slug, f) {
		const found = await mirror(f, siteEndpoint(`paths/${slug}`));
		return found && pathOf(found);
	},
	// `home.json` carries the 12 latest log entries too (a static host has no `log?limit=12`, see `mirrorJson`)
	async home(f) {
		const home = await whole(f, "home");
		return homeOf(home, home.log);
	},
	// No live `pages?ids=` in a static export: the mirror file of each page (the same `pages/<id>.json` the wiki route reads, `md` included), a few at a time.
	async pages(ids, f) {
		const out: PagesResult = { found: [], missing: [], failed: [] }, all = [...new Set(ids)];
		for (let i = 0; i < all.length; i += 6) {
			await Promise.all(all.slice(i, i + 6).map(async (id) => {
				try {
					const found = await mirror(f, pageEndpoint(id)), p = found && pageText(found.page);
					if (!found) out.missing.push(id); else if (p) out.found.push(p); else out.failed.push(id);
				} catch { out.failed.push(id); }
			}));
		}
		return out;
	},
	// `graph.json`, the whole graph written by the export (no API in a static host)
	async graph(f) {
		const res = await f(resolve("/graph.json"));
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return { data: await res.json(), truncated: false };
	},
	// The search index's docs, which the static site loads anyway (the local search): no live `pages?ids=` in a static export.
	async cards(ids, f) {
		const want = new Set(ids), by = new Map((await loadEngine()).docs.filter((d) => want.has(d.id)).map((d) => [d.id, d]));
		return [...new Set(ids)].flatMap((id) => by.get(id) ?? []);
	},
	// no `/api/` on a static host: the local engine answers (search-engine.ts)
	meta: () => Promise.reject(new Error("meta: api mode only")),
	facets: () => Promise.reject(new Error("facets: api mode only")),
	suggest: () => Promise.reject(new Error("suggest: api mode only")),
};
