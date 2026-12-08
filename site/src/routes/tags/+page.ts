import { siteSource } from "#lib/data/source.js";

export const load = async ({ fetch }) => ({ tags: await siteSource().tags(fetch) });
