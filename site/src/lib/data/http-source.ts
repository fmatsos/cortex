import { apiHeaders } from "#lib/app-auth.js";
import { apiCredentials } from "#lib/server-url.js";
import { spaceApi } from "#lib/space.js";
import { PAGE_INCLUDE, pageEndpoint } from "./page-query.js";
import type { SiteSource } from "./source.js";

/** The live API of `cortex serve`: `spaceApi` adds the space (`/s/<name>`) and, in the app, the instance; Bearer in the app, the cookie on the web. */
export const httpSource: SiteSource = {
	async page(id, f) {
		const res = await f(spaceApi(`${pageEndpoint(id)}?include=${PAGE_INCLUDE}`), { credentials: apiCredentials(), headers: apiHeaders() });
		if (res.status === 404) return undefined;
		if (!res.ok) throw new Error(`site api ${res.status}`);
		const { page, shared } = await res.json();
		return { page, shared };
	},
};
