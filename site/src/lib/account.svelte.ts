import { untrack } from "svelte";
import { goto, replaceState } from "$app/navigation";
import { resolve } from "$app/paths";
import { page } from "$app/state";
import { api, ApiError } from "./api";
import { ensureAppSpace } from "./app-space";
import { apiHeaders, clearToken, listenForSignIn, signIn, type SignInResult } from "./app-auth";
import { favs } from "./favs.svelte";
import { lang } from "./lang.svelte";
import { reading } from "./reading.svelte";
import { favsKey, joinServer, plan, prefsKey, prefsOf, stateKey, toBody, type SyncState } from "./sync-state";
import { spaceApi, spacePrefix } from "./space";
import { spaces } from "./spaces.svelte";
import { apiCredentials, apiUrl, isNativeApp, serverBase } from "./server-url";
import { theme } from "./theme.svelte";

/**
 * The visitor's account on a `cortex serve` site with sign-in configured (`auth` of cortex.json). On a static site, or when
 * the server is out of reach, `/api/auth/methods` does not answer: `methods` stays empty, nobody is shown any account element
 * and the site works as it always did. Loaded once at start (`init`, from the layout's `onMount`), never blocking a render:
 * `ready` says when `methods` and `me` are known.
 *
 * Preferences (theme, language, reading comfort, favorites) stay local first. Once signed in, the account's state is read once; the first
 * synchronisation of an account sends the local state, later ones apply the server's (favorites: union), then every change
 * goes back as one `PUT` of the whole object, 1.5 s after the last one (see sync-state.ts for the rules). Under `/s/<space>/` the
 * favorites are that space's own: they are read and written at `/s/<space>/api/me/state` (`{ favs }`), the four preferences at the
 * root, each object sent only when its part changed. Without a space prefix, one object as before.
 */
export type Provider = { id: string; label: string };
/** `name` is "" when the provider gave none (the server answers `null`): the views show a generic label then. */
export type Me = { id: string; name: string; email: string; provider: string };
export type AuthNotice = "refused" | "error";

const DEBOUNCE_MS = 1500;
const STATE = "/api/me/state";
/** The favorites are a space's own (the page is under `/s/<space>/`): two objects. */
const apart = () => spacePrefix() !== "";

/** The one place that reads the local stores... */
const collectLocal = (): SyncState => ({ theme: theme.mode, lang: lang.choice, reading: reading.article, comfort: reading.assistant, favs: [...favs.ids] });
/** ...and the one that writes them: only what differs is touched (a language change re-renders the whole layout). */
function applyLocal(next: SyncState) {
	if (next.theme !== theme.mode) theme.set(next.theme);
	if (next.lang !== lang.choice) lang.set(next.lang);
	if (next.reading !== reading.article) reading.setArticle(next.reading);
	if (next.comfort !== reading.assistant) reading.setAssistant(next.comfort);
	favs.replace(next.favs);
}

const isProvider = (p: unknown): p is Provider => !!p && typeof p === "object" && typeof (p as Provider).id === "string" && typeof (p as Provider).label === "string";
const asMe = (m: unknown): Me | null => {
	const o = m as Partial<Record<keyof Me, unknown>> | null;
	return o && typeof o.id === "string" && (typeof o.name === "string" || o.name === null) ? { id: o.id, name: o.name ?? "", email: typeof o.email === "string" ? o.email : "", provider: typeof o.provider === "string" ? o.provider : "" } : null;
};

class Account {
	/** Sign-in methods the server offers; empty on a static site or when none is configured. */
	methods = $state<Provider[]>([]);
	me = $state<Me | null>(null);
	/** `methods` and `me` are known (the page of the account waits for it before saying "not signed in"). */
	ready = $state(false);
	/** Why the last sign-in did not open a session (`?auth=` of the return URL), until the visitor dismisses it. */
	notice = $state<AuthNotice | null>(null);
	private started = false;
	private base: unknown = {}; // what the server holds, to PUT back the keys this front end does not know
	private spaceBase: unknown = {}; // the same for the space's favorites object
	private lastSent = "";
	private lastPrefs = "";
	private lastFavs = "";
	private timer: ReturnType<typeof setTimeout> | undefined;
	private stopWatch: (() => void) | undefined;

	/** The account elements (menu entries, page content) exist: sign-in is configured here, or a session is open. */
	get enabled() { return this.me !== null || this.methods.length > 0; }
	/** Display name of a provider id (the label the server gave it). */
	providerLabel(id: string) { return this.methods.find((p) => p.id === id)?.label ?? id; }

	/** Once per page load, in the browser (after the stores read their local value). */
	async init() {
		if (this.started) return;
		this.started = true;
		if (isNativeApp()) listenForSignIn((r) => void this.signedInByApp(r));
		await this.load();
	}

	/** Reads the sign-in methods and the session. Again in the app once the instance is chosen or changed (`methods` was read from nowhere before). */
	async load() {
		this.stopSync();
		this.ready = false; this.methods = []; this.me = null;
		try {
			const r = await api<{ providers?: unknown }>("/api/auth/methods");
			this.methods = Array.isArray(r.providers) ? r.providers.filter(isProvider) : [];
		} catch { /* a static site answers 404, a server out of reach nothing: no account elements */ }
		if (this.methods.length) {
			try { this.me = asMe(await api("/api/me")); } catch (e) { if (e instanceof ApiError && e.status === 401) this.expire(); } // 401: signed out, and a token the server dropped goes
		}
		this.ready = true;
		if (this.me) void this.startSync();
	}

