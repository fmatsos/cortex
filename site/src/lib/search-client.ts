import { resolve } from "$app/paths";
import { API } from "./data/source";
import { createEngine, type Engine } from "./search-engine";
import type { SearchIndex } from "./types";

export * from "./search-engine";

let engine: Promise<Engine> | undefined;

/** Loads the index precomputed at export (only once, kept in memory). A failure is not memoized: one can retry. */
export const loadEngine = () =>
	(engine ??= (async () => {
		// api mode has no search-index.json: the search is the server's (facets, suggest, /api/search), nothing may ask for the file
		if (API) throw new Error("no local search index in api mode");
		const [{ default: Fuse }, idx] = await Promise.all([
			import("fuse.js"),
			fetch(resolve("/search-index.json")).then((r) => {
				if (!r.ok) throw new Error(`index de recherche : HTTP ${r.status}`);
				return r.json() as Promise<SearchIndex>;
			}),
		]);
		return createEngine(idx, Fuse);
	})().catch((e) => { engine = undefined; throw e; }));
