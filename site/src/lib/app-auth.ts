import { isNativeApp, serverBase, TOKEN_KEY } from "./server-url";

/**
 * The app's sign-in (see `src/account-api.ts`): the system browser opens `<instance>/api/auth/login/<provider>?app_challenge=<c>`, the callback sends it back to
 * `com.fmatsos.cortex://auth?code=<code>` (or `?error=refused|error`), the app swaps the code and its verifier for a session token at `POST /api/auth/app/token`, and
 * every call to the instance then carries `Authorization: Bearer <token>` (no cookie crosses origins). The Capacitor plugins are reached through `window.Capacitor.Plugins`,
 * never imported: the site is bundled where only its own dependencies exist. No SvelteKit here (testable by bun test).
 */
export type SignInResult = { ok: true } | { ok: false; error: "refused" | "error" };
type Plugins = {
	Browser?: { open(o: { url: string }): Promise<void>; close(): Promise<void> };
	App?: { addListener(event: "appUrlOpen", cb: (e: { url: string }) => void): unknown }; // the legacy `window.Capacitor.Plugins` object returns the handle itself, not a Promise
};
const plugins = (): Plugins | undefined => (typeof window === "undefined" ? undefined : (window as { Capacitor?: { Plugins?: Plugins } }).Capacitor?.Plugins);

/** The verifier of the flow in progress, kept for the case the WebView is recreated while the browser is open. */
const PENDING = "cortex:app-signin";
const SCHEME = "com.fmatsos.cortex:";
export const SIGN_IN_TIMEOUT_MS = 120_000;

/** The session token of the app ("" when signed out). Android app-private storage for now, a secure-storage plugin later. Never throws: storage may be unavailable. */
export function token(): string {
	try { return localStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; }
}
export function setToken(value: string) {
	try { localStorage.setItem(TOKEN_KEY, value); } catch { /* storage unavailable: the session lasts until the next launch only */ }
}
export function clearToken() {
	try { localStorage.removeItem(TOKEN_KEY); } catch { /* nothing kept */ }
}

/** Headers of a call to the instance: `extra` plus `Authorization: Bearer <token>` once the app has one. The web never sends it (the cookie is the session there). */
export function apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
	const bearer = serverBase() ? token() : "";
	return bearer ? { ...extra, authorization: `Bearer ${bearer}` } : extra;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** A PKCE verifier: 43 random bytes, base64url (58 characters; the server takes 43 to 128). */
export const makeVerifier = (): string => base64url(crypto.getRandomValues(new Uint8Array(43)));
/** The S256 challenge of a verifier: base64url of its SHA-256 (43 characters), as `pkceChallenge` of src/accounts.ts. */
export async function challengeOf(verifier: string): Promise<string> {
	return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/** What the browser's return to the app says: `com.fmatsos.cortex://auth?code=…` or `?error=…`; anything else (another scheme or host, no answer) is not for the flow. */
export function parseAuthUrl(url: string): { code: string } | { error: "refused" | "error" } | undefined {
	let u: URL;
	try { u = new URL(url); } catch { return undefined; }
	if (u.protocol !== SCHEME || u.hostname !== "auth" || (u.pathname !== "" && u.pathname !== "/")) return undefined;
	const error = u.searchParams.get("error"), code = u.searchParams.get("code");
	if (error) return { error: error === "refused" ? "refused" : "error" };
	return code && code.length <= 200 ? { code } : undefined;
}

// One flow at a time: a new `signIn` replaces the one pending. Cleared on success, error and timeout.
let verifier = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let onDone: ((r: SignInResult) => void) | undefined;
let listeningOn: unknown;

function keep(value = "") {
	try { if (value) sessionStorage.setItem(PENDING, value); else sessionStorage.removeItem(PENDING); } catch { /* the in-memory verifier is enough unless the WebView is recreated */ }
}
function kept(): string {
	try { return sessionStorage.getItem(PENDING) ?? ""; } catch { return ""; }
}

function settle(r: SignInResult) {
	clearTimeout(timer);
	timer = undefined; verifier = ""; keep();
	const browser = plugins()?.Browser;
	if (browser) void Promise.resolve().then(() => browser.close()).catch(() => {}); // a no-op on Android: the tab is already behind the app
	onDone?.(r);
}

async function onUrl(url: string, fetcher: typeof fetch) {
	const answer = parseAuthUrl(url), v = verifier || kept();
	if (!answer || !v) return; // not for us, or no flow: a stale link
	clearTimeout(timer);
	verifier = ""; keep(); // the code is single use: a second delivery of the same link does nothing
	if ("error" in answer) return settle({ ok: false, error: answer.error });
	try {
		const r = await fetcher(`${serverBase()}/api/auth/app/token`, { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: answer.code, verifier: v }) });
		const body = (await r.json()) as { token?: unknown };
		if (!r.ok || typeof body.token !== "string" || !body.token) throw new Error(`HTTP ${r.status}`);
		setToken(body.token);
		settle({ ok: true });
	} catch { settle({ ok: false, error: "error" }); }
}

/** Once at app start: `done` hears how each flow ends. Only in the app (the plugin exists there); the link may also come while the WebView was recreated. */
export function listenForSignIn(done: (r: SignInResult) => void, fetcher: typeof fetch = fetch) {
	onDone = done;
	const app = plugins()?.App;
	if (!app || listeningOn === app) return;
	listeningOn = app;
	try { void Promise.resolve(app.addListener("appUrlOpen", (e) => void onUrl(e.url, fetcher))).catch(() => { listeningOn = undefined; }); } // a handle or a Promise of one; a throw or a rejection must not break the caller
	catch { listeningOn = undefined; }
}

/** Opens the provider's sign-in in the system browser. False when it cannot start (not the app, no instance chosen, no Browser plugin); the end of the flow goes to `listenForSignIn`'s callback, an unanswered one after `timeoutMs`. */
export async function signIn(provider: string, timeoutMs = SIGN_IN_TIMEOUT_MS): Promise<boolean> {
	const base = serverBase(), browser = plugins()?.Browser;
	if (!isNativeApp() || !base || !browser) return false;
	const v = makeVerifier();
	try { await browser.open({ url: `${base}/api/auth/login/${encodeURIComponent(provider)}?app_challenge=${await challengeOf(v)}` }); } catch { return false; }
	clearTimeout(timer);
	verifier = v; keep(v);
	timer = setTimeout(() => settle({ ok: false, error: "error" }), timeoutMs);
	return true;
}
