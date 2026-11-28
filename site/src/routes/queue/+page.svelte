<script lang="ts">
	import { page } from "$app/state";
	import { account } from "#lib/account.svelte.js";
	import { buildStatus } from "#lib/build-status.svelte.js";
	import { compile } from "#lib/compile.svelte.js";
	import CompileQueue from "#lib/components/compile-queue.svelte";
	import Icon from "#lib/components/icon.svelte";
	import * as Empty from "#lib/components/ui/empty/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { StatePanel } from "#lib/components/ui/state-panel/index.js";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import { toRoute } from "#lib/links.js";
	import { returnHref } from "#lib/return-href.js";
	import { search } from "#lib/search-state.svelte.js";
	import { labelOf, spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// "Compile queue": the sources this space has received and not yet compiled, the start of the run (`POST /api/compile`, the account menu's entry
	// does the same), its progress with the server's exact counters and, once it ends, the summary and the way back to the search. The state is
	// `compile` (compile.svelte.ts): the same one the notice under the header and the menu follow. Only a signed-in member of a space served by
	// `cortex serve` can read it (the server says so: 401, 403, 404 mean "not here"); a static export has no queue.
	$effect(() => { if (account.me && spaces.loaded && !spaces.readOnly) void compile.probe(); });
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
		<StatusMessage busy><Icon name="retry" size={16} class="motion-safe:animate-spin" />{t("account.loading")}</StatusMessage>
	{:else if !account.me}
		<Empty.Root>
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="generated" size={20} /></Empty.Media>
				<Empty.Title>{t("queue.signedOut.title")}</Empty.Title>
				<Empty.Description>{t("queue.signedOut.text")}</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if spaces.readOnly}
		<StatePanel title={t("queue.readOnly.title")}>{t("queue.readOnly.text")}</StatePanel>
	{:else if compile.unreachable}
		<StatePanel tone="error" title={t("queue.unreachable.title")}>
			{t("queue.unreachable.text")}
			{#snippet actions()}<Button size="sm" variant="outline" onclick={() => void compile.probe()}><Icon name="retry" size={16} />{t("common.retry")}</Button>{/snippet}
		</StatePanel>
	{:else if !compile.checked}
		<StatePanel tone="loading" title={t("account.loading")} />
	{:else if !compile.available}
		<StatePanel title={t("queue.unavailable.title")}>{t("queue.unavailable.text")}</StatePanel>
	{:else}
		<CompileQueue
			status={compile.status} summary={compile.summary} error={compile.error} interrupted={compile.interrupted} rebuilding={buildStatus.building}
			{space} returnHref={back} onstart={() => void compile.start()} onresume={() => void compile.resume()}
		/>
	{/if}
</div>
