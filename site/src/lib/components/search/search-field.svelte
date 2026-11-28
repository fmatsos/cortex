<script lang="ts">
	import Icon from "#lib/components/icon.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { t } from "#lib/i18n/index.js";

	// The search field: the input (a combobox over the palette's listbox), the shortcut hint and the entry to the assistant. Presentation only:
	// the text, the keys and the panel are the parent's. "main": large page field with a labelled assistant button beside it; "header": compact
	// field with the button inside it.
	let {
		input = $bindable<HTMLInputElement | null>(null), main = false, value, listId, expanded, activeId, assistant, mod, oninput, onfocus, onkeydown, onassistant,
	}: {
		input?: HTMLInputElement | null; main?: boolean; value: string; listId: string; expanded: boolean; activeId?: string;
		/** The server answers questions: the assistant is offered. */
		assistant: boolean; mod: string;
		oninput: (value: string) => void; onfocus: () => void; onkeydown: (e: KeyboardEvent) => void; onassistant: () => void;
	} = $props();
</script>

<div class={main ? "flex items-center gap-2" : ""}>
	<div class="relative {main ? 'min-w-0 flex-1' : ''}">
		<Icon name="search" size={main ? 24 : 20} class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
		<Input
			bind:ref={input}
			type="search"
			{value}
			oninput={(e) => oninput(e.currentTarget.value)}
			placeholder={main ? t("search.placeholder.main") : t("search.placeholder.header")}
			aria-label={t("search.label")}
			role="combobox"
			aria-expanded={expanded}
			aria-controls={listId}
			aria-autocomplete="list"
			aria-activedescendant={activeId}
			autocomplete="off"
			spellcheck="false"
			class="{!main && assistant ? 'pr-10' : 'pr-14'} pl-10 {main ? 'h-12 pl-12 text-base md:text-base pointer-coarse:h-12' : ''}"
			{onfocus}
			{onkeydown}
		/>
		<!-- the compact field with the assistant button has no room for the hint (the shortcut itself still works) -->
		{#if !value && (main || !assistant)}
			<kbd class="text-muted-foreground pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 border px-1.5 text-xs sm:block pointer-coarse:hidden">{mod} K</kbd>
		{/if}
		{#if assistant && !main}
			<!-- inside the compact field: the text typed so far goes to the assistant as a draft -->
			<Button variant="ghost" size="icon-xs" class="absolute inset-y-0 right-1 my-auto [&_svg:not([class*='size-'])]:size-4" aria-label={t("assistant.askThis")} title="{t('assistant.askThis')} ({t('assistant.askSend', { key: mod })})" aria-keyshortcuts="Control+Enter Meta+Enter" onclick={onassistant}>
				<Icon name="assistant" size={16} />
			</Button>
		{/if}
	</div>
	{#if assistant && main}
		<!-- beside the large field there is room for the label; narrow screens keep the icon, the name stays -->
		<Button variant="outline" class="h-12 shrink-0 px-3" title="{t('assistant.askThis')} ({t('assistant.askSend', { key: mod })})" aria-keyshortcuts="Control+Enter Meta+Enter" onclick={onassistant}>
			<Icon name="assistant" size={16} /><span class="sr-only sm:not-sr-only">{t("assistant.askThis")}</span>
		</Button>
	{/if}
</div>
