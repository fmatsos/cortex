<script lang="ts">
	import type { Snippet } from "svelte";
	import * as Dialog from "#lib/components/ui/dialog/index.js";
	import { cn } from "#lib/utils.js";

	// A sheet: the native modal dialog (see dialog.svelte: inert page, Escape, backdrop click, focus return) anchored to the bottom
	// edge of the screen, full width on a phone and a centered column beyond. For choices that a phone reaches with a thumb:
	// the "More" destinations of the bottom navigation, long lists. `open` is bindable. The safe area under it (notch, home bar)
	// is kept as padding.
	let {
		open = $bindable(false),
		title,
		description,
		children,
		actions,
		class: className,
		onclose,
		...rest
	}: { open?: boolean; title: string; description?: string; children?: Snippet; actions?: Snippet; class?: string; onclose?: () => void; [key: `data-${string}`]: string | boolean | undefined } = $props();
</script>

<Dialog.Root bind:open {title} {description} {children} {actions} {onclose} data-sheet="" {...rest} class={cn("m-0 mt-auto w-full max-h-[85dvh] border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)] sm:mx-auto sm:max-w-lg sm:border-x", className)} />
