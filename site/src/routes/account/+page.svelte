<script lang="ts">
	import { onMount } from "svelte";
	import { goto } from "$app/navigation";
	import { account } from "#lib/account.svelte.js";
	import ConfirmDialog from "#lib/components/account/confirm-dialog.svelte";
	import ConversationsSection from "#lib/components/account/conversations-section.svelte";
	import JourneysSection from "#lib/components/account/journeys-section.svelte";
	import SpacesSection from "#lib/components/account/spaces-section.svelte";
	import ArchivedSpacesSection from "#lib/components/account/archived-spaces-section.svelte";
	import { spaces } from "#lib/spaces.svelte.js";
	import Icon from "#lib/components/icon.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import CapabilityNotice from "#lib/components/capability-notice.svelte";
	import { StatePanel } from "#lib/components/ui/state-panel/index.js";
	import { toRoute } from "#lib/links.js";
	import { isNativeApp } from "#lib/server-url.js";
	import { t } from "#lib/i18n/index.js";

	// The account page: identity, sign-out and deletion, the spaces (several-space servers), then the saved conversations and journeys. Prerendered as an empty
	// shell; everything else is loaded in the browser (the account only exists on a `cortex serve` with sign-in).
	let deleting = $state(false), native = $state(false);
	onMount(() => { native = isNativeApp(); });
	const me = $derived(account.me);
</script>

<svelte:head><title>{t("account.mine")} · Cortex</title><meta name="robots" content="noindex" /></svelte:head>

<div class="mx-auto flex max-w-4xl flex-col gap-6">
	<h1 class="text-3xl font-semibold tracking-tight">{t("account.mine")}</h1>

	{#if !account.ready}
		<StatePanel tone="loading" title={t("account.loading")} />
	{:else if me}
		<section aria-label={t("account.identity")} class="border-border bg-card shadow-surface flex flex-col gap-4 border p-4 sm:flex-row sm:items-center sm:justify-between">
			<div class="flex min-w-0 items-center gap-3">
				<span class="bg-muted text-muted-foreground border-border flex size-12 shrink-0 items-center justify-center border"><Icon name="account" size={28} /></span>
				<div class="min-w-0">
					<p class="text-lg font-semibold break-words">{me.name || t("account.unnamed")}</p>
					{#if me.email}<p class="text-muted-foreground text-sm break-all">{me.email}</p>{/if}
					<p class="text-muted-foreground text-sm">{t("account.via", { provider: account.providerLabel(me.provider) })}</p>
				</div>
			</div>
			<div class="flex flex-wrap gap-2">
				<Button variant="outline" onclick={() => void account.signOut()}><Icon name="sign-out" size={16} />{t("account.signOut")}</Button>
				<Button variant="outline" class="text-destructive hover:text-destructive" onclick={() => (deleting = true)}><Icon name="trash" size={16} />{t("account.delete")}</Button>
			</div>
		</section>

		{#if spaces.available}<SpacesSection /><ArchivedSpacesSection />{/if}
		<ConversationsSection />
		<JourneysSection />

		<ConfirmDialog bind:open={deleting} heading={t("account.delete.title")} text={t("account.delete.text")} confirm={t("account.delete.confirm")} failure={t("account.delete.failed")} onconfirm={async () => {
			await account.remove();
			void goto(toRoute("/"), { invalidateAll: true });
		}} />
	{:else}
		{#if account.methods.length}
			<CapabilityNotice kind="signed-out" title={t("account.signedOut.title")}>
				{t("account.signedOut.text")}
				{#snippet action()}
					{#each account.methods as provider (provider.id)}
						<Button onclick={() => account.signIn(provider.id)}><Icon name="sign-in" size={16} />{t("account.signInWith", { label: provider.label })}</Button>
					{/each}
				{/snippet}
			</CapabilityNotice>
		{:else}
			{#snippet setServer()}<Button href={toRoute("/server")}><Icon name="server" size={16} />{t("account.unavailable.setServer")}</Button>{/snippet}
			<!-- in the app, the way out of "no server" is choosing the instance (the web has none to choose) -->
			<CapabilityNotice kind="no-server" title={t("account.unavailable.title")} action={native ? setServer : undefined}>{t("account.unavailable.text")}</CapabilityNotice>
		{/if}
	{/if}
</div>
