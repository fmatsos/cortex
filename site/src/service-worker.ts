/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { version } from "$app/env";
import { assets, immutable, prerendered } from "$app/manifest";
import { self } from "$app/service-worker";
import {
	MANIFEST_PLACEHOLDER, MAX_RUNTIME_ENTRIES, NETWORK_TIMEOUT_MS, cacheKey, cacheNames, diffManifests, isApiPath, isSiteApiPath, isTemporaryFailure, isContentPath,
	keepCacheName, manifestKey, obsoleteCaches, offlineFallbackHtml, oldestToEvict, parseManifest, pool, shellPaths, staleImmutable, wikiPageId, withTimeout,
	type OfflineState, type ToWorker,
} from "#lib/offline.js";
import { PAGE_INCLUDE, drain, drainMaintenance, graphVia, pageEndpoint, siteEndpoint, WHOLE, type Get } from "#lib/data/page-query.js";
import { HOME_LOG } from "#lib/data/shapes.js";

declare const __SITE_MODE__: "static" | "api"; // `cortex export --data static|api` (vite.config.ts)
const API = __SITE_MODE__ === "api"; // api mode: the live `/api/site` is kept as visited (and by the setting) like the mirror files of a static build

// Offline (see docs/DESIGN.md, "Hors ligne"). Two levels:
//  - the shell (`_app/immutable/` code and styles, static assets) is precached at installation: its size does not depend on the wiki;
//  - everything else (wiki pages, their mirror JSON, the lists, the home, `search-index.json`, the graph data...) grows with the wiki, so it is
//    on-demand: kept as it is fetched while visiting (`runtime` cache, the pages bounded), or all at once on request ("Download the whole
//    wiki", `download-all` message), or on every version if the device turned on "Keep the whole wiki offline" (`keep` message).
//    A page is its HTML and its mirror JSON (`api/site/pages/<id>.json`, the data a client navigation fetches).
//
// Incremental update. `cortex export` writes into this file, once the site is built, a manifest: a content fingerprint of
// every file that is not under `_app/immutable/` (those are named by their content). A new version keeps the manifest of its
// predecessor in its base cache: at installation it copies from the previous caches what has not changed (same fingerprint,
// or an immutable file, same URL) and downloads only the rest, so that one changed page costs one page and not the whole
// site. Without a manifest (development, older export) everything is downloaded again, as before.
// `version` (frontend fingerprint) names the caches of a service worker without a manifest; with one, the manifest's `id`
// does: a change to any file changes the caches.

// Manifest paths are relative to the base path: they are resolved against the service worker's scope,
// so the site works under any subpath.
const scope = self.registration.scope;
const MANIFEST = parseManifest(MANIFEST_PLACEHOLDER); // `export.ts` replaces the placeholder in the built file
const names = cacheNames(scope, MANIFEST?.id ?? version);
const MANIFEST_KEY = manifestKey(scope);
const url = (path: string) => new URL(path, scope).href;
const rel = (path: string) => path.replace(/^\/+/, "");

// api mode: the shell is `index.html` (the same document as `404.html`, see `exportSite`), not prerendered: the root is a file of the shell that serves every route offline
const files = [...new Map([...immutable, ...assets, ...prerendered, ...(API ? [{ path: "" }] : [])].map((f) => [url(f.path), f.path] as const))].map(([href, path]) => ({ href, path }));
const IMMUTABLE = new Set(immutable.map((f) => url(f.path)));
const SHELL_PATHS = shellPaths([...immutable.map((f) => f.path), ...(API ? [""] : [])], assets.map((f) => f.path));
const CORE = files.filter((f) => SHELL_PATHS.has(rel(f.path)));
const CORE_HREFS = new Set(CORE.map((f) => f.href));
const WIKI = files.filter((f) => !CORE_HREFS.has(f.href)); // on-demand: all that is not the shell
const WIKI_PAGES = WIKI.filter((f) => rel(f.path).startsWith("wiki/")).length;
// the setting "Keep the whole wiki offline" lives in a cache of its own (a service worker has no localStorage), apart from the versioned ones
const KEEP_CACHE = keepCacheName(scope), KEEP_KEY = new URL("_app/cortex-keep", scope).href;
const keeping = async () => !!(await (await caches.open(KEEP_CACHE)).match(KEEP_KEY));
// api mode: what the setting has kept of the wiki, `{etag, revs: {id: rev}}` (the manifest of `revs`, section 3 of docs/SITE-API.md), in the same unversioned cache
const REVS_KEY = new URL("_app/cortex-revs", scope).href;
type Kept = { etag: string; revs: Record<string, string> };
const keptRevs = async (): Promise<Kept | undefined> => (await (await caches.open(KEEP_CACHE)).match(REVS_KEY))?.json().catch(() => undefined);
const pageUrl = (id: string) => url(`${pageEndpoint(id).slice(1)}?include=${PAGE_INCLUDE}`); // the exact URL `http-source` asks for a page
const isKeptPage = (href: string) => href.includes("/api/site/pages/") && href.endsWith(`?include=${PAGE_INCLUDE}`);
let metaPages: number | undefined, keptPages: number | undefined; // `meta.counts.pages` (the estimate), and the pages of the last sync
/** Bounds the visited pages of the runtime cache (the shared files are never evicted: see `isContentPath`). */
async function prune(runtime: Cache) {
	const pages = (await runtime.keys()).filter((r) => isContentPath(r.url.slice(scope.length)));
	for (const old of oldestToEvict(pages, MAX_RUNTIME_ENTRIES)) await runtime.delete(old);
}

