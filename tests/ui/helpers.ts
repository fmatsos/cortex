import { test as base, expect } from "@playwright/test";

// `test` for every UI spec: baseURL is the exported site served by global-setup, and a test fails on any uncaught page
// error or console error (a failed resource load is a console error too), even when its own assertions pass.
export const test = base.extend<{ errors: string[] }>({
  baseURL: async ({}, use) => { await use(process.env.CORTEX_UI_BASE); },
  errors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      // a static host has no /api/: the site's HEAD probes (assistant, review) 404 by design and the browser logs them; so does the API of a
      // space the visitor is not a member of (`/s/<name>/api/space`: 404, nothing tells it is there)
      if (/^(\/s\/[a-z0-9-]+)?\/api\//.test(new URL(m.location().url || "http://x/").pathname)) return;
      errors.push(`console.error: ${m.text()} (${m.location().url})`);
    });
    await use(errors);
    expect(errors, "uncaught page errors or console errors").toEqual([]);
  }, { auto: true }],
});

/** A file of the static mirror of the API (`/api/site/pages/<id>.json`, `/api/site/tags.json`, ...): data of the site itself that lives under `/api/`. A mock of the server's API must leave it to the static server (`route.fallback()`). */
export const mirrorFile = (url: string) => /^(\/s\/[a-z0-9-]+)?\/api\/site\/.+\.json$/.test(new URL(url).pathname);

export { expect };
