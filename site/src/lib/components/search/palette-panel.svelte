<script lang="ts">
	import FilterChips from "#lib/components/filter-chips.svelte";
	import Icon from "#lib/components/icon.svelte";
	import ResultRow from "#lib/components/result-row.svelte";
	import { assistant } from "#lib/assistant.svelte.js";
	import { favs } from "#lib/favs.svelte.js";
	import { search } from "#lib/search-state.svelte.js";
	import { t } from "#lib/i18n/index.js";
	import type { SearchDoc } from "#lib/types.js";
	import type { Item } from "./palette-items";
	import { SHORT_PANEL } from "./palette-layout.svelte.js";

	// The palette's panel: the filter chips, the listbox of options, the message that stands in for an empty list. Presentation only: the
	// list, the active option and what an option does are the parent's.
	let {
		items, act, listId, wide = false, above, max, live, state, value, notice, mod, onhover, onrun, oncopy, onretry, onreset,
	}: {
		items: Item[]; act: number; listId: string; wide?: boolean; above: boolean; max?: number; live: boolean;
		state?: "error" | "loading" | "nofav" | "none"; value: string; notice: string; mod: string;
		onhover: (i: number) => void; onrun: (item: Item, newTab: boolean) => void; oncopy: (d: SearchDoc) => void; onretry: () => void; onreset: () => void;
	} = $props();
</script>

<!-- mousedown with no focus effect: the field keeps focus, so the panel does not close before the click -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="bg-popover text-popover-foreground absolute {wide ? 'inset-x-4 lg:inset-x-8' : 'inset-x-0'} border-input shadow-overlay z-50 {above ? 'bottom-full mb-1.5' : 'mt-1.5'} flex flex-col rounded-lg border p-1" style:max-height={max !== undefined ? `${max}px` : undefined} onmousedown={(e) => e.preventDefault()}>
	{#if !live && (max === undefined || max >= SHORT_PANEL)}<FilterChips value={search.q} class="px-1.5 pt-1 pb-1.5" />{/if}
	<ul id={listId} role="listbox" aria-label={t("palette.suggestions")} class="min-h-0 flex-1 scroll-pb-10 overflow-auto">
		{#each items as item, i (item.key)}
			{@const sel = i === act}
			{#if item.group && item.group !== items[i - 1]?.group}
				<li role="presentation" class="text-muted-foreground px-2 pt-2 pb-1 text-xs font-semibold tracking-wide uppercase">{item.group}</li>
			{/if}
			<li role="presentation" class="group flex flex-wrap items-start rounded-md {sel ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'} {item.kind === 'all' ? `sticky bottom-0 mt-1 border-t font-medium ${sel ? '' : 'bg-popover'}` : ''}">
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div id="{listId}-{i}" role="option" aria-selected={sel} tabindex="-1" class="min-h-9 min-w-0 flex-1 cursor-pointer px-2 py-1.5 text-sm pointer-coarse:min-h-11" onmousemove={() => onhover(i)} onclick={(e) => onrun(item, e.ctrlKey || e.metaKey)}>
					{#if item.kind === "ask"}
						<!-- short action label, the question on its own lines (never cut to one line on a phone) -->
						<span class="flex items-start gap-2">
							<Icon name="assistant" size={16} />
							<span class="min-w-0 flex-1">
								<span class="font-medium">{@html item.html}</span>
								<span class="text-muted-foreground line-clamp-2 block break-words">{@html item.snippet}</span>
								{#if item.sub}<span class="text-muted-foreground block text-xs">{item.sub}</span>{/if}
							</span>
							<kbd class="text-muted-foreground hidden shrink-0 border px-1 text-xs sm:block pointer-coarse:hidden">{t("assistant.askKey", { key: mod })}</kbd>
						</span>
					{:else if item.doc}
						<ResultRow compact selected={sel} doc={item.doc} titleHtml={item.html} snippetHtml={item.snippet} note={item.note} />
					{:else}
						<div class="flex items-baseline justify-between gap-3">
							<span class="flex min-w-0 items-center gap-2 {sel ? 'line-clamp-2' : 'truncate'}">
								{#if item.icon}<Icon name={item.icon} size={16} class="text-muted-foreground" />{/if}
								<span class="min-w-0 {sel ? '' : 'truncate'}">{@html item.html}</span>
							</span>
							{#if item.sub}<span class="text-muted-foreground shrink-0 text-sm">{item.sub}</span>{/if}
						</div>
					{/if}
				</div>
				{#if item.doc}
					<!-- actions outside the option (no button inside an option): visible on hover, on selection, and always on touch -->
					<button type="button" tabindex="-1" aria-pressed={favs.has(item.doc.id)} aria-label={t("fav.toggleLabel", { title: item.doc.title })} class="text-muted-foreground hover:text-foreground size-9 shrink-0 items-center justify-center rounded-md {sel || favs.has(item.doc.id) ? 'inline-flex' : 'hidden group-hover:inline-flex pointer-coarse:inline-flex'}" onclick={() => favs.toggle(item.doc!.id)}>
						<Icon name="star" size={20} filled={favs.has(item.doc.id)} class={favs.has(item.doc.id) ? "text-favorite" : ""} />
					</button>
					{#if sel}
						<div class="text-muted-foreground flex basis-full flex-wrap items-center gap-x-3 gap-y-1 px-2 pb-1.5 text-sm">
							<span><kbd class="border px-1">↵</kbd> {t("palette.key.open")}</span>
							{#if !assistant.api}<span><kbd class="border px-1">{mod} ↵</kbd> {t("palette.key.newTab")}</span>{/if}
							<span><kbd class="border px-1">Alt F</kbd> {t("palette.key.fav")}</span>
							<button type="button" tabindex="-1" class="hover:text-foreground inline-flex min-h-6 items-center gap-1" onclick={() => oncopy(item.doc!)}><Icon name="copy-link" size={16} /><kbd class="border px-1">Alt C</kbd> {t("palette.key.copy")}</button>
						</div>
					{/if}
				{/if}
			</li>
		{/each}
	</ul>
	{#if state}
		<div class="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-3 text-sm" role="status">
			{#if state === "loading"}{t("search.loadingIndex")}
			{:else if state === "error"}
				<Icon name="error" size={16} />{t("search.indexUnavailable")}
				<button type="button" class="text-foreground inline-flex min-h-6 items-center gap-1 underline underline-offset-4" onclick={onretry}><Icon name="retry" size={16} />{t("common.retry")}</button>
			{:else}
				{state === "nofav" ? t("search.noFavs") : t("search.noResultsFor", { q: value.trim() })}
				<button type="button" class="text-foreground inline-flex min-h-6 items-center gap-1 underline underline-offset-4" onclick={onreset}>{t("common.reset")}</button>
			{/if}
		</div>
	{/if}
	{#if notice}<p class="text-muted-foreground px-2 py-1 text-sm" role="status">{notice}</p>{/if}
</div>
