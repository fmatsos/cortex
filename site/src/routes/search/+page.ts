import { siteSource } from "#lib/data/source.js";

// The page is prerendered without a query (`?q=` is only read in the browser): it gets what it takes to start, the `seed` of the home.
export const load = async ({ fetch }) => ({ seed: (await siteSource().home(fetch)).seed });
