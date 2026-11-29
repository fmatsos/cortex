<script lang="ts">
	import NavLink from "#lib/components/nav-link.svelte";
	import type { NavItem } from "#lib/nav-items.js";
	import { t } from "#lib/i18n/index.js";

	// The left rail of a wide screen (from 56rem, the width at which a phone's bottom bar stops): the destinations of the first level, a
	// separator, then the ones that serve the space (compile queue, spaces, help). Icon alone up to 90rem (the assistant docks from 1280 px
	// and the article keeps its table of contents column: the rail may not cost them 12 rem there), labelled beyond. Hidden below 56rem,
	// where the bottom bar (bottom-nav.svelte) takes over: never both in the accessibility tree.
	let { main, tools, onpick }: { main: NavItem[]; tools: NavItem[]; onpick?: (e: MouseEvent, item: NavItem) => void } = $props();
</script>

<nav aria-label={t("nav.label")} class="rail bg-background">
	<ul>
		{#each main as item (item.href)}<li><NavLink {item} variant="rail" rail {onpick} /></li>{/each}
	</ul>
	<hr class="border-border mx-3 my-2" />
	<ul aria-label={t("nav.secondary")}>
		{#each tools as item (item.href)}<li><NavLink {item} variant="rail" rail {onpick} /></li>{/each}
	</ul>
</nav>

<style>
	.rail {
		display: none;
	}
	@media (min-width: 56rem) {
		.rail {
			display: block;
			position: sticky;
			top: calc(var(--anchor-offset, 4.25rem) - 0.5rem);
			align-self: flex-start;
			flex: none;
			width: 3.5rem;
			max-height: calc(100dvh - var(--anchor-offset, 4.25rem) + 0.5rem);
			overflow-y: auto;
			padding-block: 0.5rem;
			border-right: 1px solid var(--border);
		}
	}
	@media (min-width: 90rem) {
		.rail {
			width: 12rem;
		}
	}
	@media print {
		.rail {
			display: none;
		}
	}
</style>
