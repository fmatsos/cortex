import { appLocked } from "#lib/app-space.js";
import { homeOf } from "#lib/data/shapes.js";
import { siteSource } from "#lib/data/source.js";

/**
 * Home page in the manner of an encyclopedia's front page, bounded whatever the size of the wiki: search first, then featured pages, « did you know »,
 * the latest log briefs, the most linked pages and the tags (`home` of the API). The daily picks are done in the browser (the prerendered page stays the
 * same from one export to the next, the picks change every day without a rebuild).
 */
export const load = async ({ fetch }) => {
	// the app on a multi-space instance, signed out (or a member of none): nothing to read, the home asks to sign in instead of failing (app-space.ts)
	if (appLocked()) return { locked: true as const, ...(await emptyHome()) };
	return { locked: false as const, ...(await siteSource().home(fetch)) };
};
const emptyHome = async () => homeOf({ day: 0, seed: { total: 0, nbTags: 0, types: [], tags: [], examples: [] }, featured: [], facts: [], content: [], recent: [], people: [], hubs: [] }, { items: [] });
