/**
 * What another Android app shares to Cortex (a link, a text, files, or a text selected in any app): the native `ShareIn` plugin (android/.../ShareInPlugin.java)
 * hands it over, this module turns it into the starting state of the panel of the Add page and reaches the plugin through `window.Capacitor.Plugins`, never
 * imported (the site is bundled where only its own dependencies exist, as app-auth.ts). Every bridge function is a no-op outside the app. No SvelteKit here
 * (testable by bun test).
 */
export type IncomingFile = { name: string; type: string; path: string };
/** What the plugin delivers: `id` tells a share from another (the same one can arrive twice, as the pending share and as the event), `skipped` names the files it left out (too many, too big, unreadable). */
export type RawShare = { id?: number; title?: string; text?: string; url?: string; files?: IncomingFile[]; skipped?: string[] };
export type Incoming = { id: number; title: string; url: string; text: string; files: IncomingFile[]; skipped: string[]; walled: boolean; host: string };

// Sites whose pages need a login: the link alone gives nothing, so the post's text is asked for instead (the same list as the share page of scripts/share-server.ts, plus LinkedIn)
const WALLED = /(^|\.)(facebook\.com|fb\.watch|reddit\.com|redd\.it|instagram\.com|threads\.net|x\.com|twitter\.com|linkedin\.com|lnkd\.in)$/;
const URL_ALONE = /^https?:\/\/\S+$/i;
// the link an Android app appends to the text it shares ("Great post https://..."): the last word, when it is one
const URL_AT_END = /(?:^|\s)(https?:\/\/\S+)$/i;

const hostOf = (link: string): string => { try { return new URL(link).hostname; } catch { return ""; } };

/**
 * The panel's initial state. The link is the explicit `url`, else a text that is only an address, else an address at the end of the text (taken out of it:
 * an Android share repeats it there); a link inside a longer text stays in it. `walled`: the link is of a site that needs a login and there is no text to keep instead.
 */
export function parseIncoming(raw: RawShare, id = raw.id ?? 0): Incoming {
	const text0 = (raw.text ?? "").trim();
	let link = (raw.url ?? "").trim(), text = text0;
	if (!link) {
		if (URL_ALONE.test(text0)) { link = text0; text = ""; }
		else { const m = text0.match(URL_AT_END); if (m) { link = m[1]; text = text0.slice(0, text0.length - link.length).trim(); } }
	} else if (text0.endsWith(link)) text = text0.slice(0, text0.length - link.length).trim(); // the explicit link repeated at the end of the text
	const host = hostOf(link);
	return { id, title: (raw.title ?? "").trim(), url: link, text, files: (raw.files ?? []).filter((f) => f && typeof f.path === "string" && f.path), skipped: raw.skipped ?? [], walled: !!link && WALLED.test(host) && !text, host };
}

/** Is there anything to show or send. */
export const hasContent = (s: Incoming): boolean => !!(s.url || s.text || s.files.length || s.skipped.length);

type ShareIn = { getPending(): Promise<{ share?: RawShare }>; consume(): Promise<unknown>; addListener(event: "shareReceived", cb: (s: RawShare) => void): unknown };
type Cap = { Plugins?: { ShareIn?: ShareIn }; convertFileSrc?: (path: string) => string };
const cap = (): Cap | undefined => (typeof window === "undefined" ? undefined : (window as { Capacitor?: Cap }).Capacitor);
const plugin = (): ShareIn | undefined => cap()?.Plugins?.ShareIn;

let listeningOn: unknown;
/**
 * Once at app start: `onShare` hears the share pending at launch (a cold start by the share) and each one received after. The same share can come twice (the
 * retained event and `getPending`): the caller tells them apart by `id`. A plugin that is missing or throws changes nothing (an older APK, a browser).
 */
export function listenForShares(onShare: (raw: RawShare) => void) {
	const p = plugin();
	if (!p || listeningOn === p) return;
	listeningOn = p;
	try {
		void Promise.resolve(p.addListener("shareReceived", (s) => { if (s) onShare(s); })).catch(() => { listeningOn = undefined; });
		void p.getPending().then((r) => { if (r?.share) onShare(r.share); }).catch(() => {});
	} catch { listeningOn = undefined; }
}

/** The native side may forget the share (and delete its copies of the files): sent, or ignored. */
export async function consumeShare(): Promise<void> {
	try { await plugin()?.consume(); } catch { /* the next launch delivers it again: the visitor can ignore it then */ }
}

/** The files as `File`s, in the order received, each under its original name: the copies live in the app's cache, read through the WebView's own file route. `failed` names those that could not be read. */
export async function readFiles(files: IncomingFile[], fetcher: typeof fetch = fetch): Promise<{ files: File[]; failed: string[] }> {
	const out: File[] = [], failed: string[] = [], convert = cap()?.convertFileSrc ?? ((p: string) => p);
	for (const f of files) {
		try {
			const r = await fetcher(convert(f.path));
			if (!r.ok) throw new Error(String(r.status));
			out.push(new File([await r.blob()], f.name, { type: f.type || undefined }));
		} catch { failed.push(f.name); }
	}
	return { files: out, failed };
}
