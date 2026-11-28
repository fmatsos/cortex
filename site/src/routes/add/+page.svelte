<script lang="ts">
	import { page } from "$app/state";
	import { account } from "#lib/account.svelte.js";
	import Icon from "#lib/components/icon.svelte";
	import * as Empty from "#lib/components/ui/empty/index.js";
	import * as Tabs from "#lib/components/ui/tabs/index.js";
	import NoteForm from "#lib/components/add/note-form.svelte";
	import ResourceForm from "#lib/components/add/resource-form.svelte";
	import { compatible } from "#lib/destination.js";
	import { toRoute } from "#lib/links.js";
	import { returnHref } from "#lib/return-href.js";
	import { search } from "#lib/search-state.svelte.js";
	import { spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// Add something to a space: a tab per kind some space takes (Note, Resource). Each tab is its own form (note-form, resource-form) with its own destination:
	// the space of the page when it takes the kind, which the visitor can change to another one that does, and its own draft (kept per destination). A tab is
	// a panel of this list: another kind of addition is one more `Tabs.Trigger`, one more `Tabs.Content` and its own form. Everything goes through the share
	// route of the destination (`POST <space>/share/api`, the phone's and the extension's too, see share.ts): it lands in `inbox/`, is added as a raw source
	// and waits to be compiled; after a send a receipt says so and leads to the queue (`/queue/`) or back to the search. Needs a signed-in visitor and a
	// space that is not read-only; the server decides anyway (409 with its reason). Without a list of spaces (a space served alone) there is nothing to choose.
	let tab = $state("note");
	const takesIn = (kind: "notes" | "resources") => (spaces.available ? compatible(spaces.rows, kind).length > 0 : spaces.accepts(kind));
	const hasNote = $derived(takesIn("notes")), hasResource = $derived(takesIn("resources"));
	// the tab shown is one of those some space takes (a resources-only space has no Note tab)
	$effect(() => { if ((tab === "note" && !hasNote && hasResource) || (tab === "resource" && !hasResource && hasNote)) tab = hasNote ? "note" : "resource"; });
	// where "Back to the search" leads: the page the visitor came from when it said so (`back=`), else the search (with the last one made in this visit)
	const back = $derived(returnHref({ back: page.url.searchParams.get("back"), searchPage: toRoute("/search"), q: search.validated, context: search.context }));
</script>

<svelte:head><title>{t("add.title")} · Cortex</title><meta name="robots" content="noindex" /></svelte:head>

<div class="mx-auto flex max-w-4xl flex-col gap-6">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">{t("add.title")}</h1>
		<p class="text-muted-foreground mt-2 text-sm">{t("add.lead")}</p>
	</div>

	{#if !account.ready || !spaces.loaded}
		<p class="text-muted-foreground text-sm" role="status"><Icon name="retry" size={16} class="mr-1 inline motion-safe:animate-spin" />{t("account.loading")}</p>
	{:else if !account.me}
		<Empty.Root>
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="kind-add" size={20} /></Empty.Media>
				<Empty.Title>{t("add.signedOut.title")}</Empty.Title>
				<Empty.Description>{t("add.signedOut.text")}</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if !hasNote && !hasResource}
		<Empty.Root>
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="kind-add" size={20} /></Empty.Media>
				<Empty.Title>{t("add.readOnly.title")}</Empty.Title>
				<Empty.Description>{t("add.readOnly.text")}</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<Tabs.Root bind:value={tab}>
			<Tabs.List variant="line" aria-label={t("add.tabs.label")}>
				{#if hasNote}<Tabs.Trigger value="note">{t("add.tab.note")}</Tabs.Trigger>{/if}
				{#if hasResource}<Tabs.Trigger value="resource">{t("add.tab.resource")}</Tabs.Trigger>{/if}
			</Tabs.List>
			{#if hasResource}
				<Tabs.Content value="resource" class="pt-4"><ResourceForm returnTo={back} /></Tabs.Content>
			{/if}
			{#if hasNote}
				<Tabs.Content value="note" class="pt-4"><NoteForm returnTo={back} /></Tabs.Content>
			{/if}
		</Tabs.Root>
	{/if}
</div>
