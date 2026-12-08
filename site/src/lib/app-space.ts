import { apiHeaders } from "./app-auth";
import { appSpace, isNativeApp, serverBase, setAppSpace } from "./server-url";

/**
 * The space the app reads on a multi-space instance. The bundled site has no `/s/<name>` in its address, so the space is chosen here and kept
 * (`cortex:space`, see `appSpace`): the visitor's stored one while they may still see it, else the instance's `default`, else the first. No testable
 * SvelteKit here (bun test).
 */
export const chooseSpace = (names: string[], def: unknown, stored: string): string =>
	names.includes(stored) ? stored : typeof def === "string" && names.includes(def) ? def : (names[0] ?? "");

let locked = false;
/** A multi-space instance answered but the visitor may see none of its spaces (signed out, all private): nothing to read, the home asks to sign in. */
export const appLocked = (): boolean => locked;

/**
 * Reads `GET /api/spaces` (with the Bearer) and keeps the space to use. A single-space instance has no such answer (not a 200 with a list): nothing
 * is kept and `/api/site` at its root is used. Offline, the kept one stays. True when the space changed (the pages read so far are of another).
 */
export async function ensureAppSpace(fetcher: typeof fetch = fetch): Promise<boolean> {
	if (!isNativeApp() || !serverBase()) return false;
	const before = appSpace();
	let next: string;
	try {
		const r = await fetcher(`${serverBase()}/api/spaces`, { credentials: "omit", cache: "no-store", headers: apiHeaders(), signal: AbortSignal.timeout(8000) });
		const b = r.ok ? ((await r.json().catch(() => null)) as { spaces?: unknown; default?: unknown } | null) : null;
		if (Array.isArray(b?.spaces)) {
			const names = b.spaces.map((s) => (s as { name?: unknown } | null)?.name).filter((n): n is string => typeof n === "string");
			next = chooseSpace(names, b.default, before);
			locked = !next;
		} else { next = ""; locked = false; }
	} catch { locked = false; return false; }
	setAppSpace(next);
	return next !== before;
}
