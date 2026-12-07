// No `load` here: the data comes from the universal load of +page.ts.
declare const __SITE_MODE__: "static" | "api";
// api mode: read from the live API, not prerendered (see wiki/[...path])
export const prerender = __SITE_MODE__ !== "api";
