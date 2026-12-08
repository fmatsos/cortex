/**
 * Where the site's API is. On the web it is the site's own origin (relative URLs: `serverBase()` is empty and nothing changes). In the
 * mobile app (Capacitor) the site is bundled and runs on `https://localhost` / `capacitor://localhost`, so the calls go to the instance
 * the visitor chose (the server page, `cortex:server` in the browser's storage). No SvelteKit here (testable by bun test).
 */
/** Version of the server's API this app speaks (`GET /api/version` answers `api`): bump with `API_VERSION` of src/app-api.ts on a breaking change. */
export const APP_API = 1;
const KEY = "cortex:server";
/** The app's session token (see app-auth.ts); here only so that changing the instance can drop it. */
export const TOKEN_KEY = "cortex:token";
/** The space the app reads on a multi-space instance (the pathname of the bundled site never says it: see `spacePrefix` of space.ts). Belongs to the instance, like the token. */
export const SPACE_KEY = "cortex:space";
const ASKED = "cortex:server-asked";
const APP_ORIGINS = ["https://localhost", "capacitor://localhost"];

/** Are we in the mobile app? */
export const isNativeApp = (): boolean =>
	typeof window !== "undefined" && (!!(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() || (typeof location !== "undefined" && APP_ORIGINS.includes(location.origin)));

/** An instance URL as it is kept: `http(s)` only, no trailing slash, nothing after the path; "" when it is none. */
export function normalizeServerUrl(input: string): string {
	try {
		const u = new URL(input.trim());
		if (u.protocol !== "http:" && u.protocol !== "https:") return "";
		return (u.origin + u.pathname).replace(/\/+$/, "");
	} catch { return ""; }
}

/** The instance the app talks to; "" on the web (and in the app until one is chosen). Never throws: storage may be unavailable. */
export function serverBase(): string {
	if (!isNativeApp()) return "";
	try { return normalizeServerUrl(localStorage.getItem(KEY) ?? ""); } catch { return ""; }
}
/** Keeps the chosen instance; "" forgets it. The session token belongs to the instance that issued it: another instance drops it, the same one keeps it. Returns the normalised URL. */
export function setServerBase(url: string): string {
	const base = normalizeServerUrl(url);
	try {
		if (base !== normalizeServerUrl(localStorage.getItem(KEY) ?? "")) { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(SPACE_KEY); }
		if (base) localStorage.setItem(KEY, base); else localStorage.removeItem(KEY);
	} catch { /* storage unavailable: the choice lasts until the next launch only */ }
	return base;
}

/** The space kept for the instance of the app ("" on the web, and in the app when none: a single-space instance, `/api/site` at its root). */
export function appSpace(): string {
	if (!serverBase()) return "";
	try { return /^[a-z0-9][a-z0-9-]{0,39}$/.test(localStorage.getItem(SPACE_KEY) ?? "") ? localStorage.getItem(SPACE_KEY)! : ""; } catch { return ""; }
}
export function setAppSpace(name: string) {
	try { if (name) localStorage.setItem(SPACE_KEY, name); else localStorage.removeItem(SPACE_KEY); } catch { /* storage unavailable: the choice lasts until the next launch only */ }
}

/** True once, at the first launch of the app that has no instance yet: the layout (mounted once per launch) then opens the server page. Remembered (`cortex:server-asked`) so a visitor who leaves it is not sent back; without storage nothing can be remembered, nor an instance saved. */
export function takeFirstLaunch(): boolean {
	if (!isNativeApp() || serverBase()) return false;
	try { if (localStorage.getItem(ASKED)) return false; localStorage.setItem(ASKED, "1"); } catch { /* no storage: asked at each launch */ }
	return true;
}

/** URL of a server path (`/api/…`, `/share/api`, `/s/<space>/api/…`); a URL already absolute (built by `spaceApi`) is left as it is. */
export const apiUrl = (path: string): string => (/^https?:/.test(path) ? path : serverBase() + path);
/** `omit` once the server is another origin (the app's session is a Bearer token, see `apiHeaders` of app-auth.ts: no cookie crosses origins), `same-origin` otherwise. */
export const apiCredentials = (): RequestCredentials => (serverBase() ? "omit" : "same-origin");

export type InstanceCheck = { state: "ok"; version: string; api: number } | { state: "instance-old" | "app-old"; api: number } | { state: "unreachable" };
/** Asks `GET <url>/api/version` and compares its `api` with `APP_API`: an older server cannot serve this app, a newer one needs a newer app. */
export async function checkInstance(url: string, fetcher: typeof fetch = fetch): Promise<InstanceCheck> {
	try {
		const r = await fetcher(`${url}/api/version`, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000) });
		const v = (await r.json()) as { version?: unknown; api?: unknown };
		if (!r.ok || typeof v.api !== "number" || typeof v.version !== "string") return { state: "unreachable" };
		return v.api < APP_API ? { state: "instance-old", api: v.api } : v.api > APP_API ? { state: "app-old", api: v.api } : { state: "ok", version: v.version, api: v.api };
	} catch { return { state: "unreachable" }; }
}