	/** Reads `?auth=refused|error` (the return of a sign-in that did not open a session), keeps the message and clears it from the URL. */
	takeNotice() {
		const url = new URL(location.href), a = url.searchParams.get("auth");
		if (a !== "refused" && a !== "error") return;
		this.notice = a;
		url.searchParams.delete("auth");
		replaceState(url, page.state);
	}
	dismissNotice() { this.notice = null; }

	/** Leaves for the provider; the server brings the visitor back to the page they are on. In the app the system browser does it and the result comes back through `signedInByApp`. */
	signIn(provider: string) {
		if (isNativeApp()) {
			if (!serverBase()) void goto(resolve("/server")); // no instance chosen yet: the page that asks for it
			else void signIn(provider).then((started) => { if (!started) this.notice = "error"; });
			return;
		}
		const here = new URL(location.href);
		here.searchParams.delete("auth");
		location.assign(apiUrl(`/api/auth/login/${encodeURIComponent(provider)}?return=${encodeURIComponent(here.pathname + here.search + here.hash)}`));
	}

	/** The end of a sign-in of the app (the token is stored when it worked): the account and the spaces are read again, no reload. */
	private async signedInByApp(r: SignInResult) {
		if (!r.ok) { this.notice = r.error; return; }
		this.notice = null;
		try { this.me = asMe(await api("/api/me")); } catch (e) { if (e instanceof ApiError && e.status === 401) this.expire(); }
		if (!this.me) return;
		if (await ensureAppSpace()) { location.assign(resolve("/")); return; } // another space is read: its home, from the start
		void this.startSync(); void spaces.load();
	}

	async signOut() {
		await this.flush();
		try { await api("/api/auth/logout", { method: "POST" }); } catch { /* the reload below shows what the server says */ }
		clearToken();
		location.reload();
	}

	/** The server no longer knows the session (a 401 on any account call): back to signed out, local preferences only. */
	expire() {
		clearToken(); // the app's token is no longer good
		this.me = null;
		this.stopSync();
	}

	/** Deletes the account and everything under it; the caller leaves for the home page. Throws `ApiError`. */
	async remove() {
		this.stopSync();
		await api("/api/me", { method: "DELETE" });
		this.me = null; // the sign-in methods stay: the visitor may open a new account
	}

	// ---- preferences synchronisation ---------------------------------------------------------------------------------

	private async startSync() {
		let server: unknown, spaceState: unknown = {};
		try {
			server = await api(STATE);
			if (apart()) spaceState = await api(spaceApi(STATE));
		} catch (e) { if (e instanceof ApiError && e.status === 401) this.expire(); return; }
		const { apply, push } = plan(collectLocal(), apart() ? joinServer(server, spaceState) : server);
		this.base = server;
		this.spaceBase = spaceState;
		this.lastSent = push ? "" : stateKey(apply);
		this.lastPrefs = push ? "" : prefsKey(apply);
		this.lastFavs = push ? "" : favsKey(apply);
		applyLocal(apply);
		if (push) await this.flush();
		// only now: watching before the server's state is applied would send this browser's defaults over it
		const stop = $effect.root(() => {
			$effect(() => {
				const key = stateKey(collectLocal());
				untrack(() => this.schedule(key));
			});
		});
		const leave = () => void this.flush(true);
		addEventListener("pagehide", leave);
		this.stopWatch = () => { stop(); removeEventListener("pagehide", leave); };
	}

	private stopSync() {
		clearTimeout(this.timer);
		this.stopWatch?.();
		this.stopWatch = undefined;
	}

	private schedule(key: string) {
		clearTimeout(this.timer);
		if (key !== this.lastSent) this.timer = setTimeout(() => void this.flush(), DEBOUNCE_MS);
	}

	/** Sends the current state now if it differs from the last one sent (`leaving`: the page is going away). */
	private async flush(leaving = false) {
		clearTimeout(this.timer);
		if (!this.me) return;
		const state = collectLocal(), key = stateKey(state);
		if (key === this.lastSent) return;
		const put = (url: string, body: unknown) => fetch(apiUrl(url), { method: "PUT", credentials: apiCredentials(), headers: apiHeaders({ "content-type": "application/json" }), body: JSON.stringify(body), keepalive: leaving });
		try {
			if (!apart()) {
				const body = toBody(this.base, state);
				await put(STATE, body).then((r) => {
					if (r.status === 401) this.expire(); // the session ended: back to local only
					else if (r.ok) { this.lastSent = key; this.base = body; }
				});
				return;
			}
			// two objects: each is sent only if its part changed, so a favorite never rewrites the preferences (nor the reverse)
			let ok = true;
			const prefs = prefsKey(state), favs = favsKey(state);
			if (prefs !== this.lastPrefs) {
				const body = toBody(this.base, prefsOf(state)), r = await put(STATE, body);
				if (r.status === 401) { this.expire(); return; }
				if (r.ok) { this.lastPrefs = prefs; this.base = body; } else ok = false;
			}
			if (favs !== this.lastFavs) {
				const body = toBody(this.spaceBase, { favs: state.favs }), r = await put(spaceApi(STATE), body);
				if (r.status === 401) { this.expire(); return; }
				if (r.ok) { this.lastFavs = favs; this.spaceBase = body; } else ok = false;
			}
			if (ok) this.lastSent = key;
		} catch { /* offline: the next change tries again */ }
	}
}

export const account = new Account();
