// No `load` here: the data comes from the universal load of +page.ts. Server code stays in this file: the pages to prerender, from the data of the build.
import { site } from "#lib/server/data.js";

declare const __SITE_MODE__: "static" | "api";
export const entries = () => site().pages.map((p) => ({ path: p.id }));
// api mode: the pages are read from the live API, not prerendered (an empty `entries` would not stop the crawler, which follows the links)
export const prerender = __SITE_MODE__ !== "api";
