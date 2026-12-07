import { siteSource } from "#lib/data/source.js";

/**
 * Home page in the manner of an encyclopedia's front page, bounded whatever the size of the wiki: search first, then featured pages, « did you know »,
 * the latest log briefs, the most linked pages and the tags (`home` of the API). The daily picks are done in the browser (the prerendered page stays the
 * same from one export to the next, the picks change every day without a rebuild).
 */
export const load = async ({ fetch }) => siteSource().home(fetch);
