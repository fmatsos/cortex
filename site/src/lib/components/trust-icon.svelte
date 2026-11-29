<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import type { IconName } from "#lib/icons.js";

	// Secondary state (draft, unverified, review…): icon alone, meaning in `title` on hover and in sr-only text for screen readers.
	// `visible`: the wording is shown (14 px) beside the icon, where the page carries it (the article header: the review date is not hover-only).
	let { icon, label, visible = false, class: cls = "" }: { icon: IconName; label: string; visible?: boolean; class?: string } = $props();
</script>

<span class="text-muted-foreground inline-flex items-center {visible ? 'gap-1.5 text-sm' : ''} {cls}" title={label}><Icon name={icon} size={16} />{#if visible}<span class="inline-block first-letter:uppercase">{label}</span>{:else}<span class="sr-only">{label}</span>{/if}</span>
