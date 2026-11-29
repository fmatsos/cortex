<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import type { NavItem } from "#lib/nav-items.js";
	import { t } from "#lib/i18n/index.js";

	// One link of the bottom bar, the rail and the sheet. The layout owns the "search" shortcut: `onpick` receives the click.
	let { item, variant, rail = false, onpick }: { item: NavItem; variant: "bar" | "rail" | "sheet"; rail?: boolean; onpick?: (e: MouseEvent, item: NavItem) => void } = $props();
	const label = $derived(t(rail && item.rail ? item.rail : item.label));
</script>

<a href={item.href} aria-current={item.here ? "page" : undefined} class="nav-link nav-{variant}" title={variant === "rail" ? label : undefined} onclick={(e) => onpick?.(e, item)}>
	<Icon name={item.icon} size={variant === "bar" ? 22 : 20} /><span class="nav-label">{label}</span>
</a>

<style>
	.nav-link {
		display: flex;
		align-items: center;
		color: var(--muted-foreground);
		text-underline-offset: 4px;
	}
	.nav-link:hover {
		color: var(--foreground);
	}
	.nav-link[aria-current="page"] {
		color: var(--foreground);
		font-weight: 600;
	}
	/* bottom bar: icon over a short label, 44 px at least in both directions */
	.nav-bar {
		flex-direction: column;
		justify-content: center;
		gap: 0.125rem;
		flex: 1;
		min-width: 0;
		min-height: 2.75rem;
		font-size: 0.75rem;
		line-height: 1rem;
		border-top: 2px solid transparent;
		text-align: center;
	}
	.nav-bar .nav-label {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.nav-bar[aria-current="page"] {
		border-top-color: var(--primary);
	}
	/* sheet: a row per destination */
	.nav-sheet {
		gap: 0.75rem;
		min-height: 2.75rem;
		padding: 0.5rem 0.75rem;
		font-size: 0.9375rem;
		border-left: 2px solid transparent;
	}
	.nav-sheet:hover {
		background: var(--muted);
	}
	.nav-sheet[aria-current="page"] {
		border-left-color: var(--primary);
	}
	/* rail: icon alone (compact, the text stays as the accessible name) up to 90rem, then labelled */
	.nav-rail {
		justify-content: center;
		gap: 0.75rem;
		min-height: 2.75rem;
		font-size: 0.875rem;
		border-left: 2px solid transparent;
	}
	.nav-rail:hover {
		background: var(--muted);
	}
	.nav-rail[aria-current="page"] {
		border-left-color: var(--primary);
		background: var(--muted);
	}
	.nav-rail .nav-label {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	@media (min-width: 90rem) {
		.nav-rail {
			justify-content: flex-start;
			padding-inline: 1rem;
		}
		.nav-rail .nav-label {
			position: static;
			width: auto;
			height: auto;
			overflow: visible;
			clip-path: none;
		}
	}
</style>
