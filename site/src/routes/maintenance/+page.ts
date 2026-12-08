import { siteSource } from "#lib/data/source.js";

export const load = async ({ fetch }) => ({ upkeep: await siteSource().maintenance(fetch) });
