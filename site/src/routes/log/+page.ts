import { siteSource } from "#lib/data/source.js";

export const load = async ({ fetch }) => ({ entries: await siteSource().log(fetch) });
