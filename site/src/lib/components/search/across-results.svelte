<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import ResultRow from "#lib/components/result-row.svelte";
	import SpaceBadges from "#lib/components/space-badges.svelte";
	import { highlight } from "#lib/search-client.js";
	import { hitHref } from "#lib/search-context.js";
	import { type SpaceHit } from "#lib/space-search.js";
	import { labelOf, type SpaceRow } from "#lib/spaces.svelte.js";
	import type { Parsed } from "#lib/query.js";
	import { contentLang, t } from "#lib/i18n/index.js";

	// The results of a search across spaces, one section per space, each hit in the same row as a result of this space (type, title, trust,
	// extract) with the space it lives in. A hit opens in its own space (a full page load) with the query, so that the article highlights it,
	// and the address of this search, so that "back to the results" comes back here with its scope.
	let { groups, spaceOf, parsed, q, root = "", back, busy = false }: {
		groups: { space: string; hits: SpaceHit[] }[];
		spaceOf: (name: string) => SpaceRow | undefined;
		parsed: Parsed;
		/** The query these hits answer (passed on to the article). */
		q: string;
		/** Where the spaces' sites are mounted (the server's root). */
		root?: string;
		/** The address of this search page with its scope. */
		back?: string;
		/** A newer search is on its way: these are the previous results. */
		busy?: boolean;
	} = $props();

	const clip = (s: string) => (s.length > 320 ? `${s.slice(0, 320)} …` : s);
	// a match by the operators only has no passage: the extract is the page's description
	const view = (h: SpaceHit) => h.match === "filter"
		? { descriptionHtml: highlight(clip(h.extract), parsed), snippetHtml: "" }
		: { descriptionHtml: "", snippetHtml: h.extract ? highlight(clip(h.extract), parsed) : "" };
</script>

<div aria-busy={busy || undefined} class={busy ? "opacity-60 transition-opacity" : "transition-opacity"} data-across-results>
	{#each groups as g (g.space)}
		{@const s = spaceOf(g.space)}
		<section aria-label={t("spaces.search.group", { title: s ? labelOf(s) : g.space })} class="mt-4" data-space={g.space}>
			<h3 class="bg-muted flex flex-wrap items-center gap-x-2 gap-y-1 border px-3 py-2 text-base font-semibold"><Icon name="space" size={20} /><span lang={contentLang}>{s ? labelOf(s) : g.space}</span><span class="text-muted-foreground text-sm font-normal">{g.space}</span>{#if s}<SpaceBadges content={s.content} readOnly={s.readOnly} />{/if}<span class="text-muted-foreground ml-auto text-sm font-normal tabular-nums">{t("search.results", { count: g.hits.length })}</span></h3>
			<ul class="divide-border divide-y">
				{#each g.hits as h (h.id)}
					{@const v = view(h)}
					<li class="py-4" data-page={h.id}>
						<ResultRow
							doc={{ id: h.id, type: h.type, title: h.title, status: h.status, verified: h.verified, needsReview: h.needsReview }}
							href={hitHref(h, { root, q, back })} reload space={s ? labelOf(s) : g.space}
							titleHtml={highlight(h.title, parsed)} descriptionHtml={v.descriptionHtml} snippetHtml={v.snippetHtml}
							note={h.match === "semantic" ? t("search.match.semantic") : undefined}
						/>
					</li>
				{/each}
			</ul>
		</section>
	{/each}
</div>
