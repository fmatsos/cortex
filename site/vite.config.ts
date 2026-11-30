import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Config read by `cortex export` (Vite API): CORTEX_SITE_DATA = data folder, CORTEX_SITE_OUT = output.
// To develop the site: CORTEX_SITE_DATA=<root>/.cortex/site-data bunx --bun vite dev (from site/).
const out = process.env.CORTEX_SITE_OUT ?? "build";

export default defineConfig({
  // UI language of the prerendered site: `language` of cortex.json, resolved by `cortex export` (en by default)
  // optional notions (cortex.json `review`, `drafts`): off unless `cortex export` turns them on
  // __SITE_MODE__ (`cortex export --data static|api`, docs/SITE-API.md): where the pages read their data, and whether the converted routes are prerendered
  define: { __SITE_MODE__: JSON.stringify(process.env.CORTEX_SITE_MODE === "api" ? "api" : "static"), __CORTEX_LOCALE__: JSON.stringify(process.env.CORTEX_SITE_LANG ?? "en"), __CORTEX_CONTENT_LANG__: JSON.stringify(process.env.CORTEX_SITE_CONTENT_LANG ?? process.env.CORTEX_SITE_LANG ?? "en"), __CORTEX_FEATURES__: process.env.CORTEX_SITE_FEATURES ?? '{"review":false,"drafts":false}' },
  plugins: [
    tailwindcss(),
    sveltekit({
      // `404.html`: shell that static hosting serves for any unknown address (GitHub Pages, Netlify, Cloudflare Pages…);
      // the router shows `routes/+error.svelte` there. It loads its resources from `paths.base` (SvelteKit cannot
      // make them relative for an arbitrary address): domain root by default, CORTEX_SITE_BASE=/subpath otherwise.
      adapter: adapter({ pages: out, assets: out, fallback: "404.html" }),
      version: { name: process.env.CORTEX_SITE_VERSION ?? "dev" }, // deterministic (fingerprint of the frontend, not of the data: see exportSite): the export is reproducible
      // the service worker is registered by app.html, not by SvelteKit: SvelteKit always registers it as a module, and a browser fetches the script of a
      // module service worker without cookies, which a private space (`/s/<name>/`, members only) answers with a 404: no offline copy there.
      serviceWorker: { register: false },
      paths: { relative: true, base: process.env.CORTEX_SITE_BASE ?? "" }, // relative links and resources: works under any subpath
      prerender: {
        handleHttpError: "fail", handleMissingId: "ignore", // a broken anchor in a wiki link is harmless, a 404 is not
        // tags and reading paths are optional and a new wiki has no page: these routes may have no entry; any other unseen route is a bug
        handleUnseenRoutes: ({ routes, message }) => {
          if (routes.some((r) => r !== "/tags/[tag]" && r !== "/wiki/[...path]" && r !== "/paths/[slug]")) throw new Error(message);
        },
      },
    }),
  ],
});
