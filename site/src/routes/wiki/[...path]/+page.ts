import { error } from "@sveltejs/kit";
import { siteSource } from "#lib/data/source.js";

export const load = async ({ params, fetch }) => {
	const found = await siteSource().page(params.path.replace(/\/$/, ""), fetch);
	if (!found) error(404, "Page not found");
	return found; // the page, and the sources that each related page shares with it: the "shared source" reason says which ones
};
