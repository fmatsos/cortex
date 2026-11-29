<script lang="ts">
	import type { Snippet } from "svelte";
	import Icon from "#lib/components/icon.svelte";
	import type { IconName } from "#lib/icons.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { StatePanel } from "#lib/components/ui/state-panel/index.js";
	import { t } from "#lib/i18n/index.js";

	// The shell of a list of the account page (conversations, journeys): a surface with its heading, a count announced in an
	// `aria-live` region that exists from the first render, an optional tool (the search field), and one of the four states:
	// loading, failed (with Retry), empty, or the rows. `focusHeading()` gives the focus back after a deletion removed the
	// row that held it.
	let { heading, icon, status, loading, failed, empty, emptyTitle, emptyText, onretry, tools, children }: {
		heading: string; icon: IconName; status: string; loading: boolean; failed: boolean; empty: boolean; emptyTitle: string; emptyText: string;
		onretry: () => void; tools?: Snippet; children: Snippet;
	} = $props();
	const uid = $props.id();
	let title = $state<HTMLElement | null>(null);
	export const focusHeading = () => title?.focus();
</script>

<section aria-labelledby="{uid}-h" class="border-border bg-card shadow-surface border">
	<header class="border-border flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b p-4">
		<div class="min-w-0">
			<h2 id="{uid}-h" bind:this={title} tabindex="-1" class="flex items-center gap-2 text-xl font-semibold tracking-tight outline-none"><Icon name={icon} size={22} />{heading}</h2>
			<p aria-live="polite" class="text-muted-foreground mt-0.5 text-sm tabular-nums">{status}</p>
		</div>
		{@render tools?.()}
	</header>
	{#if failed}
		<div class="p-4">
			<StatePanel tone="error" title={t("account.loadFailed")}>
				{#snippet actions()}<Button variant="outline" size="sm" onclick={onretry}><Icon name="retry" size={16} />{t("common.retry")}</Button>{/snippet}
			</StatePanel>
		</div>
	{:else if loading && empty}
		<div class="p-4"><StatePanel tone="loading" title={t("account.loading")} /></div>
	{:else if empty && emptyTitle}
		<div class="p-4">
			<StatePanel {icon} title={emptyTitle}>{emptyText}</StatePanel>
		</div>
	{:else}
		<ul class="divide-border divide-y">{@render children()}</ul>
	{/if}
</section>
