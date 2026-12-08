import { expect, test } from "bun:test";
import {
	cacheKey, cacheNames, cachePrefix, estimateBytes, formatBytes, isApiPath, isListMirrorPath, isMirrorPath, isTemporaryFailure, isContentPath, obsoleteCaches,
	offlineFallbackHtml, oldestToEvict, percent, pool, staleImmutable, withTimeout, AVG_WIKI_FILE_BYTES,
	diffManifests, isSiteApiPath, wikiPageId, manifestKey, manifestPath, parseManifest, isLazyAsset, keepCacheName, shellPaths,
} from "../site/src/lib/offline";
import { setLocale } from "../site/src/lib/i18n/index";

const ROOT = "https://wiki.example/";
const SUB = "https://example.org/brain/sous/";

test("le préfixe des caches porte l'espace de noms et la portée", () => {
	expect(cachePrefix(ROOT)).toBe("cortex-wiki:/:");
	expect(cachePrefix(SUB)).toBe("cortex-wiki:/brain/sous/:");
	expect(cacheNames(SUB, "abc")).toEqual({ prefix: "cortex-wiki:/brain/sous/:", core: "cortex-wiki:/brain/sous/:abc", runtime: "cortex-wiki:/brain/sous/:abc:runtime" });
});

test("seules les anciennes versions du wiki de cette portée sont supprimées", () => {
	const existing = [
		"cortex-wiki:/:v1", "cortex-wiki:/:v1:runtime", "cortex-wiki:/:v2", "cortex-wiki:/:v2:runtime",
		"cortex-wiki:/autre/:v1", // same wiki under another subpath
		"brain-wiki:/:v2", "brain-wiki:/:v2:runtime", "brain-wiki:/autre/:v1", // before the rename ("brain"): this scope only, every version
		"autre-app-v1", "workbox-precache-v2", "brain-abcdef012345", "brain-notes", // neighboring applications, old naming of the wiki
	];
	expect(obsoleteCaches(existing, ROOT, "v2")).toEqual(["cortex-wiki:/:v1", "cortex-wiki:/:v1:runtime", "brain-wiki:/:v2", "brain-wiki:/:v2:runtime", "brain-abcdef012345"]);
	// the root scope is not the prefix of a subpath
	expect(obsoleteCaches(["cortex-wiki:/brain/:v1", "brain-wiki:/brain/:v1"], ROOT, "v1")).toEqual([]);
});

test("la clé de cache ignore les paramètres de recherche et l'ancre", () => {
	expect(cacheKey("https://wiki.example/search/?q=contexte&x=1#haut")).toBe("https://wiki.example/search/");
	expect(cacheKey("https://wiki.example/tags/__data.json?x-sveltekit-invalidated=01")).toBe("https://wiki.example/tags/__data.json");
	expect(cacheKey("https://wiki.example/api/site/pages/concepts/a.json?x=1")).toBe("https://wiki.example/api/site/pages/concepts/a.json");
	expect(cacheKey("https://wiki.example/")).toBe("https://wiki.example/");
});

test("une copie locale remplace les pannes temporaires, jamais une vraie absence", () => {
	for (const s of [500, 502, 503, 504, 408, 429]) expect(isTemporaryFailure(s)).toBe(true);
	for (const s of [200, 301, 304, 400, 401, 403, 404, 410]) expect(isTemporaryFailure(s)).toBe(false);
});

test("l'API du serveur n'est jamais servie ni gardée par le service worker, à la racine comme sous un sous-chemin", () => {
	expect(isApiPath(`${ROOT}api/me`, ROOT)).toBe(true);
	expect(isApiPath(`${ROOT}api/auth/login/github?return=%2F`, ROOT)).toBe(true);
	expect(isApiPath(`${SUB}api/me`, SUB)).toBe(true);
	for (const u of [`${ROOT}wiki/api/x/`, `${ROOT}apix/`, `${ROOT}`, `${SUB}wiki/a/`]) expect(isApiPath(u, u.startsWith(SUB) ? SUB : ROOT)).toBe(false);
});

