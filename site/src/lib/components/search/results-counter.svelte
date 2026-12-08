<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import { API } from "#lib/data/source.js";
	import { t } from "#lib/i18n/index.js";

	// The visible counter of the results of this space (not announced on every keystroke: the page announces it once typing pauses):
	// how many pages match, that the index is loading or could not be loaded (with the way to try again), or that nothing matches.
	let { text, failed, loaded, onServer, total, shown, matches, inWiki, onretry }: {
		/** The trimmed query. */
		text: string;
		failed: boolean;
		/** The search index is loaded. */
		loaded: boolean;
		/** The server's ranked list is displayed: `total` counts it and the local matches beyond it. */
		onServer: boolean;
		total: number;
		/** Local matches displayed, and their exact total. */
		shown: number;
		matches: number;
		/** Pages of the wiki, for an empty query (undefined: not known yet). */
		inWiki?: number;
		onretry: () => void;
	} = $props();
</script>

<StatusMessage live={false}>
	{#if !text}
		{#if inWiki !== undefined}{t("search.inWiki", { count: inWiki })}{/if}
	{:else if failed}
		<span class="inline-flex items-center gap-1"><Icon name="error" size={16} />{t(API ? "search.offline" : "search.indexUnavailable")}</span>
	{:else if !loaded}
		{t(API ? "search.searching" : "search.loadingIndex")}
	{:else if onServer}
		{t("search.results", { count: total })}
	{:else if matches}
		{matches > shown ? t("search.resultsPartial", { shown, count: matches }) : t("search.results", { count: matches })}
	{:else}
		{t("search.noResults")}
	{/if}
	{#snippet actions()}
		{#if text && failed}
			<button type="button" class="text-foreground inline-flex min-h-6 items-center gap-1 underline underline-offset-4" onclick={onretry}><Icon name="retry" size={16} />{t("common.retry")}</button>
		{/if}
	{/snippet}
</StatusMessage>
