<script lang="ts">
	import { tick, untrack } from "svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import FavButton from "#lib/components/fav-button.svelte";
	import Icon from "#lib/components/icon.svelte";
	import { graphFocus, shareUrl } from "#lib/article.js";
	import { toRoute } from "#lib/links.js";
	import { apiHeaders } from "#lib/app-auth.js";
	import { apiCredentials } from "#lib/server-url.js";
	import { spaceApi } from "#lib/space.js";
	import { t } from "#lib/i18n/index.js";

	// Actions of an article: Favorite and the main action (read the original source, on a Source page) stay visible;
	// the secondary actions (copy the link, copy the Markdown, see in the graph) are inline buttons from `sm`
	// and are grouped behind "Actions" on mobile (UI24). Copy feedback goes through a persistent `role="status"`
	// region (UI13); on failure, the text is offered selected in a field for manual copy (UI12).
	// "Mark as reviewed": only when the site is served by `cortex serve` (the HEAD probe answers; a static host has no
	// /api/) and the page awaits a review. HEAD and POST: the service worker only handles GET, nothing is cached.
	// The answer belongs to the page it was launched for: `id` is captured at launch and handed back with the result, and
	// a reply that arrives after a navigation to another page is never announced there (this component outlives the route change).
	type Reviewed = { id: string; by: string; at: string };
	let { id, md, original, reviewable = false, onreviewed }: { id: string; md: string; original?: { url: string; domain: string }; reviewable?: boolean; onreviewed?: (r: Reviewed) => void } = $props();
	// the probe: 204 = validation is available, 409 = this space is read-only (the button stays, disabled, with the reason), anything else = no API
	let probe = $state<"none" | "ok" | "read-only">("none"), reviewingId = $state<string | null>(null);
	const api = $derived(probe === "ok");
	const reviewing = $derived(reviewingId === id);
	$effect(() => { fetch(spaceApi("/api/verify"), { method: "HEAD", credentials: apiCredentials(), headers: apiHeaders() }).then((r) => { probe = r.status === 204 ? "ok" : r.status === 409 ? "read-only" : "none"; }, () => {}); });
	const review = async () => {
		const target = id;
		reviewingId = target;
		message = "";
		try {
			const r = await fetch(spaceApi("/api/verify"), { method: "POST", credentials: apiCredentials(), headers: apiHeaders({ "content-type": "application/json" }), body: JSON.stringify({ id: target }) });
			const b = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(b.error ?? r.statusText);
			onreviewed?.({ id: target, by: b.by, at: new Date().toISOString() });
			await tick();
			if (target === id) message = t("actions.reviewed");
		} catch (e) {
			if (target === id) message = t("actions.reviewFailed", { error: (e as Error).message });
		} finally { if (reviewingId === target) reviewingId = null; }
	};

	type What = "link" | "md";
	let copied = $state<"" | What>("");
	let message = $state("");
	let manual = $state<{ what: What; text: string } | null>(null);
	let field = $state<HTMLTextAreaElement>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	// another page: what the previous one said (confirmation, failure, manual copy) does not follow
	$effect.pre(() => { void id; untrack(() => { message = ""; manual = null; copied = ""; }); });

	const copy = async (what: What) => {
		const text = what === "link" ? shareUrl(location.href) : md;
		clearTimeout(timer);
		try {
			await navigator.clipboard.writeText(text);
			manual = null;
			copied = what;
			message = ""; // cleared then set again: the same repeated confirmation is re-announced
			await tick();
			message = what === "link" ? t("actions.copied.link") : t("actions.copied.md");
			timer = setTimeout(() => { copied = ""; message = ""; }, 3000);
			closeMenu(true);
		} catch {
			copied = "";
			manual = { what, text };
			message = what === "link" ? t("actions.copyFailed.link") : t("actions.copyFailed.md");
			closeMenu();
			await tick();
			field?.focus();
			field?.select();
		}
	};

	// "Actions" menu (mobile): toggle button, Escape and outside click close it again
	let open = $state(false);
	let root = $state<HTMLElement>();
	let trigger = $state<HTMLElement | null>(null);
	const closeMenu = (refocus = false) => {
		if (!open) return;
		open = false;
		if (refocus) trigger?.focus();
	};
