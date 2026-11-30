import { Database } from "bun:sqlite";
import { siteApi } from "../../../../src/site-api.js";

/**
 * The real handlers of `cortex serve` (src/site-api.ts) over the `site.db` of this build (`CORTEX_SITE_DB`, the temp file `cortex export` has just written):
 * the static mirror of `/api/site` is their answers, saved. Opened once per prerender worker; only runs under Bun (the export always does).
 */
let opened: { db: Database; build: string } | undefined;
export function siteApiAt(pathAndQuery: string) {
	if (!opened) {
		const file = process.env.CORTEX_SITE_DB;
		if (!file) throw new Error("CORTEX_SITE_DB missing: the site is built by `cortex export`.");
		const db = new Database(file, { readonly: true });
		opened = { db, build: (db.query("SELECT value FROM meta WHERE key = 'build_id'").get() as { value: string }).value };
	}
	return siteApi(opened.db, new URL(pathAndQuery, "http://mirror.invalid"), { build: opened.build });
}
