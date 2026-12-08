import { dataFile } from "#lib/server/data.js";

declare const __SITE_MODE__: "static" | "api";
// api mode: no local search index (the search is the server's: `/api/search`, `facets`, `suggest`), so no file for the offline manifest to list or "Download the whole wiki" to fetch
export const prerender = __SITE_MODE__ !== "api";
export const GET = () => new Response(dataFile("search-index.json"), { headers: { "content-type": "application/json" } });