</script>

<svelte:window onpointerdown={(e) => { if (open && root && !root.contains(e.target as Node)) closeMenu(); }} />

<div class="flex flex-wrap items-center gap-2">
	<FavButton {id} />
	{#if api && reviewable}
		<Button size="sm" variant="outline" disabled={reviewing} onclick={review}>
			<Icon name="verified" size={16} />
			{t("actions.markReviewed")}
		</Button>
	{:else if probe === "read-only" && reviewable}
		<!-- aria-disabled, not disabled: the button keeps its focus and says why (the reason is also in the context bar) -->
		<Button size="sm" variant="outline" aria-disabled="true" aria-describedby="read-only-reason" title={t("spaces.readOnly.reason")} class="cursor-not-allowed opacity-60" onclick={(e: MouseEvent) => e.preventDefault()}>
			<Icon name="verified" size={16} />
			{t("actions.markReviewed")}
		</Button>
	{/if}
	{#if original}
		<Button href={original.url} rel="noopener noreferrer" size="sm" title={original.domain || original.url}>
			<Icon name="external-link" size={16} />
			{t("actions.readOriginal")}
			<span class="sr-only"> ({original.domain}) — {t("common.externalLink")}</span>
		</Button>
	{/if}

	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		bind:this={root}
		class="relative sm:contents"
		onkeydown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); closeMenu(true); } }}
		onfocusout={(e) => { if (open && !root?.contains(e.relatedTarget as Node | null)) open = false; }}
	>
		<Button bind:ref={trigger} variant="outline" size="sm" class="sm:hidden" aria-expanded={open} aria-controls="page-actions-menu" onclick={() => (open = !open)}>
			<Icon name="chevron-down" size={16} class={open ? "rotate-180" : undefined} />
			{t("actions.menu")}
		</Button>
		<div
			id="page-actions-menu"
			class={[
				"sm:contents",
				open ? "bg-popover absolute top-full left-0 z-20 mt-1 flex w-64 max-w-[calc(100vw-2rem)] flex-col gap-1.5 rounded-lg border p-2 shadow-md" : "hidden",
			]}
		>
			<Button variant="outline" size="sm" class="justify-start sm:justify-center" onclick={() => copy("link")}>
				<Icon name={copied === "link" ? "success" : "copy-link"} size={16} />
				{copied === "link" ? t("common.linkCopied") : t("actions.copyLink")}
			</Button>
			<Button variant="outline" size="sm" class="justify-start sm:justify-center" onclick={() => copy("md")}>
				<Icon name={copied === "md" ? "success" : "copy-markdown"} size={16} />
				{copied === "md" ? t("actions.mdCopied") : t("actions.copyMd")}
			</Button>
			<Button variant="outline" size="sm" class="justify-start sm:justify-center" href="{toRoute('/graph')}{graphFocus(id)}">
				<Icon name="graph" size={16} />
				{t("nav.explore")}
			</Button>
		</div>
	</div>
</div>

<p role="status" class="text-muted-foreground mt-2 text-sm empty:mt-0">{message}</p>
{#if manual}
	<div class="mt-2 max-w-xl">
		<label for="manual-copy" class="text-sm font-medium">{manual.what === "link" ? t("actions.manual.link") : t("actions.manual.md")}</label>
		<textarea
			id="manual-copy"
			bind:this={field}
			readonly
			rows={manual.what === "link" ? 2 : 6}
			value={manual.text}
			class="border-input bg-card mt-1 block w-full rounded-md border px-3 py-2 font-mono text-sm"
		></textarea>
		<Button variant="ghost" size="sm" class="mt-1" onclick={() => { manual = null; message = ""; }}>{t("common.close")}</Button>
	</div>
{/if}