// --- State broadcast to pages ----------------------------------------------------------------------------------------

let phase: OfflineState["phase"] = "ready"; // a service worker that answers `status` is active: its installation is finished
let phaseMessage: string | undefined;
let coreDone = 0;
let coreTotal = 0; // files this installation downloads (not the ones it keeps from the previous version)
let coreReused = 0;
const download: OfflineState["download"] = { state: "idle", done: 0, total: 0, bytes: 0 };
let cancelled = false;

async function broadcast(message: OfflineState) {
	for (const client of await self.clients.matchAll({ includeUncontrolled: true, type: "window" })) client.postMessage(message);
}

async function snapshot(): Promise<OfflineState> {
	const [core, runtime] = await Promise.all([caches.open(names.core), caches.open(names.runtime)]);
	const have = new Set([...(await core.keys()), ...(await runtime.keys())].map((r) => r.url));
	if (API && keptPages === undefined) keptPages = Object.keys((await keptRevs())?.revs ?? {}).length;
	const apiPages = API ? (metaPages ?? keptPages ?? 0) : 0; // api mode: the pages are not files of the build, `meta` says how many there are
	return {
		type: "state", version, phase, message: phaseMessage, keep: await keeping(),
		core: phase === "ready" ? { done: CORE.length, total: CORE.length, reused: coreReused } : { done: coreDone, total: coreTotal, reused: coreReused },
		wiki: { pages: WIKI_PAGES + apiPages, files: WIKI.length + apiPages, cached: WIKI.filter((f) => have.has(f.href)).length + (API ? [...have].filter(isKeptPage).length : 0) },
		download: { ...download },
	};
}
const report = async () => broadcast(await snapshot());

// Progress: at most four messages per second (one per file would saturate the pages' main thread)
let lastReport = 0;
const report_throttled = (force = false) => {
	if (!force && Date.now() - lastReport < 250) return;
	lastReport = Date.now();
	return report();
};

// --- Installation: the shell, and what the previous version had kept -----------------------------------------------------

self.addEventListener("install", (event) => {
	event.waitUntil(precache());
});

/** A previous version of this wiki's caches (still there: they are only removed at activation) and what it can give to this one. */
type Previous = { core: Cache; runtime?: Cache; coreKeys: Set<string>; runtimeKeys: Set<string>; unchanged: ReadonlySet<string> };

/** The previous versions, newest first. A cache that has no manifest (older version) only gives its immutable files. */
async function previousVersions(): Promise<Previous[]> {
	const all = await caches.keys();
	const previous: Previous[] = [];
	for (const name of all.filter((n) => n.startsWith(names.prefix) && !n.endsWith(":runtime") && n !== names.core).reverse()) {
		const core = await caches.open(name);
		const runtime = all.includes(`${name}:runtime`) ? await caches.open(`${name}:runtime`) : undefined;
		const stored: Record<string, string> | undefined = await core.match(MANIFEST_KEY).then((r) => r?.json(), () => undefined).catch(() => undefined);
		const coreKeys = new Set((await core.keys()).map((r) => r.url));
		previous.push({
			core, runtime, coreKeys, runtimeKeys: new Set((await runtime?.keys() ?? []).map((r) => r.url)),
			unchanged: new Set(MANIFEST && stored ? diffManifests(stored, MANIFEST.files).same : []),
		});
	}
	return previous;
}

type Job = { f: (typeof files)[number]; tier: "core" | "runtime"; needed: boolean };

