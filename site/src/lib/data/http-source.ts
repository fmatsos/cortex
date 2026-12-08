import { apiHeaders } from "#lib/app-auth.js";
import { apiCredentials } from "#lib/server-url.js";
import { spaceApi } from "#lib/space.js";
import { PAGE_INCLUDE, cardsVia, drain, graphVia, pagesText, drainMaintenance, pageEndpoint, siteEndpoint, favQuery, WHOLE, type Get } from "./page-query.js";
import { changesOf, facetsBody, HOME_LOG, homeOf, logOf, maintenanceOf, pathOf, pathsOf, reviewOf, suggestBody, tagsOf } from "./shapes.js";
import type { Fetch, SiteSource } from "./source.js";

/** The live API of `cortex serve`: `spaceApi` adds the space (`/s/<name>`) and, in the app, the instance; Bearer in the app, the cookie on the web. */
const getter = (f: Fetch): Get => async (path) => {
	const res = await f(spaceApi(siteEndpoint(path)), { credentials: apiCredentials(), headers: apiHeaders() });
	return { status: res.status, body: await res.json().catch(() => ({})) };
};

const asked = async (get: Get, what: string, q: string, fav?: string[]) => {
	const { status, body } = await get(`${what}?q=${encodeURIComponent(q)}${favQuery(fav)}`);
	if (status !== 200) throw new Error(`site api ${what} ${status}`);
	return body;
};

export const httpSource: SiteSource = {
	async page(id, f) {
		const res = await f(spaceApi(`${pageEndpoint(id)}?include=${PAGE_INCLUDE}`), { credentials: apiCredentials(), headers: apiHeaders() });
		if (res.status === 404) return undefined;
		if (!res.ok) throw new Error(`site api ${res.status}`);
		const { page, shared } = await res.json();
		return { page, shared };
	},
	async tags(f) { return tagsOf(await drain(getter(f), WHOLE.tags)); },
	async log(f) { return logOf(await drain(getter(f), WHOLE.log)); },
	async changes(f) { return changesOf(await drain(getter(f), WHOLE.changes)); },
	async review(f) { return reviewOf(await drain(getter(f), WHOLE.review)); },
	async maintenance(f) { return maintenanceOf(await drainMaintenance(getter(f))); },
	async paths(f) { return pathsOf(await drain(getter(f), "paths")); },
	async path(slug, f) {
		const { status, body } = await getter(f)(`paths/${slug}`);
		if (status === 404) return undefined;
		if (status !== 200) throw new Error(`site api ${status}`);
		return pathOf(body);
	},
	async home(f) {
		const get = getter(f), [home, log] = await Promise.all([get("home"), get(`log?limit=${HOME_LOG}`)]);
		for (const [name, a] of [["home", home], ["log", log]] as const) if (a.status !== 200) throw new Error(`site api ${name} ${a.status}`);
		return homeOf(home.body, log.body);
	},
	pages: (ids, f) => pagesText(getter(f), ids),
	// ponytail: one `graph/area` over the whole frame, so at most 2 000 nodes (the highest-degree ones) and the links among them. Upgrade path: viewport
	// streaming per continent (step 4c); continents are repacked with other shifts, so a screen rectangle is not one rectangle of the export frame: ask per continent.
	graph: (f) => graphVia(getter(f)),
	cards: (ids, f) => cardsVia(getter(f), ids),
	async meta(f) {
		const { status, body } = await getter(f)("meta");
		return status === 200 && typeof body.locale === "string" ? body : undefined;
	},
	async facets(q, f, fav) { return facetsBody(await asked(getter(f), "facets", q, fav)); },
	async suggest(q, f, fav) { return suggestBody(await asked(getter(f), "suggest", q, fav)); },
};
