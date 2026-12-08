// Api mode: the app bundle is built once, from a fixture, then pointed at any instance, so the instance's language, the language of its
// text and its optional notions (`review`, `drafts`) are read from `meta` at boot instead of the build-time defines. The defines stay the
// initial value (a `cortex serve` build bakes the right ones). Applied before the first render: none of these is reactive.
import { features } from "./features";
import { contentLang, defaultLocale, setInstance } from "./i18n/index";
import { refreshValues } from "./query";
import { spaceApi } from "./space";
import { storageKey } from "./storage";

export type RuntimeMeta = { locale?: string; contentLang?: string; features?: { review?: boolean; drafts?: boolean } };

export const applyMeta = (m: RuntimeMeta) => {
	setInstance(m.locale ?? "", m.contentLang ?? "");
	if (m.features) { features.review = !!m.features.review; features.drafts = !!m.features.drafts; refreshValues(); }
};

/** Last `meta` kept per instance and space (the URL holds both): what an offline start, or one with a slow server, uses. */
const keep = (m: RuntimeMeta) => ({ locale: m.locale, contentLang: m.contentLang, features: m.features });
export const storedMeta = (key: string, storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): RuntimeMeta | undefined => {
	try { const v = JSON.parse(storage?.getItem(key) ?? "null"); return v && typeof v === "object" ? v : undefined; } catch { return undefined; }
};

export const META_WAIT_MS = 3000;
/** Reads `meta` (`read`: the site source's; a slow server counts as none, after `META_WAIT_MS`), applies it and keeps it; failing that, applies the kept one. Never throws. */
export async function bootMeta(read: () => Promise<RuntimeMeta | undefined>, wait = META_WAIT_MS): Promise<void> {
	let key = "";
	try {
		key = storageKey(`meta@${spaceApi("/api/site/meta")}`);
		const m = await Promise.race([read(), new Promise<undefined>((r) => setTimeout(r, wait))]);
		if (m) { applyMeta(m); try { localStorage.setItem(key, JSON.stringify(keep(m))); } catch { /* no storage: nothing kept */ } return; }
	} catch { /* offline or refused: the kept copy below */ }
	const kept = key ? storedMeta(key) : undefined;
	if (kept) applyMeta(kept);
}

/** The instance was changed while the site is open (the server page of the app): reads the new one's `meta`; true when the site was rendered with other values, which only a reload puts right. */
export async function reloadNeeded(read: () => Promise<RuntimeMeta | undefined>): Promise<boolean> {
	const now = () => JSON.stringify([defaultLocale, contentLang, features.review, features.drafts]), before = now();
	await bootMeta(read);
	return now() !== before;
}
