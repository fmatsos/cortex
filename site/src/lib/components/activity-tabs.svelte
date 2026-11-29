<script lang="ts">
	import { features } from "#lib/features.js";
	import { toRoute } from "#lib/links.js";
	import { t } from "#lib/i18n/index.js";

	// The views of "Activity": what's new, the log, the topics, what is to review. Separate pages that keep their own address, parameters
	// and anchors: these are links styled as tabs (the current one marked with aria-current), not a merged view. "Seen" (what's new, a
	// reference point of this browser) and "reviewed" (the review queue, a verification by a person) stay two different things:
	// each page keeps its own words.
	let { current }: { current: "changes" | "log" | "tags" | "review" } = $props();
	const tabs = $derived([
		{ id: "changes", href: toRoute("/changes"), label: "activity.tab.changes" },
		{ id: "log", href: toRoute("/log"), label: "activity.tab.log" },
		{ id: "tags", href: toRoute("/tags"), label: "activity.tab.tags" },
		...(features.review ? [{ id: "review", href: toRoute("/review"), label: "activity.tab.review" }] : []),
	]);
</script>

<nav aria-label={t("activity.tabs")} class="activity-tabs mb-4 border-b">
	<ul class="-mb-px flex gap-1 overflow-x-auto">
		{#each tabs as tab (tab.id)}
			<li class="shrink-0">
				<a href={tab.href} aria-current={tab.id === current ? "page" : undefined}
					class="text-muted-foreground hover:text-foreground aria-[current=page]:text-foreground aria-[current=page]:border-primary focus-visible:outline-ring touch-target inline-flex min-h-11 items-center border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-[-2px] aria-[current=page]:font-semibold">{t(tab.label)}</a>
			</li>
		{/each}
	</ul>
</nav>
