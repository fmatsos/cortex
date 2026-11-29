<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import { collectionLabel, collectionQuery } from "#lib/article.js";
	import { toRoute } from "#lib/links.js";
	import { contentLang, t as tr } from "#lib/i18n/index.js";

	// Breadcrumb of an article: Home → type collection → page, on one line whatever the title. Home is an icon (its name stays), the
	// collection opens the search filtered on the type (`/search/?q=type:concept`; an unknown type has no collection and the link
	// disappears), the title gives way first: it is cut with an ellipsis, its full text staying in the page (and in the H1 below).
	let { type, title }: { type: string; title: string } = $props();
	const collection = $derived(collectionQuery(type));
	const link = "inline-flex min-h-11 min-w-11 items-center gap-1 underline-offset-4 hover:text-foreground hover:underline";
	const sep = "-rotate-90 shrink-0";
</script>

<nav aria-label={tr("nav.breadcrumb")} class="mb-3 text-sm">
	<ol class="text-muted-foreground flex flex-nowrap items-center gap-x-1">
		<li class="shrink-0"><a href={toRoute("/")} class="{link} justify-center" title={tr("nav.home")}><Icon name="home" size={20} /><span class="sr-only">{tr("nav.home")}</span></a></li>
		{#if collection}
			<li class="inline-flex max-w-[40%] min-w-0 shrink-0 items-center gap-1"><Icon name="chevron-down" size={16} class={sep} /><a href="{toRoute('/search')}{collection}" class="{link} px-1"><span class="truncate">{collectionLabel(type)}</span></a></li>
		{/if}
		<li class="inline-flex min-w-0 flex-1 items-center gap-1"><Icon name="chevron-down" size={16} class={sep} /><span aria-current="page" lang={contentLang} class="text-foreground block min-w-0 truncate font-medium">{title}</span></li>
	</ol>
</nav>
