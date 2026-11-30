import { resolve } from "$app/paths";
import { pageEndpoint } from "./page-query.js";
import type { SiteSource } from "./source.js";

/** The static mirror of the API: the very JSON of the live endpoints, saved by the `+server.ts` routes of `routes/api/site/` at build time (`.json` suffix, see there). */
export const staticSource: SiteSource = {
	async page(id, f) {
		const res = await f(resolve(`${pageEndpoint(id)}.json` as "/"));
		if (res.status === 404) return undefined;
		if (!res.ok) throw new Error(`site mirror ${res.status}`);
		const { page, shared } = await res.json();
		return { page, shared };
	},
};
