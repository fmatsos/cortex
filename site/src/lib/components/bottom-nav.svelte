<script lang="ts">
	import { afterNavigate } from "$app/navigation";
	import { onMount } from "svelte";
	import { assistant } from "#lib/assistant.svelte.js";
	import Icon from "#lib/components/icon.svelte";
	import NavLink from "#lib/components/nav-link.svelte";
	import * as Sheet from "#lib/components/ui/sheet/index.js";
	import type { NavItem } from "#lib/nav-items.js";
	import { t } from "#lib/i18n/index.js";

	// The phone's navigation: a bar fixed at the bottom with the destinations of the first level and "More", which opens a sheet with
	// the others. Below 56rem only (the rail takes over from there). It steps aside while a text field has the focus (the virtual
	// keyboard would carry it over the field), while a modal dialog (the assistant's drawer, a confirmation) is open and while the
	// assistant is: the page keeps its bottom padding, so nothing moves. The sheet is a modal dialog too, but the bar stays put
	// for it (the focus must return to "More" when it closes).
	let { main, more, onpick }: { main: NavItem[]; more: NavItem[]; onpick?: (e: MouseEvent, item: NavItem) => void } = $props();
	let sheet = $state(false);
	let typing = $state(false);
	let modal = $state(false);

	const NOT_TEXT = /^(button|submit|reset|checkbox|radio|range|color|file|image)$/i;
	const isField = (el: EventTarget | null) => {
		const e = el as HTMLElement | null;
		if (!e || !(e instanceof HTMLElement)) return false;
		if (e instanceof HTMLInputElement) return !NOT_TEXT.test(e.type);
		return e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement || e.isContentEditable;
	};
	// it hides at once when a field gets the focus, and comes back a moment after it leaves: a tap on a control at the bottom of the page
	// blurs the field first, and the bar appearing under the finger would take the tap
	let back: ReturnType<typeof setTimeout> | undefined;
	const focusIn = (e: FocusEvent) => { if (!isField(e.target)) return; clearTimeout(back); typing = true; };
	const focusOut = (e: FocusEvent) => {
		clearTimeout(back);
		if (isField(e.relatedTarget)) return;
		back = setTimeout(() => { typing = false; }, 400);
	};
	afterNavigate(() => { sheet = false; });
	onMount(() => {
		const scan = () => { modal = !!document.querySelector("dialog:modal:not([data-sheet])"); };
		scan();
		const mo = new MutationObserver(scan);
		mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
		return () => mo.disconnect();
	});
	const away = $derived(typing || modal || assistant.open);
</script>

<svelte:window onfocusin={focusIn} onfocusout={focusOut} />

<nav aria-label={t("nav.label.mobile")} class="bottom-nav bg-header border-header-border" class:away>
	{#each main as item (item.href)}<NavLink {item} variant="bar" {onpick} />{/each}
	<button type="button" class="nav-more" aria-haspopup="dialog" aria-expanded={sheet} onclick={() => (sheet = true)}>
		<Icon name="more" size={22} /><span>{t("nav.more")}</span>
	</button>
</nav>

<Sheet.Root bind:open={sheet} title={t("nav.more.title")}>
	<nav aria-label={t("nav.more.title")} class="-mx-3">
		<ul>
			{#each more as item (item.href)}<li><NavLink {item} variant="sheet" onpick={(e, i) => { sheet = false; onpick?.(e, i); }} /></li>{/each}
		</ul>
	</nav>
</Sheet.Root>

<style>
	.bottom-nav {
		position: fixed;
		inset: auto 0 0 0;
		z-index: 30;
		display: flex;
		align-items: stretch;
		min-height: var(--bottom-nav-h);
		padding: 0 0.25rem env(safe-area-inset-bottom);
		border-top-width: 1px;
		box-shadow: var(--shadow-edge);
	}
	.bottom-nav.away {
		display: none;
	}
	.nav-more {
		display: flex;
		flex: 1;
		min-width: 0;
		min-height: 2.75rem;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.125rem;
		border-top: 2px solid transparent;
		font-size: 0.75rem;
		line-height: 1rem;
		color: var(--muted-foreground);
	}
	.nav-more:hover {
		color: var(--foreground);
	}
	.nav-more[aria-expanded="true"] {
		color: var(--foreground);
		border-top-color: var(--primary);
	}
	@media (min-width: 56rem) {
		.bottom-nav {
			display: none;
		}
	}
	@media print {
		.bottom-nav {
			display: none;
		}
	}
</style>
