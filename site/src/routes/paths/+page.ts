import { siteSource } from "#lib/data/source.js";

export const load = async ({ fetch }) => ({ paths: await siteSource().paths(fetch) });
