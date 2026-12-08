import { SvelteMap } from "svelte/reactivity";
import { siteSource } from "./data/source.js";
import type { SearchDoc } from "./types.js";

// The pages the interface knows by id (the favourites, an answer's pages, the hits of a search): fetched once per session, read reactively.
// Static: the search index's docs (siteSource().cards); api: `pages?ids=`, 200 a request.
const known = new SvelteMap<string, SearchDoc>();

/** The pages with these ids (in `ids` order, the ones the wiki lacks left out); only the ids not known yet are asked for. Rejects when the source does. */
export async function cardsOf(ids: readonly string[]): Promise<SearchDoc[]> {
	const need = [...new Set(ids)].filter((id) => !known.has(id));
	if (need.length) for (const d of await siteSource().cards(need, fetch)) known.set(d.id, d);
	return ids.flatMap((id) => known.get(id) ?? []);
}

/** A page already fetched by `cardsOf`. */
export const cardOf = (id: string): SearchDoc | undefined => known.get(id);
