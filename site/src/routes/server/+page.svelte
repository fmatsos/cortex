<script lang="ts">
	import { onMount } from "svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import Icon from "#lib/components/icon.svelte";
	import { Input } from "#lib/components/ui/input/index.js";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import { account } from "#lib/account.svelte.js";
	import { assistant } from "#lib/assistant.svelte.js";
	import { buildStatus } from "#lib/build-status.svelte.js";
	import { compile } from "#lib/compile.svelte.js";
	import { toRoute } from "#lib/links.js";
	import { resetServerSearch } from "#lib/server-search.js";
	import { spaces } from "#lib/spaces.svelte.js";
	import { API, siteSource } from "#lib/data/source.js";
	import { ensureAppSpace } from "#lib/app-space.js";
	import { reloadNeeded } from "#lib/runtime-meta.js";
	import { APP_API, checkInstance, isNativeApp, normalizeServerUrl, serverBase, setServerBase } from "#lib/server-url.js";
	import { t } from "#lib/i18n/index.js";

	// The instance the mobile app talks to (see server-url.ts): the address is checked against `GET /api/version` and kept only when the server
	// answers with the API this app speaks. On the web the page only says what it is for. Not in the navigation: the app opens it until an instance is set.
	const uid = $props.id();
	let native = $state(false), current = $state(""), url = $state(""), pending = $state(false), message = $state(""), failed = $state(false), saved = $state(false);
	onMount(() => { native = isNativeApp(); current = serverBase(); url = current; });

	async function save(e: SubmitEvent) {
		e.preventDefault();
		if (pending) return;
		const base = normalizeServerUrl(url);
		failed = true;
		if (!base) { message = t("server.invalid"); return; }
		pending = true; failed = false; saved = false; message = t("server.checking");
		const r = await checkInstance(base);
		if (r.state === "ok") {
			current = setServerBase(base); url = current; message = t("server.ok", { url: current, version: r.version }); // another instance drops the session token (setServerBase)
			// what the launch read from the bundled origin (before any instance existed) is read again from this one, no reload
			assistant.reset(); buildStatus.restart(); compile.reset(); resetServerSearch();
			await ensureAppSpace(); // the space this instance is read in (a multi-space one: not the bundle's address)
			await account.load(); // sign-in methods
			void spaces.load();
			saved = true;
			if (API && (await reloadNeeded(() => siteSource().meta(fetch)))) location.reload(); // the language and features of this instance, read at launch (api mode: runtime-meta.ts)
		} else { failed = true; message = r.state === "unreachable" ? t("server.unreachable", { url: base }) : t(r.state === "instance-old" ? "server.instanceOld" : "server.appOld", { api: r.api, app: APP_API }); }
		pending = false;
	}
</script>

<svelte:head><title>{t("server.title")} · Cortex</title><meta name="robots" content="noindex" /></svelte:head>

<div class="mx-auto flex max-w-xl flex-col gap-4">
	<h1 class="text-3xl font-semibold tracking-tight">{t("server.title")}</h1>
	<p class="text-muted-foreground">{t("server.lead")}</p>
	{#if native}
		<form class="flex flex-col gap-2" onsubmit={save}>
			<label for="{uid}-url" class="text-sm font-semibold">{t("server.label")}</label>
			<Input id="{uid}-url" type="url" bind:value={url} required autocomplete="url" autocapitalize="none" spellcheck={false} aria-describedby="{uid}-hint" />
			<p id="{uid}-hint" class="text-muted-foreground text-sm">{t("server.hint")}</p>
			{#if current}<p class="text-sm">{t("server.current", { url: current })}</p>{/if}
			<div><Button type="submit" disabled={pending}>{pending ? t("server.checking") : t("server.check")}</Button></div>
		</form>
		<StatusMessage tone={failed ? "error" : "muted"} busy={pending}>{message}</StatusMessage>
		<!-- next step once the address is kept: the sign-in buttons live on the account page -->
		{#if saved}
			{#if account.me}<p class="text-sm">{t("server.signedIn", { name: account.me.name || t("account.unnamed") })}</p>
			{:else if account.methods.length}<div><Button href={toRoute("/account")}><Icon name="sign-in" size={16} />{t("server.signIn")}</Button></div>
			{:else}<p class="text-muted-foreground text-sm">{t("server.noSignIn")}</p>{/if}
		{/if}
	{:else}
		<p>{t("server.web")}</p>
	{/if}
</div>
