<script lang="ts">
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Dialog from "#lib/components/ui/dialog/index.js";
	import SpaceBadges from "#lib/components/space-badges.svelte";
	import { compatible } from "#lib/destination.js";
	import { labelOf, spaces, type Content } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// Where an addition goes: the space it will land in (its title and what it holds) and, when other spaces take this kind too, "Change", which lists
	// only those (not read-only, content holding the kind; a space that does not say what it holds is offered, the server decides). Nothing shows on a
	// site without spaces (a space served alone has only itself). The choice is applied on "Use this destination" (the form then decides what becomes of
	// its draft), never while the radios are moved.
	let { kind, value, onpick }: { kind: Content; value: string; onpick: (name: string) => void } = $props();
	const uid = $props.id();
	const row = $derived(spaces.rows.find((r) => r.name === value));
	const options = $derived(compatible(spaces.rows, kind));
	const what = $derived(t(kind === "notes" ? "add.destination.what.note" : "add.destination.what.resource"));
	let open = $state(false), picked = $state("");
	const choose = () => { open = true; picked = value; };
	const use = () => { open = false; if (picked && picked !== value) onpick(picked); };
</script>

{#if spaces.available && row}
	<div data-destination class="border-border flex flex-wrap items-center justify-between gap-3 border p-3">
		<div class="flex min-w-0 flex-col gap-1">
			<span class="text-muted-foreground text-xs">{t("add.destination.label")}</span>
			<p class="flex flex-wrap items-center gap-2"><strong class="[overflow-wrap:anywhere]">{labelOf(row)}</strong><SpaceBadges content={row.content} readOnly={row.readOnly} /></p>
		</div>
		{#if options.length > 1}
			<Button type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-label={t("add.destination.change.label", { what })} onclick={choose}>{t("add.destination.change")}</Button>
		{/if}
	</div>
	<Dialog.Root bind:open title={t("add.destination.heading")} description={t("add.destination.text")}>
		<fieldset class="flex flex-col gap-2">
			<legend class="sr-only">{t("add.destination.heading")}</legend>
			{#each options as o (o.name)}
				<label class="border-border has-[:checked]:bg-secondary flex cursor-pointer items-center gap-3 border p-2 text-sm">
					<input type="radio" name="{uid}-dest" value={o.name} checked={picked === o.name} onchange={() => (picked = o.name)} />
					<span class="flex flex-wrap items-center gap-2"><strong class="[overflow-wrap:anywhere]">{labelOf(o)}</strong><SpaceBadges content={o.content} /></span>
				</label>
			{/each}
		</fieldset>
		{#snippet actions()}
			<Button variant="outline" onclick={() => (open = false)}>{t("common.cancel")}</Button>
			<Button onclick={use}>{t("add.destination.done")}</Button>
		{/snippet}
	</Dialog.Root>
{/if}
