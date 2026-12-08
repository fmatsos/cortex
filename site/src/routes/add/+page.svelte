<script lang="ts">
	import { page } from "$app/state";
	import { account } from "#lib/account.svelte.js";
	import CapabilityNotice from "#lib/components/capability-notice.svelte";
	import { StatePanel } from "#lib/components/ui/state-panel/index.js";
	import * as Tabs from "#lib/components/ui/tabs/index.js";
	import IncomingShare from "#lib/components/add/incoming-share.svelte";
	import NoteForm from "#lib/components/add/note-form.svelte";
	import ResourceForm from "#lib/components/add/resource-form.svelte";
	import { compatible } from "#lib/destination.js";
	import { incomingShare } from "#lib/incoming-share.svelte.js";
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
	// What another app shared to the mobile app (see incoming-share.ts) is a panel above the tabs, its own state: it never touches the drafts of the forms below.
	// Signed out, the share waits (this page shows the sign-in notice instead) until the visitor is in.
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
		<StatePanel tone="loading" title={t("account.loading")} />
	{:else if !account.me}
		<CapabilityNotice kind="signed-out" title={t("add.signedOut.title")}>{t("add.signedOut.text")}</CapabilityNotice>
	{:else if !hasNote && !hasResource}
		<CapabilityNotice kind="read-only" title={t("add.readOnly.title")}>{t("add.readOnly.text")}</CapabilityNotice>
	{:else}
		{#if incomingShare.current}
			{#key incomingShare.current.id}<IncomingShare share={incomingShare.current} returnTo={back} />{/key}
		{/if}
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
