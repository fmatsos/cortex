<script lang="ts">
	import { page } from "$app/state";
	import { account } from "#lib/account.svelte.js";
	import { longDay } from "#lib/changes.js";
	import { buildStatus } from "#lib/build-status.svelte.js";
	import { compile } from "#lib/compile.svelte.js";
	import { inbox } from "#lib/inbox.svelte.js";
	import CompileQueue from "#lib/components/compile-queue.svelte";
	import Icon from "#lib/components/icon.svelte";
	import CapabilityNotice from "#lib/components/capability-notice.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import { StatePanel } from "#lib/components/ui/state-panel/index.js";
	import { toRoute } from "#lib/links.js";
	import { returnHref } from "#lib/return-href.js";
	import { search } from "#lib/search-state.svelte.js";
	import { labelOf, spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// "Compile queue": the sources this space has received and not yet compiled, the start of the run (`POST /api/compile`, the account menu's entry
	// does the same), its progress with the server's exact counters and, once it ends, the summary and the way back to the search. The state is
	// `compile` (compile.svelte.ts): the same one the notice under the header and the menu follow. Only a signed-in member of a space served by
	// `cortex serve` can read it (the server says so: 401, 403, 404 mean "not here"); a static export has no queue.
	$effect(() => { if (account.me && spaces.loaded && !spaces.readOnly) { void compile.probe(); void inbox.probe(); } });
	const space = $derived(spaces.info ? labelOf(spaces.info) : undefined);
	const back = $derived(returnHref({ back: page.url.searchParams.get("back"), searchPage: toRoute("/search"), q: search.validated, context: search.context }));
</script>

<svelte:head><title>{t("queue.title")} · Cortex</title><meta name="robots" content="noindex" /></svelte:head>

<div class="mx-auto flex max-w-4xl flex-col gap-6">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">{t("queue.title")}</h1>
		<p class="text-muted-foreground mt-2 text-sm">{t("queue.lead")}</p>
	</div>

	{#if !account.ready || !spaces.loaded}
		<StatePanel tone="loading" title={t("account.loading")} />
	{:else if !account.me}
		<CapabilityNotice kind="signed-out" title={t("queue.signedOut.title")}>{t("queue.signedOut.text")}</CapabilityNotice>
	{:else if spaces.readOnly}
		<CapabilityNotice kind="read-only" title={t("queue.readOnly.title")}>{t("queue.readOnly.text")}</CapabilityNotice>
	{:else if compile.unreachable}
		<StatePanel tone="error" title={t("queue.unreachable.title")}>
			{t("queue.unreachable.text")}
			{#snippet actions()}<Button size="sm" variant="outline" onclick={() => void compile.probe()}><Icon name="retry" size={16} />{t("common.retry")}</Button>{/snippet}
		</StatePanel>
	{:else if !compile.checked}
		<StatePanel tone="loading" title={t("account.loading")} />
	{:else if !compile.available}
		<CapabilityNotice kind="no-server" title={t("queue.unavailable.title")}>{t("queue.unavailable.text")}</CapabilityNotice>
	{:else}
		<CompileQueue
			status={compile.status} summary={compile.summary} error={compile.error} interrupted={compile.interrupted} rebuilding={buildStatus.building}
			{space} returnHref={back} onstart={() => void compile.start()} onresume={() => void compile.resume()}
		/>
		{#if inbox.items.length}
			<section data-failed-additions aria-labelledby="failed-additions-heading" class="border-border bg-card shadow-surface flex flex-col gap-4 border p-4 sm:p-6">
				<h2 id="failed-additions-heading" class="text-lg font-semibold tracking-tight">{t("inbox.title")}</h2>
				<p class="text-muted-foreground text-sm">{t("inbox.lead")}</p>
				<ul class="flex flex-col gap-3">
					{#each inbox.items as item (item.name)}
						{@const label = item.url ?? item.name}
						<li class="border-border flex flex-wrap items-start justify-between gap-3 border-t pt-3 first:border-t-0 first:pt-0">
							<div class="min-w-0 text-sm">
								<p class="font-medium break-all">{label}</p>
								<p class="text-muted-foreground">{item.reason ?? t("inbox.notTried")}</p>
								<p class="text-muted-foreground">{longDay(item.since.slice(0, 10))}</p>
							</div>
							<Button size="sm" variant="outline" aria-label={t("inbox.remove.label", { item: label })} onclick={() => void inbox.remove(item)}>{t("inbox.remove")}</Button>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		<StatusMessage>{inbox.announce}</StatusMessage>
	{/if}
</div>
