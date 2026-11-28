<script lang="ts">
	import { onMount, tick } from "svelte";
	import { AddDraft } from "#lib/add-draft.svelte.js";
	import { queueHref } from "#lib/add-links.js";
	import Icon from "#lib/components/icon.svelte";
	import CaptureReceipt from "#lib/components/add/capture-receipt.svelte";
	import DestinationPicker from "#lib/components/add/destination-picker.svelte";
	import FilePicker from "#lib/components/add/file-picker.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Dialog from "#lib/components/ui/dialog/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import { startDestination } from "#lib/destination.js";
	import { refusal, sendShare, type ShareResult } from "#lib/share.js";
	import { spaceName } from "#lib/space.js";
	import { labelOf, spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// The Resource tab of the Add page: a link, or files (several at once, chosen or dropped), each with the optional "why I keep it". A link is sent as
	// JSON like the extension does (`{ url, note, as: "resource" }`), the files as one multipart request (`as: "resource"`): the server names them, checks
	// their type and size (415, 413) and answers 409 when the space does not take resources. The two are separate requests: what the space accepted leaves
	// the form (the receipt lists it) and what it did not stays, with its reason, so that sending again sends only that. The link and the note are a draft
	// kept in this browser under the destination (files cannot be kept: said). After a send a receipt shows what was received and where to go on.
	let { returnTo }: { returnTo: string } = $props();
	const uid = $props.id();

	const label = (name: string) => { const r = spaces.rows.find((s) => s.name === name); return r ? labelOf(r) : name; };
	const draft = new AddDraft<{ url: string; why: string }>("resource", spaces.available ? startDestination(spaces.rows, "resources", spaces.current) : spaceName(), label);
	let files = $state<File[]>([]);
	let urlField = $state<HTMLInputElement | null>(null);
	let pending = $state(false), submitted = $state(false);
	/** What the space accepted since the receipt began (one line each), what it refused in the last attempt (with its reason), and where it all went. */
	let accepted = $state<string[]>([]), failed = $state<string[]>([]), sentTo = $state("");

	const link = $derived(draft.fields.url.trim());
	const urlError = $derived(submitted && link && !/^https?:\/\/\S+$/i.test(link) ? t("add.resource.badUrl") : "");
	const emptyError = $derived(submitted && !link && !files.length ? t("add.resource.empty") : "");
	const done = $derived(accepted.length > 0 && failed.length === 0);

	onMount(() => draft.start());
	$effect(() => draft.persist());

	/** What the share route answered, as a line of the receipt. */
	const line = (what: string, r: ShareResult, ok: string) =>
		r.ok ? { ok: true, text: ok } : { ok: false, text: `${what}${t("common.colon")}${r.status === 0 ? t("add.resource.offline") : refusal(r) ? t("add.refused", { reason: r.reason }) : t("add.resource.failed", { status: r.status })}` };

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		submitted = true;
		if (pending) return;
		if (link && urlError) { urlField?.focus(); return; }
		if (!link && !files.length) return;
		pending = true;
		const note = draft.fields.why.trim(), to = draft.to || undefined;
		const results: { ok: boolean; text: string }[] = [];
		try {
			if (link) {
				const r = await sendShare({ url: link, note, as: "resource" }, to);
				results.push(line(link, r, t("add.resource.sentLink", { url: link })));
				if (r.ok) draft.fields.url = ""; // accepted: it is not sent again with the files that failed
			}
			if (files.length) {
				const form = new FormData();
				form.set("note", note); form.set("as", "resource");
				for (const f of files) form.append("file", f);
				const r = await sendShare(form, to);
				results.push(line(t("add.resource.files", { count: files.length }), r, t("add.resource.sentFiles", { count: files.length })));
				if (r.ok) files = [];
			}
			sentTo = draft.to && spaces.available ? label(draft.to) : "";
			accepted = [...accepted, ...results.filter((r) => r.ok).map((r) => r.text)];
			failed = results.filter((r) => !r.ok).map((r) => r.text);
			if (!failed.length) { draft.fields.why = ""; submitted = false; }
		} finally { pending = false; }
	}
	const another = () => { accepted = []; failed = []; void tick().then(() => urlField?.focus()); };
