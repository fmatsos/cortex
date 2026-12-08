import { siteSource } from "#lib/data/source.js";

export const load = async ({ fetch }) => ({ changes: await siteSource().changes(fetch) });
