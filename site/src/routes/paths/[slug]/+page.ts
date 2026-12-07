import { error } from "@sveltejs/kit";
import { siteSource } from "#lib/data/source.js";

export const load = async ({ params, fetch }) => {
	const path = await siteSource().path(params.slug.replace(/\/$/, ""), fetch);
	if (!path) error(404, "Path not found");
	return { path };
};