test("the live /api/site is the API (never cached), its static mirror is a file of the site (cached with the page)", () => {
	// the mirror: `api/site/pages/<id>.json`, at the root and under a sub-path
	for (const [u, scope] of [[`${ROOT}api/site/pages/concepts/a.json`, ROOT], [`${SUB}api/site/pages/concepts/a.json`, SUB]] as const) {
		expect(isApiPath(u, scope)).toBe(false);
		expect(isApiPath(`${u}?x=1`, scope)).toBe(false);
	}
	// the live endpoints: no `.json`, or not under pages/
	for (const u of [`${ROOT}api/site/pages/concepts/a`, `${ROOT}api/site/pages?ids=a,b`, `${ROOT}api/site/tags`, `${ROOT}api/site/meta`, `${ROOT}api/site/pages/concepts/a?include=md`, `${SUB}api/site/pages/concepts/a`, `${ROOT}api/me`]) expect(isApiPath(u, u.startsWith(SUB) ? SUB : ROOT)).toBe(true);
	for (const u of [`${ROOT}api/site/tags.json`, `${ROOT}api/site/paths/tour.json`, `${SUB}api/site/log.json`]) expect(isApiPath(u, u.startsWith(SUB) ? SUB : ROOT)).toBe(false); // the list mirror too
	expect(isMirrorPath("api/site/pages/concepts/a.json")).toBe(true);
	expect(isMirrorPath("/api/site/pages/a/b/c.json")).toBe(true);
	for (const p of ["api/site/pages/concepts/a", "api/me", "wiki/api/site/pages/a.json", "wiki/concepts/a/"]) expect(isMirrorPath(p)).toBe(false);
});

test("the shell is the hashed code and the static assets only: nothing that grows with the wiki, no lazy font", () => {
	const shell = shellPaths(
		["/_app/immutable/entry/start.js", "_app/immutable/assets/inter.woff2", "_app/immutable/assets/cascadia-code.woff2"],
		["/favicon.svg", "fonts/LICENSE-inter.txt", "apple-touch-icon.png"],
	);
	expect([...shell].sort()).toEqual(["_app/immutable/assets/inter.woff2", "_app/immutable/entry/start.js", "apple-touch-icon.png", "favicon.svg", "fonts/LICENSE-inter.txt"]);
	// what is prerendered or written by the export is on-demand, whatever its name: it is not in the lists a shell is made of
	for (const p of ["", "tags/", "log/", "search/", "graph/", "wiki/concepts/a/", "search-index.json", "graph.json", "footer.json", "paths.json", "api/site/home.json", "api/site/tags.json", "api/site/paths/tour.json", "api/site/pages/concepts/a.json"]) expect(shell.has(p), p).toBe(false);
	expect(isLazyAsset("fonts/cascadia-code.woff2")).toBe(true);
	expect(isLazyAsset("fonts/inter.woff2")).toBe(false);
	expect(keepCacheName(SUB)).toBe("cortex-wiki-keep:/brain/sous/");
	expect(obsoleteCaches([keepCacheName(ROOT), "cortex-wiki:/:v1"], ROOT, "v2")).toEqual(["cortex-wiki:/:v1"]); // the setting survives the cleanup of old versions
});

test("pages du wiki : seules elles et leurs données sont bornées, les listes et l'index jamais", () => {
	expect(isContentPath("wiki/concepts/a/")).toBe(true);
	expect(isContentPath("/api/site/pages/concepts/a.json")).toBe(true);
	expect(isContentPath("api/site/pages/concepts/a?include=html,md")).toBe(true); // api mode: the live page is bounded like the mirror file
	// the list mirror is a file of the site (the API's bypass lets it through) but not a wiki page: never evicted
	for (const p of ["api/site/tags.json", "api/site/log.json", "api/site/changes.json", "api/site/review.json", "api/site/maintenance.json", "api/site/paths.json", "/api/site/paths/tour.json", "api/site/home.json"]) {
		expect(isListMirrorPath(p), p).toBe(true);
		expect(isContentPath(p), p).toBe(false);
	}
	for (const p of ["api/site/tags", "api/site/meta.json", "api/site/pages/a.json", "api/site/tags.json/x", "api/me", "wiki/api/site/tags.json", "tags/"]) expect(isListMirrorPath(p), p).toBe(false);
	for (const p of ["", "tags/", "tags/__data.json", "log/", "search/", "search-index.json", "graph.json", "_app/immutable/x.js", "wikis/x/"]) expect(isContentPath(p)).toBe(false);
});

test("les ressources hachées absentes du manifeste sont obsolètes", () => {
	const known = new Set([`${ROOT}_app/immutable/a.js`]);
	expect(staleImmutable([`${ROOT}_app/immutable/a.js`, `${ROOT}_app/immutable/old.css`, `${ROOT}tags/`, `${ROOT}_app/version.json`], ROOT, known)).toEqual([`${ROOT}_app/immutable/old.css`]);
});

