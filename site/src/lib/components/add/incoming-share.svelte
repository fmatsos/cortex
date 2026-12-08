<script lang="ts">
	import { onDestroy } from "svelte";
		import { queueHref } from "#lib/add-links.js";
	import Icon from "#lib/components/icon.svelte";
	import CaptureReceipt from "#lib/components/add/capture-receipt.svelte";
	import DestinationPicker from "#lib/components/add/destination-picker.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { StatusMessage } from "#lib/components/ui/status-message/index.js";
	import { Textarea } from "#lib/components/ui/textarea/index.js";
	import { compatible, startDestination } from "#lib/destination.js";
	import { incomingShare } from "#lib/incoming-share.svelte.js";
	import { readFiles, type Incoming } from "#lib/incoming-share.js";
	import { refusal, sendShare, type ShareResult } from "#lib/share.js";
	import { labelOf, spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// What another app shared to this one (a link, a text, files, or a selected text), above the tabs of the Add page: the visitor checks it, picks the space,
	// may add "why I keep it", then sends. It is its own state (incoming-share.svelte.ts), never a draft: what the forms below saved is left alone. The link
	// and the text go as ONE JSON share `{ title, text, url, note }` like the browser extension (no `as`: the server decides what it is), the files as one
	// multipart request with the note. What the space accepted leaves the panel and what it did not stays, with its reason, so that sending again sends only that.
	let { share, returnTo }: { share: Incoming; returnTo: string } = $props();
	const uid = $props.id();

	const label = (name: string) => { const r = spaces.rows.find((s) => s.name === name); return r ? labelOf(r) : name; };
	// svelte-ignore state_referenced_locally
	let title = $state(share.title), url = $state(share.url), text = $state(share.text), note = $state(""), files = $state(share.files);
	// the kind the destination must take: a link or files are resources; a bare text is a note when no space takes resources
	const kind = $derived((spaces.available ? compatible(spaces.rows, "resources").length > 0 : spaces.accepts("resources")) ? "resources" : "notes");
	// svelte-ignore state_referenced_locally
	let to = $state(spaces.available ? startDestination(spaces.rows, kind, spaces.current) : "");

	let pending = $state(false), submitted = $state(false), sent = $state(false);
	let accepted = $state<string[]>([]), failed = $state<string[]>([]), sentTo = $state("");
	let urlField = $state<HTMLInputElement | null>(null);

	const link = $derived(url.trim());
	const urlError = $derived(submitted && link && !/^https?:\/\/\S+$/i.test(link) ? t("add.resource.badUrl") : "");
	const emptyError = $derived(submitted && !link && !text.trim() && !files.length ? t("add.incoming.empty") : "");
	// the site needs a login: the link alone gives nothing, so the post's text is asked for (the visitor may send the link anyway)
	const walled = $derived(!!link && !text.trim() && share.walled && link === share.url);

	const line = (what: string, r: ShareResult, ok: string) =>
		r.ok ? { ok: true, text: ok } : { ok: false, text: `${what}${t("common.colon")}${r.status === 0 ? t("add.resource.offline") : refusal(r) ? t("add.refused", { reason: r.reason }) : t("add.resource.failed", { status: r.status })}` };

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		submitted = true;
		if (pending) return;
		if (link && urlError) { urlField?.focus(); return; }
		if (!link && !text.trim() && !files.length) return;
		pending = true;
		const why = note.trim(), dest = to || undefined, results: { ok: boolean; text: string }[] = [];
		try {
			if (link || text.trim()) {
				const r = await sendShare({ title: title.trim(), text: text.trim(), url: link, note: why }, dest);
				const what = link || title.trim() || t("add.incoming.text");
				results.push(line(what, r, link ? t("add.resource.sentLink", { url: link }) : t("add.incoming.sentText")));
				if (r.ok) { url = ""; text = ""; title = ""; } // accepted: it is not sent again with the files that failed
			}
			if (files.length) {
				const read = await readFiles(files);
				if (read.failed.length) results.push({ ok: false, text: `${read.failed.join(", ")}${t("common.colon")}${t("add.incoming.unreadable")}` });
				if (read.files.length) {
					const form = new FormData();
					form.set("note", why);
					for (const f of read.files) form.append("file", f);
					const r = await sendShare(form, dest);
					results.push(line(t("add.resource.files", { count: read.files.length }), r, t("add.resource.sentFiles", { count: read.files.length })));
					if (r.ok) files = files.filter((f) => read.failed.includes(f.name));
				}
			}
			sentTo = to && spaces.available ? label(to) : "";
			accepted = [...accepted, ...results.filter((r) => r.ok).map((r) => r.text)];
			failed = results.filter((r) => !r.ok).map((r) => r.text);
			if (!failed.length) { sent = true; incomingShare.settle(); }
		} finally { pending = false; }
	}
	// the receipt's "Add something else" closes the panel; "Ignore" forgets the share (the copies of its files go with it)
	// leaving the page after a send closes the receipt too (a new share has replaced this one by then: it stays)
	onDestroy(() => { if (sent && incomingShare.current === share) incomingShare.current = undefined; });
	const close = () => { sent = false; accepted = []; failed = []; if (incomingShare.current === share) incomingShare.done(); };
