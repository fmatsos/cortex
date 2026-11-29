<script lang="ts">
	import { onMount, tick } from "svelte";
	import { account } from "#lib/account.svelte.js";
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
	import { Textarea } from "#lib/components/ui/textarea/index.js";
	import { startDestination } from "#lib/destination.js";
	import { fromFile, insert, type Insert } from "#lib/markdown-edit.js";
	import { refusal, sendShare } from "#lib/share.js";
	import { apiHeaders } from "#lib/app-auth.js";
	import { apiCredentials } from "#lib/server-url.js";
	import { spaceApi, spaceName } from "#lib/space.js";
	import { labelOf, spaces } from "#lib/spaces.svelte.js";
	import { contentLang, t } from "#lib/i18n/index.js";

	// The Note tab of the Add page: a title, Markdown text (with a toolbar, a preview drawn by the server and the import of a .md file), "why I keep it" and
	// attachments. Everything goes through the share route of the destination space (`POST <space>/share/api`, see share.ts): it lands in `inbox/`, is added
	// as a raw source and waits to be compiled; one multipart request when files are attached (the server ties them to the note). The draft stays in this
	// browser, under the destination it will be sent to (add-draft.svelte.ts), until it is sent. After a send a receipt takes the form's place.
	let { returnTo }: { returnTo: string } = $props();
	const uid = $props.id();
	const MAX_FILE = 2_000_000;

	const label = (name: string) => { const r = spaces.rows.find((s) => s.name === name); return r ? labelOf(r) : name; };
	const draft = new AddDraft<{ title: string; body: string; why: string }>("note", spaces.available ? startDestination(spaces.rows, "notes", spaces.current) : spaceName(), label);
	let mode = $state<"write" | "preview">("write");
	let area = $state<HTMLTextAreaElement | null>(null);
	let titleField = $state<HTMLInputElement | null>(null);
	let file = $state<HTMLInputElement | null>(null);
	let pending = $state(false), submitted = $state(false);
	let info = $state(""), error = $state("");
	let html = $state(""), drawing = $state(false);
	let attachments = $state<File[]>([]); // not part of the draft: a file cannot be kept in the browser's storage
	let receipt = $state<{ destination: string; line: string } | null>(null);
	let incoming = $state<{ name: string; body: string; title: string } | null>(null), confirming = $state(false);

	const titleError = $derived(submitted && !draft.fields.title.trim() ? t("add.error.title") : "");
	const bodyError = $derived(submitted && !draft.fields.body.trim() ? t("add.error.body") : "");

	onMount(() => draft.start());
	$effect(() => draft.persist());

	// ---- the toolbar ------------------------------------------------------------------------------------------------------------
	const TOOLS: { what: Insert; label: "add.tool.heading" | "add.tool.bold" | "add.tool.italic" | "add.tool.bullets" | "add.tool.link" | "add.tool.checkbox"; glyph: string; class?: string }[] = [
		{ what: "heading", label: "add.tool.heading", glyph: "H" },
		{ what: "bold", label: "add.tool.bold", glyph: "B", class: "font-bold" },
		{ what: "italic", label: "add.tool.italic", glyph: "I", class: "italic" },
		{ what: "bullets", label: "add.tool.bullets", glyph: "•" },
		{ what: "link", label: "add.tool.link", glyph: "Link" },
		{ what: "checkbox", label: "add.tool.checkbox", glyph: "[ ]", class: "font-mono" },
	];
	async function apply(what: Insert) {
		if (!area) return;
		const r = insert(what, draft.fields.body, area.selectionStart, area.selectionEnd, t("add.tool.placeholder"));
		draft.fields.body = r.text;
		await tick(); // the field shows the new text before the selection is put back
		area.focus();
		area.setSelectionRange(r.start, r.end);
	}

	// ---- the preview: the server's rendering of the wiki's pages; where it cannot answer, the text as it is -----------------------
	const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
	let drawn = 0;
	async function draw() {
		const md = (draft.fields.title.trim() ? `# ${draft.fields.title.trim()}\n\n` : "") + draft.fields.body;
		const run = ++drawn;
		if (!md.trim()) { html = ""; drawing = false; return; }
		drawing = true;
		let out = `<p class="whitespace-pre-wrap">${escape(md)}</p>`;
		try {
			const r = await fetch(spaceApi("/api/markdown"), { method: "POST", credentials: apiCredentials(), headers: apiHeaders({ "content-type": "application/json" }), body: JSON.stringify({ md }) });
			const b = r.ok ? ((await r.json().catch(() => ({}))) as { html?: unknown }) : {};
			if (typeof b.html === "string") out = b.html;
		} catch { /* unreachable: the plain text stands */ }
		if (run !== drawn) return; // an older answer arriving late
		html = out;
		drawing = false;
	}
	function show(next: "write" | "preview") {
		mode = next;
		if (next === "preview") void draw();
		else void tick().then(() => area?.focus());
	}

	// ---- a .md file: its first # heading is the title; it never replaces text that is there without asking --------------------------------
	function take(r: { name: string; body: string; title: string }) {
		draft.fields.body = r.body;
		if (r.title) draft.fields.title = r.title;
		info = t("add.import.done", { name: r.name });
		if (mode === "preview") void draw();
	}
	async function importFile(e: Event & { currentTarget: HTMLInputElement }) {
		const f = e.currentTarget.files?.[0];
		e.currentTarget.value = ""; // the same file can be chosen again
		if (!f) return;
		info = ""; error = "";
		if (f.size > MAX_FILE) { error = t("add.import.tooBig"); return; }
		try {
			const r = fromFile(await f.text());
			const got = { name: f.name, body: r.body, title: r.title ?? "" };
			if (draft.fields.body.trim()) { incoming = got; confirming = true; } // text is there: the visitor chooses
			else take(got);
		} catch { error = t("add.import.failed"); }
	}
	const keepMine = () => { incoming = null; confirming = false; info = t("add.import.kept"); };
	const replaceMine = () => { const got = incoming; incoming = null; confirming = false; if (got) take(got); };

	// ---- the send ----------------------------------------------------------------------------------------------------------------------
	async function submit(e: SubmitEvent) {
		e.preventDefault();
		info = ""; error = ""; submitted = true;
		if (pending) return;
		const { title, body, why } = draft.fields;
		if (!title.trim() || !body.trim()) { (title.trim() ? area : titleField)?.focus(); return; }
		pending = true;
		// with attachments: one multipart request, the files are tied to the note by the server (each its own source, linked both ways)
		let share: Record<string, unknown> | FormData = { title: title.trim(), text: body, note: why, as: "note" };
		if (attachments.length) {
			share = new FormData();
			for (const [k, v] of Object.entries({ title: title.trim(), text: body, note: why, as: "note" })) share.set(k, v);
			for (const f of attachments) share.append("file", f);
		}
		const to = draft.to;
		const r = await sendShare(share, to || undefined);
		if (r.ok) {
			receipt = { destination: to && spaces.available ? label(to) : "", line: t("add.note.accepted", { title: title.trim() }) };
			draft.clear(); attachments = []; mode = "write"; submitted = false;
		} else {
			// the share route answers in plain text: the space refusing (409: read-only, or it does not hold notes) says why
			error = r.status === 0 ? t("add.offline") : refusal(r) ? t("add.refused", { reason: r.reason }) : t("add.failed", { status: r.status });
			if (r.status === 401) account.expire();
		}
		pending = false;
	}