test("les caches d'exécution sont bornés : les plus anciennes entrées partent", () => {
	expect(oldestToEvict(["a", "b", "c", "d"], 3)).toEqual(["a"]);
	expect(oldestToEvict(["a", "b", "c", "d"], 1)).toEqual(["a", "b", "c"]);
	expect(oldestToEvict(["a", "b"], 3)).toEqual([]);
});

test("withTimeout : résultat, délai dépassé et échec ne rejettent jamais", async () => {
	expect(await withTimeout(Promise.resolve(7), 50)).toBe(7);
	expect(await withTimeout(new Promise<number>((r) => setTimeout(() => r(1), 80)), 10)).toBeUndefined();
	expect(await withTimeout(Promise.reject(new Error("réseau")), 50)).toBeUndefined();
});

test("pool : concurrence bornée, tout est traité, première erreur relancée sans nouvelle tâche", async () => {
	let running = 0, peak = 0;
	const seen: number[] = [];
	await pool([1, 2, 3, 4, 5, 6, 7, 8], 3, async (n) => {
		peak = Math.max(peak, ++running);
		await new Promise((r) => setTimeout(r, 5));
		seen.push(n);
		running--;
	});
	expect(peak).toBe(3);
	expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

	const started: number[] = [];
	await expect(pool([1, 2, 3, 4, 5, 6], 1, async (n) => { started.push(n); if (n === 2) throw new Error("boum"); })).rejects.toThrow("boum");
	expect(started).toEqual([1, 2]);
	await pool([], 4, async () => { throw new Error("jamais"); });
});

test("readable sizes in the site locale (en by default, fr on demand)", () => {
	expect(formatBytes(0)).toBe("0 B");
	expect(formatBytes(1536)).toBe("1.5 KB");
	expect(formatBytes(1.26 * 1024 * 1024)).toBe("1.3 MB");
	setLocale("fr");
	try {
	expect(formatBytes(0)).toBe("0 o");
	expect(formatBytes(900)).toBe("900 o");
	expect(formatBytes(1536)).toBe("1,5 Ko");
	expect(formatBytes(40 * 1024)).toBe("40 Ko");
	expect(formatBytes(3.04 * 1024 * 1024)).toBe("3 Mo");
	expect(formatBytes(1.26 * 1024 * 1024)).toBe("1,3 Mo");
	expect(formatBytes(2.5 * 1024 ** 3)).toBe("2,5 Go");
	} finally { setLocale("en"); }
	expect(estimateBytes(100)).toBe(100 * AVG_WIKI_FILE_BYTES);
});

test("avancement en pourcentage borné", () => {
	expect(percent(0, 0)).toBe(0);
	expect(percent(1, 3)).toBe(33);
	expect(percent(5, 3)).toBe(100);
});

test("the offline fallback page follows the locale and escapes the scope", () => {
	const html = offlineFallbackHtml('https://x.example/"><script>');
	expect(html).toContain('<html lang="en">');
	expect(html).toContain("Page unavailable offline");
	setLocale("fr");
	try { expect(offlineFallbackHtml(ROOT)).toContain("Page indisponible hors ligne"); } finally { setLocale("en"); }
	expect(html).not.toContain("<script>");
});

test("le manifeste : un fichier de l'export devient le chemin que le service worker met en cache", () => {
	expect(manifestPath("index.html")).toBe("");
	expect(manifestPath("wiki/concepts/a/index.html")).toBe("wiki/concepts/a/");
	expect(manifestPath("api/site/pages/concepts/a.json")).toBe("api/site/pages/concepts/a.json");
	expect(manifestPath("graph.json")).toBe("graph.json");
	expect(manifestPath("404.html")).toBe("404.html");
	expect(manifestPath("tags\\index.html")).toBe("tags/");
});

test("le manifeste d'un service worker : lu s'il est complet, absent sinon (développement, export plus ancien)", () => {
	expect(parseManifest(JSON.stringify({ id: "abc", files: { "": "1a" } }))).toEqual({ id: "abc", files: { "": "1a" } });
	for (const raw of ["@@CORTEX_MANIFEST@@", "", "null", "[]", "{}", JSON.stringify({ id: "abc" }), JSON.stringify({ id: 1, files: {} })]) expect(parseManifest(raw)).toBeUndefined();
	expect(manifestKey(ROOT)).toBe("https://wiki.example/_app/cortex-manifest.json");
	expect(manifestKey(SUB)).toBe("https://example.org/brain/sous/_app/cortex-manifest.json");
});

