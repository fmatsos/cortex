<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import * as Alert from "#lib/components/ui/alert/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import type { CompileStatus } from "#lib/compile.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// The queue of a space as the page "File de compilation" shows it: how many sources wait, the button that starts the run, then (while it runs) the exact
	// counters and the source in hand, never a percentage (the total changes while sources arrive: an indeterminate mark says it is working), and at the
	// end the summary with the last error and where to look next. Presentational: the page passes the state of `compile` (compile.svelte.ts) and what
	// to do; it adds no live region of its own (the layout's one, fed by `compile.announce`, speaks). `interrupted`: the reading was lost, the counters
	// are the last known ones and `onresume` only reads again.
	let {
		status, summary = null, error = "", interrupted = false, canStart = true, rebuilding = false, space, returnHref, onstart, onresume,
	}: {
		status: CompileStatus;
		summary?: { done: number; failed: number; lastError?: string } | null;
		error?: string;
		interrupted?: boolean;
		canStart?: boolean;
		rebuilding?: boolean;
		space?: string;
		returnHref: string;
		onstart: () => void;
		onresume: () => void;
	} = $props();
	const uid = $props.id();
	const running = $derived(status.running);
	const finished = $derived(!running && !!summary);
	const heading = $derived(running ? t("queue.runningTitle") : finished ? t("queue.doneTitle") : status.pending > 0 ? t("queue.pending", { count: status.pending }) : t("queue.none"));
</script>

<section data-compile-queue={running ? "running" : finished ? "done" : "idle"} aria-labelledby="{uid}-heading" aria-busy={running || undefined} class="border-border bg-card shadow-surface flex flex-col gap-4 border p-4 sm:p-6">
	<div class="flex flex-wrap items-baseline justify-between gap-2">
		<h2 id="{uid}-heading" class="text-lg font-semibold tracking-tight">{heading}</h2>
		{#if space}<p class="text-sm"><span class="text-muted-foreground">{t("queue.space")}{t("common.colon")}</span><strong>{space}</strong></p>{/if}
	</div>

	{#if running || finished}
		<p data-queue-counters class="text-sm">{t("queue.counters", { done: status.done, failed: status.failed, pending: status.pending })}</p>
	{/if}

	{#if running}
		{#if status.current}<p class="text-sm break-words">{t("compile.current", { title: status.current.title })}</p>{/if}
		<StatusMessage live={false} busy>
			<span class="bg-muted-foreground size-2 shrink-0 motion-safe:animate-pulse" aria-hidden="true"></span>{t("queue.working")}
		</StatusMessage>
	{:else if !finished}
		<StatusMessage live={false}>{t("queue.before")}</StatusMessage>
	{/if}

	{#if interrupted}
		<Alert.Root role="group" aria-label={t("queue.title")} variant="destructive" data-compile-interrupted>
			<Icon name="error" size={16} />
			<Alert.Description>{t("compile.interrupted")}</Alert.Description>
			<div class="col-start-2 mt-2"><Button size="sm" variant="outline" onclick={onresume}><Icon name="retry" size={16} />{t("compile.resume")}</Button></div>
		</Alert.Root>
	{/if}

	{#if error}<StatusMessage live={false} tone="error"><Icon name="error" size={16} />{error}</StatusMessage>{/if}

	{#if finished && summary}
		<div class="flex flex-col gap-2 text-sm" data-queue-summary>
			<p class="font-medium">{t("compile.summary", { done: summary.done, failed: summary.failed })}</p>
			{#if summary.lastError}<p class="text-destructive text-sm break-words">{summary.lastError}</p>{/if}
			<p class="text-muted-foreground">{rebuilding ? t("queue.rebuilding") + " " : ""}{t("queue.after")}</p>
		</div>
	{/if}

	<div class="border-border flex flex-wrap items-center gap-3 border-t pt-4">
		<Button disabled={running || status.pending === 0 || !canStart} onclick={onstart}><Icon name="generated" size={16} />{running ? t("compile.running") : t("compile.action", { count: status.pending })}</Button>
		<Button variant="outline" href={returnHref}><Icon name="search" size={16} />{t("receipt.back")}</Button>
	</div>
</section>
