import { error, json } from "@sveltejs/kit";
import { Database } from "bun:sqlite";
import { siteApi } from "../../../../src/site-api.js";
import { HOME_LOG } from "../data/shapes.js";
import { drain, drainMaintenance, siteEndpoint, WHOLE } from "../data/page-query.js";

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

/**
 * The body of a list endpoint for the static mirror: the whole list (every page of the cursor, see `drain`), without `build` (the hash of the whole
 * site.db: it would change every mirror file, and every page that inlines it, at each export). `name` is a key of `WHOLE`, `home`, `paths` or `paths/<slug>`.
 */
export async function mirrorJson(name: string) {
	const get = async (p: string) => siteApiAt(siteEndpoint(p));
	const whole = name === "maintenance" ? await drainMaintenance(get) : name in WHOLE ? await drain(get, WHOLE[name as keyof typeof WHOLE]) : undefined;
	const { status, body } = whole ? { status: 200, body: whole } : await get(name);
	if (status !== 200) error(status, String(body.error));
	// `home` also carries the `log?limit=12` it is read with (`log` here, not in the live body): a static host cannot answer that query, and the whole log mirror would be inlined in the home's HTML
	if (name === "home") { const log = await get(`log?limit=${HOME_LOG}`); if (log.status !== 200) error(log.status, String(log.body.error)); const { build: _, ...rest } = log.body; body.log = rest; }
	const { build: _, ...same } = body;
	return json(same);
}