test("comparer deux manifestes : ajoutés, modifiés, supprimés, identiques", () => {
	const prev = { "": "h0", "wiki/a/": "a1", "api/site/pages/a.json": "d1", "wiki/b/": "b1", "graph.json": "g1" };
	const next = { "": "h0", "wiki/a/": "a2", "api/site/pages/a.json": "d1", "wiki/c/": "c1", "graph.json": "g1" };
	expect(diffManifests(prev, next)).toEqual({ added: ["wiki/c/"], changed: ["wiki/a/"], removed: ["wiki/b/"], same: ["", "api/site/pages/a.json", "graph.json"] });
	// no previous manifest (first installation, older version): everything is to download
	expect(diffManifests(undefined, next)).toEqual({ added: Object.keys(next).sort(), changed: [], removed: [], same: [] });
	// identical: nothing to download
	expect(diffManifests(next, { ...next })).toEqual({ added: [], changed: [], removed: [], same: Object.keys(next).sort() });
	expect(diffManifests(prev, {})).toEqual({ added: [], changed: [], removed: Object.keys(prev).sort(), same: [] });
});

test("api mode: the live /api/site that the site reads is kept as visited, the rest of /api/ is still the network's", () => {
	for (const scope of [ROOT, SUB]) {
		const u = (p: string) => `${scope}${p}`;
		for (const p of [
			"api/site/pages/concepts/a?include=html,md,toc", "api/site/pages/a/b/c", "api/site/home", "api/site/meta", "api/site/tags?limit=1000", "api/site/log?limit=12", "api/site/changes?limit=300",
			"api/site/review?limit=500", "api/site/maintenance?limit=200", "api/site/maintenance/orphans?limit=200", "api/site/paths", "api/site/paths/tour", "api/site/graph/overview", "api/site/graph/area?x0=0",
		]) {
			expect(isSiteApiPath(u(p), scope), p).toBe(true);
			expect(isApiPath(u(p), scope, true), p).toBe(false); // api mode: answered by the service worker
			expect(isApiPath(u(p), scope), p).toBe(true); // static mode: nothing changes
		}
		// not kept: the lists of ids (cards, journey), the sync manifest, the search side, the assistant, the account, the other spaces
		for (const p of [
			"api/site/pages?ids=a,b", "api/site/pages", "api/site/revs?limit=1", "api/site/facets?q=a", "api/site/suggest?q=a", "api/site/graph/nodes?ids=a", "api/site/graph/neighbourhood?id=a",
			"api/search?q=a", "api/ask", "api/me", "api/auth/login/github", "api/spaces", "api/sync", "api/status", "api/site/homes", "api/site/",
		]) {
			expect(isSiteApiPath(u(p), scope), p).toBe(false);
			expect(isApiPath(u(p), scope, true), p).toBe(true);
		}
	}
	expect(isSiteApiPath(`${SUB}api/site/home`, ROOT)).toBe(false); // another scope's path is not this scope's
});

test("api mode: the query is part of the cache key of the live API, not of a page", () => {
	expect(cacheKey(`${ROOT}api/site/log?limit=12#x`, true)).toBe(`${ROOT}api/site/log?limit=12`);
	expect(cacheKey(`${ROOT}api/site/log?limit=200`, true)).not.toBe(cacheKey(`${ROOT}api/site/log?limit=12`, true));
	expect(cacheKey(`${ROOT}search/?q=a`)).toBe(`${ROOT}search/`);
});

test("api mode: the revs of the last sync against the revs now say what to fetch and what to remove", () => {
	const kept = { "concepts/a": "r1", "concepts/b": "r1", "concepts/gone": "r1" };
	const now = { "concepts/a": "r1", "concepts/b": "r2", "concepts/new": "r1" };
	const { added, changed, removed, same } = diffManifests(kept, now);
	expect([...added, ...changed]).toEqual(["concepts/new", "concepts/b"]);
	expect(removed).toEqual(["concepts/gone"]);
	expect(same).toEqual(["concepts/a"]);
	expect(diffManifests(undefined, now).added).toEqual(Object.keys(now).sort()); // never synced: all of it
});

test("api mode: a document path is a wiki page, or not", () => {
	expect(wikiPageId("wiki/concepts/a/")).toBe("concepts/a");
	expect(wikiPageId("/wiki/concepts/a")).toBe("concepts/a");
	expect(wikiPageId("wiki/%C3%A9t%C3%A9/")).toBe("été");
	for (const p of ["", "tags/", "wiki/", "wikis/a/", "api/site/pages/a"]) expect(wikiPageId(p), p).toBeUndefined();
});
