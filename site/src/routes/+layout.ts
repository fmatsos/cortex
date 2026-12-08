import { browser } from "$app/environment";
import { API, siteSource } from "#lib/data/source.js";
import { lang } from "#lib/lang.svelte.js";
import { bootMeta } from "#lib/runtime-meta.js";

export const prerender = true;
export const trailingSlash = "always"; // x/index.html: served as is by any file server

// Api mode, browser side: the instance's language and features, before anything is rendered (runtime-meta.ts).
// Once per page load: a later invalidation must not put the instance's default over the visitor's own language.
let booted: Promise<void> | undefined;
export const load = async ({ fetch }: { fetch: typeof globalThis.fetch }) => { if (API && browser) { await (booted ??= bootMeta(() => siteSource().meta(fetch))); lang.sync(); } };