</script>

{#if accepted.length}
	<CaptureReceipt destination={sentTo || undefined} {accepted} {failed} queueHref={queueHref(draft.to, spaces.current)} returnHref={returnTo} onanother={another} />
{/if}

{#if !done}
	<div class="flex flex-col gap-3 {accepted.length ? 'mt-3' : ''}">
		<DestinationPicker kind="resources" value={draft.to} onpick={(name) => draft.choose(name)} />
		{#if draft.notice}<StatusMessage>{draft.notice}</StatusMessage>{/if}
		<form onsubmit={submit} novalidate class="border-border bg-card shadow-surface flex flex-col gap-6 border p-4 sm:p-6">
			<div class="flex flex-col gap-2">
				<label for="{uid}-url" class="text-sm font-semibold">{t("add.resource.url.label")}</label>
				<Input id="{uid}-url" bind:ref={urlField} bind:value={draft.fields.url} type="url" inputmode="url" autocomplete="off" spellcheck={false} aria-invalid={urlError ? "true" : undefined} aria-describedby="{uid}-url-hint {uid}-url-error" />
				<p id="{uid}-url-hint" class="text-muted-foreground text-xs">{t("add.resource.url.hint")}</p>
				<p id="{uid}-url-error" role="alert" class="text-destructive text-sm empty:hidden">{urlError}</p>
			</div>

			<div class="flex flex-col gap-2">
				<FilePicker bind:files label={t("add.resource.files.label")} hint={t("add.resource.files.hint")} error={emptyError} />
				{#if files.length}<p class="text-muted-foreground text-xs">{t("add.draft.files")}</p>{/if}
			</div>

			<div class="flex flex-col gap-2">
				<label for="{uid}-why" class="text-sm font-semibold">{t("add.resource.why.label")}</label>
				<Input id="{uid}-why" bind:value={draft.fields.why} maxlength={300} autocomplete="off" aria-describedby="{uid}-why-hint" />
				<p id="{uid}-why-hint" class="text-muted-foreground text-xs">{t("add.resource.why.hint")}</p>
			</div>

			<div class="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-4">
				<p class="text-muted-foreground text-xs">{t("add.resource.draft")}</p>
				<Button type="submit" disabled={pending}><Icon name="kind-add" size={16} />{t("add.resource.submit")}</Button>
			</div>
			<StatusMessage tone={draft.kept ? "muted" : "error"} class="empty:hidden">{draft.kept ? "" : t("add.draft.unsaved")}</StatusMessage>
			<p role="status" class="text-sm empty:hidden">{pending ? t("add.sending") : ""}</p>
			<!-- nothing accepted: the reasons are here, beside what stays in the form (when something was, the receipt lists them) -->
			<ul class="text-destructive flex flex-col gap-1 text-sm empty:hidden">
				{#each accepted.length ? [] : failed as text, i (i)}<li role="alert">{text}</li>{/each}
			</ul>
		</form>
	</div>
{/if}

<Dialog.Root open={!!draft.conflict} title={t("add.destination.conflict.title", { space: draft.conflict ? label(draft.conflict) : "" })} description={t("add.destination.conflict.text")} onclose={() => draft.answer(undefined)}>
	{#snippet actions()}
		<Button variant="outline" onclick={() => draft.answer(undefined)}>{t("common.cancel")}</Button>
		<Button variant="outline" onclick={() => draft.answer("open")}>{t("add.destination.conflict.open")}</Button>
		<Button onclick={() => draft.answer("keep")}>{t("add.destination.conflict.keep")}</Button>
	{/snippet}
</Dialog.Root>
