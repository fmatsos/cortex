import { goto } from "$app/navigation";
import { toRoute } from "#lib/links.js";
import { fold } from "#lib/fold.js";
import type { IconName } from "#lib/icons.js";
import { parseQuery, questionLike } from "#lib/query.js";
import { type Engine, esc, highlight, search as searchIndex, suggest } from "#lib/search-client.js";
import { semanticOnly, type Row } from "#lib/server-search.js";
import { search } from "#lib/search-state.svelte.js";
import { assistant } from "#lib/assistant.svelte.js";
import { favs } from "#lib/favs.svelte.js";
import { theme } from "#lib/theme.svelte.js";
import { lang } from "#lib/lang.svelte.js";
import { defaultLocale, LOCALE_NAMES, t } from "#lib/i18n/index.js";
import type { SearchDoc } from "#lib/types.js";

/**
 * The model of the command palette: recent searches, filters (#tag, type:, status:, is:), terms, pages, then general commands. A plain
 * function of what the field holds and the engine knows (the state it reads is reactive: call it from a `$derived`); the options act through
 * the callbacks of `PaletteEnv`, so that the component keeps the field, the focus and the panel.
 */
export type Item = {
	key: string; kind: "recent" | "filter" | "term" | "page" | "command" | "all" | "ask"; group?: string; icon?: IconName; html: string; sub?: string; snippet?: string; note?: string; doc?: SearchDoc;
	run: (newTab?: boolean) => void;
};
export type PaletteEnv = {
	open: boolean;
	/** On the results page the full list is displayed already: the palette only suggests. */
	live: boolean;
	value: string;
	engine?: Engine;
	/** Pages found by meaning (`cortex serve` only), for the query they answer. */
	semantic?: { q: string; rows: Row[] };
	setValue(v: string): void;
	/** Focus back to the field, no option active. */
	refocus(): void;
	deactivate(): void;
	close(): void;
	submit(): void;
	openPage(d: SearchDoc, newTab?: boolean): void;
	toAssistant(): void;
};

const GO = (to: string) => () => goto(to);
const commandsOf = (env: PaletteEnv): Item[] => ([
	["c:home", "home", t("cmd.home"), GO(toRoute("/"))],
	["c:favs", "favorites", t("cmd.favs"), GO(`${toRoute("/search")}?q=is%3Afav`)],
	["c:graph", "graph", t("cmd.graph"), GO(toRoute("/graph"))],
	["c:tags", "tags", t("cmd.tags"), GO(toRoute("/tags"))],
	["c:log", "journal", t("cmd.log"), GO(toRoute("/log"))],
	["c:theme", theme.mode === "dark" ? "moon" : theme.mode === "light" ? "sun" : "system", t("cmd.theme", { current: theme.label }), () => theme.cycle()],
	["c:lang", "language", t("cmd.lang", { current: lang.choice === "system" ? t("lang.default", { name: LOCALE_NAMES[defaultLocale] }) : LOCALE_NAMES[lang.choice] }), () => lang.cycle()],
] as [string, IconName, string, () => void][]).map(([key, icon, label, go]) => ({ key, kind: "command" as const, group: t("palette.commands"), icon, html: esc(label), run: () => { if (key !== "c:theme" && key !== "c:lang") env.close(); go(); } }));

export function paletteItems(env: PaletteEnv): Item[] {
	if (!env.open) return [];
	const { live, value, engine, semantic } = env;
	const out: Item[] = [];
	const q = value.trim();
	const has = (id: string) => favs.has(id);
	const commands = commandsOf(env);
	const filter = (f: { label: string; insert: string; count?: number; hint?: string }): Item => ({
		key: `f:${f.insert}`, kind: "filter", group: t("palette.filters"), icon: "filter", html: esc(f.label),
		sub: f.count !== undefined ? t("common.pages", { count: f.count }) : f.hint,
		run: () => { env.setValue(f.insert); env.refocus(); },
	});
	if (!q) {
		// knowledge access first (recent, filters), general commands in a secondary group
		if (search.recent.length) {
			for (const r of search.recent) out.push({ key: `r:${r}`, kind: "recent", group: t("home.recent"), icon: "recent", html: esc(r), run: () => { env.setValue(r); env.deactivate(); env.submit(); } });
			out.push({ key: "r-clear", kind: "command", group: t("home.recent"), icon: "clear", html: esc(t("home.recent.clear")), run: () => { search.forget(); env.refocus(); } });
		}
		if (engine) out.push(...suggest(engine, "", has).filters.map(filter));
		if (!live) out.push(...commands);
		return out;
	}
	// search and questions are apart: Enter searches; the assistant is offered as one more item (choosing it opens the panel with
	// the text as a draft, nothing is sent). A phrase that reads as a question gets it first; any other text gets it after the
	// suggestions, so ArrowDown still lands on the search first (Ctrl+Enter reaches the assistant from the field in both cases).
	const ask: Item | undefined = assistant.api ? {
		key: "ask", kind: "ask", group: t("assistant.title"),
		html: esc(t("assistant.askThis")), snippet: esc(`« ${q} »`),
		sub: assistant.pending ? t("assistant.busy") : undefined,
		run: () => env.toAssistant(),
	} : undefined;
	const askFirst = !!ask && questionLike(q);
	if (ask && askFirst) out.push(ask);
	if (!engine) { if (ask && !askFirst) out.push(ask); return out; }
	const { filters, terms, titles } = suggest(engine, value, has);
	out.push(...filters.map(filter));
	for (const term of terms) out.push({ key: `t:${term}`, kind: "term", group: t("palette.terms"), icon: "search", html: esc(term), run: () => { env.setValue(term); env.refocus(); } });
	const seen = new Set<string>();
	const page = (d: SearchDoc, html: string, snippet?: string) => {
		if (seen.has(d.id) || seen.size >= 6) return;
		seen.add(d.id);
		out.push({ key: `p:${d.id}`, kind: "page", group: t("palette.pages"), html, snippet, doc: d, run: (newTab) => env.openPage(d, newTab) });
	};
	const { hits, total } = live ? { hits: [], total: 0 } : searchIndex(engine, value, has, 6);
	const found = new Map(hits.map((h) => [h.doc.id, h.snippet]));
	for (const d of titles) page(d, esc(d.title), found.get(d.id) ?? esc(d.description));
	for (const h of hits) page(h.doc, h.title, h.snippet);
	// found by meaning only, after the local pages (never among them, never before): an arrow key in progress stays on its row
	if (!live && semantic?.q === q) {
		const p = parseQuery(q);
		for (const r of semanticOnly(semantic.rows, seen)) {
			seen.add(r.doc.id);
			out.push({ key: `p:${r.doc.id}`, kind: "page", group: t("palette.pages"), html: highlight(r.doc.title, p), snippet: highlight(r.hit.extract, p), note: t("search.match.semantic"), doc: r.doc, run: (newTab) => env.openPage(r.doc, newTab) });
		}
	}
	const toks = fold(q).split(/\s+/);
	if (!live) for (const c of commands) if (toks.every((w) => fold(c.html).includes(w))) out.push(c);
	if (ask && !askFirst) out.push(ask);
	// always visible access (sticky footer) to the full list, with its exact total
	if (total > 0) out.push({ key: "all", kind: "all", html: esc(t("palette.all", { q })), sub: t("common.pages", { count: total }), run: () => env.submit() });
	return out;
}
