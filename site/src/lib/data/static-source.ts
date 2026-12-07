import { resolve } from "$app/paths";
import { pageEndpoint, siteEndpoint } from "./page-query.js";
import { changesOf, homeOf, logOf, maintenanceOf, pathOf, pathsOf, reviewOf, tagsOf } from "./shapes.js";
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
};
