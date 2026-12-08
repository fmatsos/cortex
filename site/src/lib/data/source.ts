import type { Change } from "#lib/changes.js";
import type { MaintenanceData, PathData } from "#lib/paths.js";
import type { ReviewItem } from "#lib/review-queue.js";
import type { GraphData, LogEntryData, PageData, SearchDoc } from "#lib/types.js";
import type { RuntimeMeta } from "../runtime-meta.js";
import { httpSource } from "./http-source.js";
import type { ApiFacets, ApiSuggest, HomeData, PagesResult, PathSummary, TagCount } from "./shapes.js";
import { staticSource } from "./static-source.js";

/** What the wiki route shows of one page: the page, and for each related page the titles of the sources it shares with this one. */
export type PageResult = { page: PageData; shared: Record<string, string[]> };
export type Fetch = typeof fetch;

/**
 * Where the routes read their data (docs/SITE-API.md, section 4): one method per endpoint of `/api/site`, no server code, so a route runs
 * the same in the browser, in the app and during the prerender. `undefined`: not found.
 */
export interface SiteSource {
	page(id: string, f: Fetch): Promise<PageResult | undefined>;
	// The list routes show their list whole (they filter and sort it in the browser): in api mode every page of the cursor is read, in static mode the mirror holds them all.
	tags(f: Fetch): Promise<TagCount[]>;
	log(f: Fetch): Promise<LogEntryData[]>;
	changes(f: Fetch): Promise<Change[]>;
	review(f: Fetch): Promise<{ enabled: boolean; items: ReviewItem[] }>;
	maintenance(f: Fetch): Promise<MaintenanceData>;
	paths(f: Fetch): Promise<PathSummary[]>;
	path(slug: string, f: Fetch): Promise<PathData | undefined>;
	/** The home (`home` and the 12 latest `log` entries); its `seed` is also what the search route starts from. */
	home(f: Fetch): Promise<HomeData>;
	/** The text of pages (`pages?ids=&include=md`): `missing` are not in the wiki, `failed` could not be read (the network). */
	pages(ids: readonly string[], f: Fetch): Promise<PagesResult>;
	/** The whole graph, as `graph.json` has it; `truncated`: the API held more pages than it gives (the highest-degree ones are in). */
	graph(f: Fetch): Promise<{ data: GraphData; truncated: boolean }>;
	/** The pages with these ids as the search side reads them (id order; a page the wiki lacks is left out). Api: `pages?ids=`; static: the search index's docs. */
	cards(ids: readonly string[], f: Fetch): Promise<SearchDoc[]>;
	/** Api mode only (a static host has neither): the counters of a query (`facets?q=`) and the completions of its last word (`suggest?q=`). */
	/** Api mode only: `meta`, what replaces the build-time defines in the app bundle (runtime-meta.ts); `undefined` when the answer is not the API's. */
	meta(f: Fetch): Promise<RuntimeMeta | undefined>;
	/** `fav`: the visitor's favourites (`sendable`), so that the server evaluates `is:fav` and counts `flags.fav`. */
	facets(q: string, f: Fetch, fav?: string[]): Promise<ApiFacets>;
	suggest(q: string, f: Fetch, fav?: string[]): Promise<ApiSuggest>;
}

declare const __SITE_MODE__: "static" | "api" | undefined; // `cortex export --data static|api` (vite.config.ts); undefined outside a build
/** The site reads the live API (`cortex export --data api`): no `search-index.json`, search through `/api/search`, `facets` and `suggest`. */
export const API = typeof __SITE_MODE__ !== "undefined" && __SITE_MODE__ === "api";
export const siteSource = (): SiteSource => (API ? httpSource : staticSource);
