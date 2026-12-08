import type { Change } from "../changes.js";
import type { MaintenanceData, PathData } from "../paths.js";
import type { ReviewItem } from "../review-queue.js";
import type { Key } from "../i18n/index.js";
import type { LogEntryData, SearchDoc } from "../types.js";
import type { Facets, FilterSuggestion } from "../search-engine.js";
import { withIds } from "../log-view.js";
import { briefs } from "../news.js";
import { logSearch } from "./log-search.js";

// What the list routes read, from the body of the endpoint (the live one or the mirror: the same shape, the lists whole). One mapping for both sources.
export type TagCount = { tag: string; slug: string; count: number };
export type PathSummary = { slug: string; title: string; goal: string; steps: number };
type Body = Record<string, any>;

export const tagsOf = (b: Body): TagCount[] => b.items;
export const logOf = (b: Body): LogEntryData[] => b.items.map((e: Omit<LogEntryData, "search">) => ({ ...e, search: logSearch(e) }));
export const changesOf = (b: Body): Change[] => b.items;
export const reviewOf = (b: Body): { enabled: boolean; items: ReviewItem[] } => ({ enabled: b.enabled, items: b.items });
export const maintenanceOf = (b: Body): MaintenanceData => ({ orphans: b.orphans.items, broken: b.broken.items, stale: b.stale.items, raw: b.raw, staleDays: b.staleDays, review: b.review });
export const pathsOf = (b: Body): PathSummary[] => b.items.map((p: Body) => ({ slug: p.slug, title: p.title, goal: p.goal, steps: p.stepCount }));
export const pathOf = (b: Body): PathData => b.path;

/** The home's cards as the page reads them: `links` is the degree (the API's name for it). */
type HomeCard = { id: string; type: string; title: string; description: string; tags: string[]; links: number };
const homeCard = (c: Body): HomeCard => ({ id: c.id, type: c.type, title: c.title, description: c.description, tags: c.tags, links: c.degree });
export type HomeData = ReturnType<typeof homeOf>;
const NEWS = 3; // briefs on the home page
export const HOME_LOG = 12; // entries read for them: a brief takes one, a merged add + ingest pair two, so NEWS briefs need at most 2 * NEWS
/** `home` plus the latest entries of `log?limit=12`. */
export const homeOf = (b: Body, recentLog: Body) => ({
	day: b.day as number,
	seed: b.seed as { total: number; nbTags: number; types: { type: string; count: number }[]; tags: TagCount[]; examples: { q: string; hint: Key }[] },
	featured: b.featured.map(homeCard),
	facts: b.facts as { id: string; title: string; description: string }[],
	// identifiers before any grouping (same anchors as /log), then a source added and compiled the same day is one brief
	news: briefs(withIds(logOf(recentLog)), NEWS),
	content: b.content as string[],
	recent: b.recent.map((c: Body) => ({ ...homeCard(c), at: c.at as string })),
	people: b.people.map(homeCard),
	hubs: b.hubs.map(homeCard),
});

/** What the journey export reads of a page: its card and its Markdown. */
export type PageText = { id: string; title: string; type: string; description: string; md: string };
export const pageText = (p: Body): PageText | undefined => typeof p.md === "string" ? { id: p.id, title: p.title, type: p.type, description: p.description, md: p.md } : undefined;

/** `missing`: not in the wiki; `failed`: could not be read (the network). */
export type PagesResult = { found: PageText[]; missing: string[]; failed: string[] };

/** A card of the API as the search side reads a page (no text: `text` is empty, the server did the searching). */
export const docOf = (c: Body): SearchDoc => ({ id: c.id, title: c.title, description: c.description, type: c.type, tags: c.tags, status: c.status, verified: !!c.verified, needsReview: !!c.needsReview, partial: !!c.partial, text: "" });

/** `facets` as the page's counters: `flags.fav` is the browser's (the server does not know the favourites), the page fills it. `ignored`: the server left an operator out (`is:fav`). */
export type ApiFacets = { facets: Facets; ignored: boolean; tagsTotal: number };
export const facetsBody = (b: Body): ApiFacets => ({
	facets: { total: b.total, type: b.type, status: b.status, flags: { fav: 0, ...b.flags }, tags: b.tags },
	ignored: Array.isArray(b.ignored) && b.ignored.length > 0, tagsTotal: b.tagsTotal,
});

/** `suggest`: the filters as the palette offers them, the vocabulary terms completing the last word (a server before v0.28.0 has none), and the titles as cards (the palette shows type and title; the page cards are fetched by the caller). */
export type ApiSuggest = { filters: FilterSuggestion[]; terms: string[]; titles: { id: string; title: string; type: string }[] };
export const suggestBody = (b: Body): ApiSuggest => ({ filters: b.filters, terms: b.terms ?? [], titles: b.titles });
