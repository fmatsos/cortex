import { error, json } from "@sveltejs/kit";
import { PAGE_INCLUDE, pageEndpoint } from "#lib/data/page-query.js";
import { siteApiAt } from "#lib/server/site-api.js";

// The static mirror of `GET /api/site/pages/<id>` (docs/SITE-API.md, section 4). Only `GET`: no `entries` and no `prerender`, it is saved
// for exactly the pages that fetch it (and not at all in api mode, where they are not prerendered). The `.json` suffix keeps a page id that
// is the prefix of another from clashing with its folder.
export const GET = ({ params }) => {
	const { status, body } = siteApiAt(`${pageEndpoint(params.id)}?include=${PAGE_INCLUDE}`);
	if (status !== 200) error(status, String(body.error));
	// without `build`, the hash of the whole site.db: it would change every mirror file, and every page that inlines it, at each export
	const { build: _, ...same } = body;
	return json(same);
};