async function precache() {
	phase = "preparing";
	coreDone = coreTotal = coreReused = 0;
	const [cache, runtime] = await Promise.all([caches.open(names.core), caches.open(names.runtime)]);
	// an interrupted installation resumes where it stopped (what is there belongs to this very manifest)
	const have = new Set([...(await cache.keys()), ...(await runtime.keys())].map((r) => r.url));
	await report_throttled(true);
	try {
		if (MANIFEST) await cache.put(MANIFEST_KEY, new Response(JSON.stringify(MANIFEST.files), { headers: { "content-type": "application/json" } }));
		const previous = await previousVersions();
		// api mode: the answers of the live API kept so far are not files of the build (no fingerprint, and a build changes `footer.json`, so each wiki change is a new version):
		// each version takes over what the previous ones held; the next sync (and any visit, network first) fixes what changed
		if (API) for (const p of previous) for (const [from, to] of [[p.core, cache], [p.runtime, runtime]] as const) for (const r of from ? await from.keys() : []) {
			if (isSiteApiPath(r.url, scope) && !have.has(r.url)) { have.add(r.url); await to.put(r, (await from!.match(r))!); }
		}
		const keep = await keeping(); // the whole wiki follows each version: new and changed files are fetched, not only the ones already kept
		// per file: kept from a previous version (same content), or downloaded
		const copies: { job: Job; from: Cache }[] = [];
		const jobs: Job[] = [];
		for (const f of files) {
			if (have.has(f.href)) continue;
			const holders = previous.filter((p) => p.coreKeys.has(f.href) || p.runtimeKeys.has(f.href));
			// the shell is always kept; the rest (pages, data, Cascadia) where the previous version had it, and all of it if the device keeps the whole wiki
			const tier = CORE_HREFS.has(f.href) || holders.some((p) => p.coreKeys.has(f.href)) || keep ? "core" : holders.length ? "runtime" : undefined;
			if (!tier) continue;
			const job: Job = { f, tier, needed: CORE_HREFS.has(f.href) };
			const same = holders.find((p) => IMMUTABLE.has(f.href) || p.unchanged.has(rel(f.path)));
			if (same) copies.push({ job, from: same.coreKeys.has(f.href) ? same.core : same.runtime! });
			else jobs.push(job);
		}
		await pool(copies, 8, async ({ job, from }) => {
			try {
				const kept = await from.match(job.f.href);
				if (!kept) throw new Error("gone");
				await (job.tier === "core" ? cache : runtime).put(job.f.href, kept);
				coreReused++;
			} catch { jobs.push(job); } // evicted in the meantime: downloaded after all
		});
		coreTotal = jobs.length;
		coreDone = 0;
		await report_throttled(true);
		await pool(jobs, 6, async ({ f, tier, needed }) => {
			try {
				// `reload`: we do not want a stale copy from the browser's HTTP cache
				const response = await fetch(new Request(f.href, { cache: "reload" }));
				if (!response.ok) throw new Error(`${response.status} ${f.path}`);
				await (tier === "core" ? cache : runtime).put(f.href, response);
			} catch (error) {
				if (needed) throw error;
				// something an earlier version had kept (or the whole wiki): refreshed when it is visited again, not worth a failed installation
			}
			coreDone++;
			void report_throttled();
		});
		await prune(runtime);
	} catch (error) {
		phase = "error";
		phaseMessage = error instanceof Error ? error.message : String(error);
		await report_throttled(true);
		throw error; // the installation fails: the old service worker (if any) stays active
	}
	phase = "ready";
	phaseMessage = undefined;
	// read-only site: the new version takes over without waiting for the tabs to close
	// (otherwise an old service worker, which does not know the `status` message, leaves the indicator on "preparing")
	await self.skipWaiting();
}

// --- Activation: cleaning up this wiki only ------------------------------------------------------------------------------

self.addEventListener("activate", (event) => {
	event.waitUntil((async () => {
		// only the old versions of THIS wiki (prefix + scope): CacheStorage is shared per origin
		for (const name of obsoleteCaches(await caches.keys(), scope, MANIFEST?.id ?? version)) await caches.delete(name);
		// hashed resources that became obsolete in the current cache
		const core = await caches.open(names.core);
		for (const key of staleImmutable((await core.keys()).map((r) => r.url), scope, IMMUTABLE)) await core.delete(key);
		// `claim`: the page that just installed the service worker benefits from it without reloading (otherwise "disponible hors ligne" would be false)
		await self.clients.claim();
		await report();
	})());
});

// --- Requests ------------------------------------------------------------------------------------------------------------

async function lookup(key: string): Promise<Response | undefined> {
	return (await (await caches.open(names.core)).match(key)) ?? (await (await caches.open(names.runtime)).match(key));
}

