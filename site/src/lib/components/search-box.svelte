<script lang="ts">
	import { onMount, tick, untrack } from "svelte";
	import { goto } from "$app/navigation";
	import PalettePanel from "#lib/components/search/palette-panel.svelte";
	import SearchField from "#lib/components/search/search-field.svelte";
	import { paletteItems } from "#lib/components/search/palette-items.js";
	import { paletteKeys } from "#lib/components/search/palette-keys.js";
	import { PanelLayout } from "#lib/components/search/palette-layout.svelte.js";
	import { favs } from "#lib/favs.svelte.js";
	import { toPage, toRoute } from "#lib/links.js";
	import { parseQuery, wantsFav, withPassage } from "#lib/query.js";
	import { API, siteSource } from "#lib/data/source.js";
	import { cardOf, cardsOf } from "#lib/page-cards.js";
	import { type Engine, type FilterSuggestion, loadEngine } from "#lib/search-client.js";
	import { cachedHybrid, hybrid, probe, rows as serverRows, rowsFrom, sendable, serverAsks, TYPING_MS, usesFav, worthAsking, type Row } from "#lib/server-search.js";
	import { search } from "#lib/search-state.svelte.js";
	import { assistant } from "#lib/assistant.svelte.js";
	import { t } from "#lib/i18n/index.js";
	import type { SearchDoc } from "#lib/types.js";

	// Command palette: recent searches, filters (#tag, type:, status:, is:), terms, pages, then general commands.
	// The query is that of the shared state (`search.q`): the header field, the large home field and that of /search/ are
	// a single search. variant "main": large page field; "header": compact header field.
	// live: on the results page, where the full list is already displayed, the dropdown only offers suggestions.
	// wide: the panel spans the nearest positioned ancestor (the site header) instead of the field
	// The pieces: the field (components/search/search-field), the options' model (palette-items), the keyboard (palette-keys), the
	// room on screen (palette-layout) and the panel (palette-panel); this component holds the state they share.
	let { variant = "header", live = false, wide = false, class: className = "" }: { variant?: "header" | "main"; live?: boolean; wide?: boolean; class?: string } = $props();
	const main = $derived(variant === "main");

	let engine = $state<Engine>();
	let open = $state(false);
	let active = $state(-1);
	let input = $state<HTMLInputElement | null>(null);
	let wrap = $state<HTMLElement | null>(null);
	let mac = $state(false);
	let notice = $state("");
	let failed = $state(false); // the search index could not be loaded
	// pages found by meaning (`cortex serve` only): added after the local pages, once typing pauses; null for the query they answer
	let semantic = $state<{ q: string; rows: Row[] }>();
	// api mode: the server's suggestions for the input they answer (no local index)
	let suggestion = $state<{ q: string; filters: FilterSuggestion[]; terms: string[]; titles: SearchDoc[] }>();
	const layout = new PanelLayout();
	const uid = $props.id(); // stable identifier: the prerendered HTML is identical on every export
	const listId = `sb-${uid}`;
	const value = $derived(search.q);
	const setValue = (v: string) => { search.q = v; };

	onMount(() => { mac = /mac|iphone|ipad/i.test(navigator.platform); });
	// this field is the one that Ctrl+K and "/" activate as long as it is on screen
	$effect(() => (input ? search.register(input) : undefined));
	const warm = () => { if (API) return; failed = false; loadEngine().then((e) => (engine = e), () => (failed = true)); };
	const abs = (rel: string) => new URL(rel, location.href).href;
	let flashTimer: ReturnType<typeof setTimeout>;
	const flash = (m: string) => { notice = m; clearTimeout(flashTimer); flashTimer = setTimeout(() => (notice = ""), 1800); };
	onMount(() => () => clearTimeout(flashTimer));

	$effect(() => (open ? layout.track(() => wrap) : undefined));

	const items = $derived(paletteItems({
		open, live, value, engine, semantic, suggestion, setValue,
		refocus: () => { active = -1; input?.focus(); },
		deactivate: () => { active = -1; },
		close: () => { open = false; },
		submit: () => submit(),
		openPage: (d, newTab) => open_(d, newTab),
		toAssistant: () => toAssistant(),
	}));

	// Typing pauses (~250 ms): the server's hybrid results (no judge), when it has the API. The previous request is cancelled; offline or
	// on any error, nothing is said. The panel's own pages come first and stay: the new ones only add at the end of the page group.
	const accept = async (q: string, res: Awaited<ReturnType<typeof hybrid>>) => {
		if (API) await cardsOf(res.hits.map((h) => h.id)); // no local index: the hits' pages are read by id
		if ((!engine && !API) || !open || value.trim() !== q) return;
		const keep = cur?.key; // the active option stays the same option, wherever the list now puts it
		const p = parseQuery(q);
		semantic = { q, rows: engine ? serverRows(engine, p, res, favs.has) : rowsFrom((id) => { const doc = cardOf(id); return doc && { doc }; }, p, res, favs.has) };
		if (keep) { const i = items.findIndex((x) => x.key === keep); if (i >= 0) active = i; }
	};
	$effect(() => {
		const q = value.trim();
		if (live || !open || (!engine && !API) || !q || !(API ? serverAsks(parseQuery(q)) : worthAsking(q))) return;
		const ctl = new AbortController();
		// api mode: the visitor's favourites go with a query that has `is:fav`, so that the server evaluates it (and the answer is cached for that list)
		const fav = API && usesFav(parseQuery(q)) ? sendable(favs.ids) : undefined;
		const cached = cachedHybrid(q, fav);
		const run = async () => {
			try {
				if (!cached && !API && !(await probe())) return;
				const res = cached ?? (await hybrid(q, ctl.signal, fetch, fav));
				if (!ctl.signal.aborted) await untrack(() => accept(q, res));
			} catch { /* offline, cancelled or failing server: the local results are the answer */ }
		};
		const id = cached ? undefined : setTimeout(run, TYPING_MS);
		if (cached) void run();
		return () => { clearTimeout(id); ctl.abort(); };
	});

	// Api mode: filters, vocabulary terms and titles come from the server (`suggest`), once typing pauses; a stale answer is never shown (it is for another input).
	// The favourites go with it (the `is:` values count them). Offline or failing: the palette keeps what it has.
	$effect(() => {
		const q = value;
		if (!API || !open || !q.trim() || q.length > 500) return;
		const fav = sendable(favs.ids);
		let stale = false;
		const id = setTimeout(async () => {
			try {
				const s = await siteSource().suggest(q, fetch, fav), titles = await cardsOf(s.titles.map((x) => x.id));
				if (!stale) suggestion = { q, filters: s.filters, terms: s.terms, titles };
			} catch { /* offline or failing server */ }
		}, TYPING_MS);
		return () => { clearTimeout(id); stale = true; };
	});

	/**
	 * The assistant, opened on the typed text as a draft (never sent: the visitor confirms with Enter in the panel). On the results page,
	 * where the scope of the search is in view, it goes with the question: the assistant's own control then shows it.
	 */
	const toAssistant = () => { open = false; active = -1; assistant.prefill(value, live ? search.context : undefined); };
	/** Ctrl/Cmd+Enter: the typed text goes to the assistant right away (one question at a time: a pending one only gets the draft). */
	const askNow = () => {
		const q = value.trim();
		open = false;
		active = -1;
		if (assistant.pending) assistant.prefill(q); else assistant.ask(q);
	};

	/** Opens a page; the query goes with it (`?q=`) so that the article highlights and offers the found passage. */
	function open_(d: SearchDoc, newTab?: boolean) {
		const href = withPassage(toPage(d.id), value);
		search.remember(value);
		open = false;
		if (newTab) window.open(abs(href), "_blank", "noopener"); else goto(href);
	}
	// Enter: the search (a question goes to the assistant through its own item)
	const submit = () => {
		open = false;
		active = -1;
		const q = value.trim();
		if (!q) return;
		search.remember(q);
		search.validated = q;
		if (!live) goto(`${toRoute("/search")}?q=${encodeURIComponent(q)}`);
	};
	const copy = async (d: SearchDoc) => {
		try { await navigator.clipboard.writeText(abs(withPassage(toPage(d.id), value))); flash(t("common.linkCopied")); } catch { flash(t("common.copyFailed")); }
	};
	// message in place of an empty list (in the palette only: the results page shows its own)
	const state = $derived.by(() => {
		if (live || !open || !value.trim()) return undefined;
		if (failed) return "error";
		if (!engine && !API) return "loading";
		if (items.some((i) => i.kind !== "ask")) return undefined; // the ask item alone must not hide loading, failure or "no result"
		return wantsFav(parseQuery(value)) && !favs.ids.length ? "nofav" : "none";
	});
	const reset = () => { setValue(""); input?.focus(); };
	// the active option must exist in the displayed list (the list can change without typing)
	const act = $derived(open && active < items.length ? active : -1);
	const cur = $derived(items[act]);

	const keys = paletteKeys(() => ({
		open, setOpen: (o) => { open = o; }, items, act, cur, setActive: (i) => { active = i; }, value,
		reveal: () => void tick().then(() => document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" })),
		canAsk: assistant.api, askNow, submit, toggleFav: (id) => favs.toggle(id), copy, setValue,
		field: () => input, wrap: () => wrap,
	}));
	const mod = $derived(mac ? "⌘" : "Ctrl");
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div bind:this={wrap} class="{wide ? '' : 'relative'} {className}" onfocusout={keys.onfocusout} onkeydown={keys.wrapKeys}>
	<SearchField
		bind:input {main} value={search.q} {listId} {mod} assistant={assistant.api}
		expanded={open && items.length > 0} activeId={act >= 0 ? `${listId}-${act}` : undefined}
		oninput={(v) => { setValue(v); if (!engine && !failed) warm(); open = true; active = -1; }}
		onfocus={() => { if (!engine) warm(); open = true; }}
		onkeydown={keys.onkeydown}
		onassistant={toAssistant}
	/>
	{#if open && (items.length || (!live && value.trim()))}
		<PalettePanel
			{items} {act} {listId} {wide} {live} {state} {value} {notice} {mod} above={layout.above} max={layout.max}
			onhover={(i) => { if (active !== i) active = i; }}
			onrun={(item, newTab) => item.run(newTab)}
			oncopy={copy} onretry={warm} onreset={reset}
		/>
	{/if}
</div>
