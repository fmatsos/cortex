import { siteSource } from "#lib/data/source.js";

export const load = async ({ fetch }) => (await siteSource().review(fetch));
