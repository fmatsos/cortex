import { safeBack, searchQuery, type SearchContext } from "./search-context";

/**
 * Where "Back to the search" leads from a page reached from a search: the address the page was given (`back=`, checked: a path of this server),
 * else the search page itself, with the last validated query and its scope when the visitor searched in this visit. `searchPage` is the search
 * page's address (`toRoute("/search")`); no SvelteKit here, so that bun test can check it.
 */
export function returnHref(o: { back?: string | null; searchPage: string; q?: string; context?: SearchContext }): string {
	return safeBack(o.back) ?? `${o.searchPage}${searchQuery(o.q?.trim() ?? "", o.context)}`;
}
