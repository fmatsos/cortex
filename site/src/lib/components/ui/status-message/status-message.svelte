<script lang="ts">
	import type { Snippet } from "svelte";
	import { cn } from "#lib/utils.js";

	// One line that says where a list or an operation stands (counter, loading, failure) and, when there is something to do about it, the
	// action beside the words. The words are announced (a polite live region) unless `live` is off; `busy` marks what it describes as loading.
	// The region stays in the page when there is nothing to say, so that its changes are announced.
	let {
		tone = "muted", live = true, busy = false, class: className, children, actions,
	}: {
		tone?: "muted" | "error";
		live?: boolean;
		busy?: boolean;
		class?: string;
		children?: Snippet;
		actions?: Snippet;
	} = $props();
</script>

<p
	data-slot="status-message"
	data-tone={tone}
	role={live ? "status" : undefined}
	aria-busy={busy || undefined}
	class={cn("flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-sm", tone === "error" ? "text-destructive" : "text-muted-foreground", className)}
>
	{@render children?.()}
	{@render actions?.()}
</p>
