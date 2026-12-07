// No `load` here: the data comes from the universal load of +page.ts. Server code stays in this file: the paths to prerender.
import { readingPaths } from "#lib/server/paths-data.js";

declare const __SITE_MODE__: "static" | "api";
export const entries = () => readingPaths().map((p) => ({ slug: p.slug }));
// api mode: read from the live API, not prerendered (see wiki/[...path])
export const prerender = __SITE_MODE__ !== "api";
