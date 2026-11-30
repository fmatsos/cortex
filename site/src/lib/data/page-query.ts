/** Parts of a page that the wiki route reads: all of them, `md` included (Copy the Markdown, journey export). About 8 KB more per page than the default of `pages/<id>`. */
export const PAGE_INCLUDE = "html,md,toc,notes,sources,backlinks,related";
/**
 * `pages/<id>` of `/api/site` (the API decodes the whole tail, slashes kept). `encodeURI`, not `encodeURIComponent` per segment: the prerender saves a
 * mirror file at the path decoded with `decodeURI`, which leaves `%2B` and `%26` in a file name, so a page `c++ & x` would be `c%2B%2B %26 x.json` on
 * disk and never found by a host that decodes the request. Only `?` and `#` must stay encoded to be part of the path.
 */
export const pageEndpoint = (id: string): string => `/api/site/pages/${encodeURI(id).replace(/[?#]/g, encodeURIComponent)}`;
