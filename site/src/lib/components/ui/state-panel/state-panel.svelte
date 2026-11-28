<script lang="ts">
	import type { Snippet } from "svelte";
	import Icon from "#lib/components/icon.svelte";
	import * as Alert from "#lib/components/ui/alert/index.js";
	import * as Empty from "#lib/components/ui/empty/index.js";

	// What a list shows in place of its items: nothing found (`empty`), something went wrong (`error`: an alert, announced at once) or on its
	// way (`loading`). The title says it; `children` add the detail, `actions` the way out (retry, widen, go back). Composed from Empty and Alert.
	let {
		tone = "empty", title, children, actions,
	}: {
		tone?: "empty" | "error" | "loading";
		title: string;
		children?: Snippet;
		actions?: Snippet;
	} = $props();
</script>

{#if tone === "error"}
	<Alert.Root variant="destructive" data-state-panel="error">
		<Icon name="error" size={16} />
		<Alert.Title>{title}</Alert.Title>
		{#if children}<Alert.Description>{@render children()}</Alert.Description>{/if}
		{#if actions}<div class="col-start-2 mt-2 flex flex-wrap gap-2">{@render actions()}</div>{/if}
	</Alert.Root>
{:else}
	<Empty.Root data-state-panel={tone} aria-busy={tone === "loading" || undefined}>
		<Empty.Header>
			<Empty.Media variant="icon">
				{#if tone === "loading"}<span class="bg-muted-foreground size-2 motion-safe:animate-pulse" aria-hidden="true"></span>{:else}<Icon name="search" size={20} />{/if}
			</Empty.Media>
			<Empty.Title>{title}</Empty.Title>
			{#if children}<Empty.Description>{@render children()}</Empty.Description>{/if}
		</Empty.Header>
		{#if actions}<Empty.Content><div class="flex flex-wrap justify-center gap-2">{@render actions()}</div></Empty.Content>{/if}
	</Empty.Root>
{/if}