/** Keeps a response: in the core cache if the key is already there (refreshed copy), otherwise in the runtime cache (visited pages bounded). */
async function remember(key: string, response: Response) {
	const core = await caches.open(names.core);
	if (await core.match(key)) return core.put(key, response);
	const runtime = await caches.open(names.runtime);
	await runtime.put(key, response);
	await prune(runtime);
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET" || !request.url.startsWith(scope) || isApiPath(request.url, scope, API)) return; // the API goes straight to the network (api mode: but for what `isSiteApiPath` keeps)
	event.respondWith(respond(event));
});

async function respond(event: FetchEvent): Promise<Response> {
	const { request } = event;
	const key = cacheKey(request.url, API && isSiteApiPath(request.url, scope)); // the live API: the query is part of the answer
	// immutable files (name = content fingerprint): cache first
	// (one that is not in the shell, see `isLazyAsset`, is kept in the core cache as soon as a page has asked for it)
	if (IMMUTABLE.has(key)) {
		return (await lookup(key)) ?? fetch(request).then((response) => {
			if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(names.core).then((core) => core.put(key, copy)).catch(() => {})); }
			return response;
		});
	}

	// pages and data: network first (updates are seen online), but bounded when a copy exists
	const cached = await lookup(key);
	const network = fetch(request).then((response) => {
		if (response.status === 200) event.waitUntil(remember(key, response.clone()).catch(() => {}));
		return response;
	});
	if (!cached) {
		try {
			return await network;
		} catch (error) {
			if (request.mode === "navigate") return (API && (await shellFor(request.url))) || new Response(offlineFallbackHtml(scope), { status: 503, headers: { "content-type": "text/html; charset=utf-8" } });
			throw error;
		}
	}
	const response = await withTimeout(network, NETWORK_TIMEOUT_MS);
	if (response && !isTemporaryFailure(response.status)) return response;
	event.waitUntil(network.catch(() => {})); // delay exceeded: the copy is served, the late response still refreshes the cache
	return cached;
}

/** Api mode: a navigation with no copy and no network is answered by the shell (the page reads its data from the kept API answers), unless it is a wiki page whose data is not kept: the offline page says so. */
async function shellFor(href: string): Promise<Response | undefined> {
	const id = wikiPageId(new URL(href).pathname.slice(new URL(scope).pathname.length));
	if (id !== undefined && !(await lookup(pageUrl(id)))) return undefined;
	return lookup(scope);
}

// --- Messages from pages -------------------------------------------------------------------------------------------------

self.addEventListener("message", (event) => {
	const message = event.data as ToWorker | undefined;
	if (message?.type === "status") event.waitUntil(API ? statusApi() : report());
	else if (message?.type === "download-all") event.waitUntil(downloadAll());
	else if (message?.type === "cancel") cancelled = true;
	else if (message?.type === "keep") event.waitUntil(setKeep(message.on));
});

/** The setting of this device. On: everything is downloaded now (and with each new version, see `precache`). Off: new files stop coming, what is kept stays (clearing is the browser's). */
async function setKeep(on: boolean) {
	const cache = await caches.open(KEEP_CACHE);
	if (on) await cache.put(KEEP_KEY, new Response("1"));
	else { await cache.delete(KEEP_KEY); if (download.state === "running") cancelled = true; }
	await report_throttled(true);
	if (on) await downloadAll();
}

/** Downloads all the on-demand files absent from the cache (resumes where it stopped). */
async function downloadAll() {
	if (download.state === "running") return;
	Object.assign(download, { state: "running", done: 0, total: 0, bytes: 0, message: undefined });
	cancelled = false;
	const [core, runtime] = await Promise.all([caches.open(names.core), caches.open(names.runtime)]);
	const inCore = new Set((await core.keys()).map((r) => r.url));
	const todo = [];
	for (const f of WIKI) {
		if (inCore.has(f.href)) continue;
		// already visited: the copy leaves the bounded cache (which could evict it) to join the base
		const seen = await runtime.match(f.href);
		if (seen) { await core.put(f.href, seen); await runtime.delete(f.href); } else todo.push(f);
	}
	download.total = todo.length;
	await report_throttled(true);
	try {
		await pool(todo, 4, async (f) => {
			if (cancelled) throw new DOMException("cancelled", "AbortError");
			const response = await fetch(f.href);
			if (!response.ok) throw new Error(`${response.status} ${f.path}`);
			const blob = await response.blob();
			await core.put(f.href, new Response(blob, { status: response.status, statusText: response.statusText, headers: response.headers }));
			download.done++;
			download.bytes += blob.size;
			void report_throttled();
		});
		if (API) await syncApi(true);
		download.state = "done";
	} catch (error) {
		const aborted = error instanceof DOMException && error.name === "AbortError";
		download.state = aborted ? "cancelled" : "error";
		download.message = aborted ? undefined : error instanceof Error ? error.message : String(error);
	}
	await report_throttled(true);
}

