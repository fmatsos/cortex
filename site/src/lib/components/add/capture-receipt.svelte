<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import * as Alert from "#lib/components/ui/alert/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { t } from "#lib/i18n/index.js";

	// What follows a send on the Add page: what the space received (`accepted`, one line each), what it did not (`failed`, still in the form), and where to
	// go on: the queue of the destination, back to the search the visitor came from, or another addition. It says the addition is received and waits for
	// its compilation, never that it can be searched: the compile and the rebuild of the site come first. Composed from Alert and Button; a group (not an
	// alert), the page's own message is what a screen reader hears.
	let { destination, accepted, failed = [], queueHref, returnHref, onanother, focus = true }: {
		/** The space it went to, by its name for the visitor; undefined where the site has no spaces. */
		destination?: string;
		accepted: string[];
		failed?: string[];
		queueHref: string;
		returnHref: string;
		onanother: () => void;
		/** Takes the focus when it appears (it replaces the form that was sent); off where it is only shown. */
		focus?: boolean;
	} = $props();
	let ref = $state<HTMLDivElement | null>(null);
	$effect(() => { if (focus) ref?.focus(); }); // it replaces the form that was sent: the reader lands on it
	const partial = $derived(failed.length > 0);
	const title = $derived(partial ? (destination ? t("receipt.partial", { space: destination }) : t("receipt.partialHere")) : destination ? t("receipt.title", { space: destination }) : t("receipt.titleHere"));
</script>

<Alert.Root bind:ref tabindex={-1} role="group" aria-label={t("receipt.label")} data-capture-receipt={partial ? "partial" : "received"}>
	<Icon name="success" size={16} />
	<Alert.Title>{title}</Alert.Title>
	<Alert.Description>
		<ul class="flex flex-col gap-1">{#each accepted as line, i (i)}<li class="[overflow-wrap:anywhere]">{line}</li>{/each}</ul>
		<p class="text-muted-foreground mt-2">{t("receipt.text")}</p>
		{#if partial}
			<p class="text-destructive mt-2 font-medium">{t("receipt.failed")}</p>
			<ul role="alert" class="text-destructive flex flex-col gap-1">{#each failed as line, i (i)}<li class="[overflow-wrap:anywhere]">{line}</li>{/each}</ul>
		{/if}
	</Alert.Description>
	<div class="col-start-2 mt-2 flex flex-wrap gap-2">
		<Button size="sm" href={queueHref}><Icon name="generated" size={16} />{t("receipt.queue")}</Button>
		<Button size="sm" variant="outline" href={returnHref}><Icon name="search" size={16} />{t("receipt.back")}</Button>
		<Button size="sm" variant="ghost" onclick={onanother}><Icon name="kind-add" size={16} />{t("receipt.another")}</Button>
	</div>
</Alert.Root>