</script>

{#if receipt}
	<CaptureReceipt
		destination={receipt.destination || undefined} accepted={[receipt.line]} queueHref={queueHref(draft.to, spaces.current)} returnHref={returnTo}
		onanother={() => { receipt = null; info = ""; error = ""; void tick().then(() => titleField?.focus()); }}
	/>
{:else}
	<div class="flex flex-col gap-3">
		<DestinationPicker kind="notes" value={draft.to} onpick={(name) => draft.choose(name)} />
		{#if draft.notice}<StatusMessage>{draft.notice}</StatusMessage>{/if}
		<form onsubmit={submit} novalidate class="border-border bg-card shadow-surface flex flex-col gap-6 border p-4 sm:p-6">
			<div class="flex flex-col gap-2">
				<label for="{uid}-title" class="text-sm font-semibold">{t("add.note.title.label")}</label>
				<Input id="{uid}-title" bind:ref={titleField} bind:value={draft.fields.title} maxlength={200} required autocomplete="off" aria-invalid={titleError ? "true" : undefined} aria-describedby="{uid}-title-error" />
				<p id="{uid}-title-error" role="alert" class="text-destructive text-sm empty:hidden">{titleError}</p>
			</div>

			<div class="flex flex-col gap-2">
				<div class="flex flex-wrap items-end justify-between gap-2">
					<label for="{uid}-body" class="text-sm font-semibold">{t("add.note.body.label")}</label>
					<div class="flex flex-wrap items-center gap-2">
						<Button type="button" variant="outline" size="sm" onclick={() => file?.click()}><Icon name="export-markdown" size={16} />{t("add.import")}</Button>
						<input bind:this={file} type="file" accept=".md,.markdown,text/markdown" hidden onchange={importFile} />
						<div role="group" aria-label={t("add.mode.label")} class="flex gap-1">
							<Button type="button" size="sm" variant={mode === "write" ? "secondary" : "outline"} aria-pressed={mode === "write"} onclick={() => show("write")}>{t("add.mode.write")}</Button>
							<Button type="button" size="sm" variant={mode === "preview" ? "secondary" : "outline"} aria-pressed={mode === "preview"} onclick={() => show("preview")}>{t("add.mode.preview")}</Button>
						</div>
					</div>
				</div>
				<div hidden={mode !== "write"} class="flex flex-col gap-2">
					<div role="toolbar" aria-label={t("add.toolbar.label")} aria-controls="{uid}-body" class="flex flex-wrap gap-1">
						{#each TOOLS as tool (tool.what)}
							<Button type="button" size="sm" variant="outline" title={t(tool.label)} onclick={() => apply(tool.what)}>
								<span aria-hidden="true" class={tool.class}>{tool.glyph}</span><span class="sr-only">{t(tool.label)}</span>
							</Button>
						{/each}
					</div>
					<Textarea id="{uid}-body" bind:ref={area} bind:value={draft.fields.body} rows={14} spellcheck lang={contentLang} class="min-h-64 font-mono" aria-invalid={bodyError ? "true" : undefined} aria-describedby="{uid}-body-hint {uid}-body-error" />
					<p id="{uid}-body-hint" class="text-muted-foreground text-sm">{t("add.note.body.hint")}</p>
					<p id="{uid}-body-error" role="alert" class="text-destructive text-sm empty:hidden">{bodyError}</p>
				</div>
				{#if mode === "preview"}
					<div class="border-border min-h-64 border p-4" aria-busy={drawing || undefined}>
						{#if drawing}
							<p class="text-muted-foreground text-sm" role="status"><Icon name="retry" size={16} class="mr-1 inline motion-safe:animate-spin" />{t("add.preview.loading")}</p>
						{:else if html}
							<div class="wiki" lang={contentLang}>{@html html}</div>
						{:else}
							<p class="text-muted-foreground text-sm">{t("add.preview.empty")}</p>
						{/if}
					</div>
				{/if}
			</div>

			<div class="flex flex-col gap-2">
				<label for="{uid}-why" class="text-sm font-semibold">{t("add.note.why.label")}</label>
				<Input id="{uid}-why" bind:value={draft.fields.why} maxlength={300} autocomplete="off" aria-describedby="{uid}-why-hint" />
				<p id="{uid}-why-hint" class="text-muted-foreground text-sm">{t("add.note.why.hint")}</p>
			</div>

			<div class="flex flex-col gap-2">
				<FilePicker bind:files={attachments} label={t("add.note.attach.label")} hint={t("add.note.attach.hint")} />
				{#if attachments.length}<p class="text-muted-foreground text-sm">{t("add.draft.files")}</p>{/if}
			</div>

			<div class="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-4">
				<p class="text-muted-foreground text-sm">{t("add.draft")}</p>
				<Button type="submit" disabled={pending}><Icon name="kind-add" size={16} />{t("add.note.submit")}</Button>
			</div>
			<StatusMessage tone={draft.kept ? "muted" : "error"} class="empty:hidden">{draft.kept ? "" : t("add.draft.unsaved")}</StatusMessage>
			<p role="status" class="text-sm empty:hidden {info ? 'text-foreground' : ''}">{pending ? t("add.sending") : info}</p>
			<p role="alert" class="text-destructive text-sm empty:hidden">{error}</p>
		</form>
	</div>
{/if}

<Dialog.Root bind:open={confirming} title={t("add.import.confirm.title")} description={t("add.import.confirm.text", { name: incoming?.name ?? "" })} onclose={() => { if (incoming) keepMine(); }}>
	{#snippet actions()}
		<!-- svelte-ignore a11y_autofocus -->
		<Button variant="outline" autofocus onclick={keepMine}>{t("add.import.confirm.keep")}</Button>
		<Button onclick={replaceMine}>{t("add.import.confirm.replace")}</Button>
	{/snippet}
</Dialog.Root>

<Dialog.Root open={!!draft.conflict} title={t("add.destination.conflict.title", { space: draft.conflict ? label(draft.conflict) : "" })} description={t("add.destination.conflict.text")} onclose={() => draft.answer(undefined)}>
	{#snippet actions()}
		<Button variant="outline" onclick={() => draft.answer(undefined)}>{t("common.cancel")}</Button>
		<Button variant="outline" onclick={() => draft.answer("open")}>{t("add.destination.conflict.open")}</Button>
		<Button onclick={() => draft.answer("keep")}>{t("add.destination.conflict.keep")}</Button>
	{/snippet}
</Dialog.Root>