</script>

<section data-incoming-share aria-labelledby="{uid}-h" class="flex flex-col gap-3">
	{#if accepted.length}
		<CaptureReceipt destination={sentTo || undefined} {accepted} {failed} queueHref={queueHref(to, spaces.current)} returnHref={returnTo} onanother={close} />
	{/if}

	{#if !sent}
		<DestinationPicker {kind} value={to} onpick={(name) => (to = name)} />
		<form onsubmit={submit} novalidate class="border-border bg-card shadow-surface flex flex-col gap-6 border p-4 sm:p-6">
			<div>
				<h2 id="{uid}-h" class="text-lg font-semibold">{t("add.incoming.title")}</h2>
				<p class="text-muted-foreground mt-1 text-sm">{t("add.incoming.lead")}</p>
			</div>

			<div class="flex flex-col gap-2">
				<label for="{uid}-title" class="text-sm font-semibold">{t("add.note.title.label")}</label>
				<Input id="{uid}-title" bind:value={title} autocomplete="off" />
			</div>

			<div class="flex flex-col gap-2">
				<label for="{uid}-url" class="text-sm font-semibold">{t("add.resource.url.label")}</label>
				<Input id="{uid}-url" bind:ref={urlField} bind:value={url} type="url" inputmode="url" autocomplete="off" spellcheck={false} aria-invalid={urlError ? "true" : undefined} aria-describedby="{uid}-url-error" />
				<p id="{uid}-url-error" role="alert" class="text-destructive text-sm empty:hidden">{urlError}</p>
			</div>

			<div class="flex flex-col gap-2">
				<label for="{uid}-text" class="text-sm font-semibold">{t("add.note.body.label")}</label>
				<Textarea id="{uid}-text" bind:value={text} rows={5} aria-describedby="{uid}-walled" />
				<p id="{uid}-walled" data-walled class="text-sm font-medium empty:hidden">{walled ? t("add.incoming.walled", { host: share.host }) : ""}</p>
			</div>

			{#if files.length || share.skipped.length}
				<div class="flex flex-col gap-2">
					<p id="{uid}-files" class="text-sm font-semibold">{t("add.resource.files.label")}</p>
					<ul aria-labelledby="{uid}-files" class="flex flex-col gap-1 text-sm">
						{#each files as f (f.path)}
							<li class="bg-secondary border-border flex items-center justify-between gap-3 border px-3 py-1">
								<span class="[overflow-wrap:anywhere]">{f.name}</span>
								<Button type="button" variant="ghost" size="icon-sm" aria-label={t("add.resource.remove", { name: f.name })} onclick={() => (files = files.filter((g) => g !== f))}><Icon name="close-selection" size={16} /></Button>
							</li>
						{/each}
					</ul>
					{#if share.skipped.length}<p class="text-destructive text-sm [overflow-wrap:anywhere]">{t("add.incoming.skipped", { names: share.skipped.join(", ") })}</p>{/if}
				</div>
			{/if}

			<div class="flex flex-col gap-2">
				<label for="{uid}-why" class="text-sm font-semibold">{t("add.resource.why.label")}</label>
				<Input id="{uid}-why" bind:value={note} maxlength={300} autocomplete="off" aria-describedby="{uid}-why-hint" />
				<p id="{uid}-why-hint" class="text-muted-foreground text-sm">{t("add.resource.why.hint")}</p>
			</div>

			<p role="alert" class="text-destructive text-sm empty:hidden">{emptyError}</p>
			<div class="border-border flex flex-wrap items-center justify-end gap-3 border-t pt-4">
				<Button type="button" variant="outline" disabled={pending} onclick={close}>{t("add.incoming.ignore")}</Button>
				<Button type="submit" disabled={pending}><Icon name="kind-add" size={16} />{t("add.incoming.submit")}</Button>
			</div>
			<StatusMessage class="empty:hidden">{pending ? t("add.sending") : ""}</StatusMessage>
			<ul class="text-destructive flex flex-col gap-1 text-sm empty:hidden">
				{#each accepted.length ? [] : failed as text, i (i)}<li role="alert">{text}</li>{/each}
			</ul>
		</form>
	{/if}
</section>