// --- Api mode: the live `/api/site` kept like the mirror files -----------------------------------------------------------

/** A page load asks for the state: online, the pages learn how many pages there are (`meta`, kept as visited), and a device that keeps the wiki brings its copy up to date. */
async function statusApi() {
	const href = url("api/site/meta");
	try {
		const res = await fetch(href);
		if (res.ok) { await remember(href, res.clone()); metaPages = (await res.json()).counts?.pages; }
	} catch { metaPages ??= (await (await lookup(href))?.json().catch(() => undefined))?.counts?.pages; }
	await report();
	if (await keeping() && download.state !== "running") await syncApi(false).catch(() => {});
	await report();
}

const answer = async (res: Response) => ({ status: res.status, body: await res.json().catch(() => ({})) });
let syncing = false;

/**
 * Brings the kept copy of the wiki in line with the API: walks `revs` (every page, paged), fetches the pages that are new or whose `rev` changed, and the
 * lists (they depend on the whole wiki), removes the pages that are gone, then keeps `{id: rev}` for the next run. `If-None-Match` with the stored ETag (the
 * same for every URL of a build) answers 304 when nothing changed. `explicit`: "Download the whole wiki" and the setting just turned on: no shortcut, progress
 * and cancel as for the files of the build; otherwise a quiet refresh on a page load.
 * ponytail: one request per page, at the exact URL the wiki route asks, so that a later visit hits the cache. Upgrade path: `pages?ids=&include=...` in batches of
 * 20 (SITE_LIMITS.ids.withBody), only if each page can still be stored under its own per-page URL.
 */
async function syncApi(explicit: boolean) {
	if (syncing) return;
	syncing = true;
	try {
		const before = await keptRevs();
		const probe = await fetch(url("api/site/revs?limit=1"), { headers: before && !explicit ? { "if-none-match": before.etag } : {} });
		if (probe.status === 304) return;
		if (!probe.ok) throw new Error(`${probe.status} revs`);
		const etag = probe.headers.get("etag") ?? "";
		const [core, runtime] = await Promise.all([caches.open(names.core), caches.open(names.runtime)]);
		// a copy goes to the core cache (never evicted); what a visit had put in the bounded one leaves it
		const store = async (href: string, res: Response) => { await core.put(href, res); await runtime.delete(href); };
		const get: Get = async (path) => {
			const href = url(siteEndpoint(path).slice(1)), res = await fetch(href);
			if (res.status === 200) await store(href, res.clone());
			return answer(res);
		};
		const walk = await drain(async (path) => answer(await fetch(url(siteEndpoint(path).slice(1)))), "revs?limit=5000");
		const revs = Object.fromEntries(walk.items as [string, string][]);
		const have = new Set((await core.keys()).map((r) => r.url));
		const { added, changed, removed, same } = diffManifests(before?.revs, revs);
		const todo = [...added, ...changed, ...same.filter((id) => !have.has(pageUrl(id)))]; // what the browser evicted since is fetched again
		if (explicit) { download.total += todo.length + 1; await report_throttled(true); }
		for (const id of removed) await Promise.all([core.delete(pageUrl(id)), runtime.delete(pageUrl(id))]);
		await pool(todo, explicit ? 4 : 6, async (id) => {
			if (explicit && cancelled) throw new DOMException("cancelled", "AbortError");
			const href = pageUrl(id), res = await fetch(href);
			if (res.status === 200) {
				download.bytes += (await res.clone().arrayBuffer()).byteLength;
				await store(href, res);
			} else if (res.status !== 404) throw new Error(`${res.status} ${id}`); // 404: gone since `revs`, the next run removes it
			download.done++;
			if (explicit) void report_throttled();
		});
		// the lists and the graph, at the URLs the routes of the site read them
		await get("home"); await get(`log?limit=${HOME_LOG}`);
		for (const path of [WHOLE.tags, WHOLE.log, WHOLE.changes, WHOLE.review]) await drain(get, path);
		await drainMaintenance(get);
		await graphVia(get);
		for (const p of (await drain(get, "paths")).items as { slug: string }[]) await get(`paths/${p.slug}`);
		download.done++;
		await (await caches.open(KEEP_CACHE)).put(REVS_KEY, new Response(JSON.stringify({ etag, revs } satisfies Kept), { headers: { "content-type": "application/json" } }));
		keptPages = Object.keys(revs).length;
	} finally { syncing = false; }
}
