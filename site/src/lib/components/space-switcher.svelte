<script lang="ts">
	import { account } from "#lib/account.svelte.js";
	import Icon from "#lib/components/icon.svelte";
	import SpaceBadges from "#lib/components/space-badges.svelte";
	import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
	import { toRoute } from "#lib/links.js";
	import { isNativeApp, setAppSpace } from "#lib/server-url.js";
	import { search } from "#lib/search-state.svelte.js";
	import { labelOf, spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// The space the visitor is in, and a menu to go to another one (a `cortex serve` of several spaces only: `/api/spaces`
	// answers) for a signed-in visitor: the title is the main label, the slug the secondary one. Not a menu when there is nothing to
	// choose: one space and no right to create another (its name then stays, as text). Creating and managing are on the account page.
	const shown = $derived(account.me !== null && spaces.available && !!spaces.info && (spaces.list.length > 1 || spaces.canCreate));
	const here = $derived(spaces.info);
	// the visibility and the members are read from each space when the menu opens (a member only: the others are open to this visitor)
	const detailOf = (name: string) => spaces.details[name] ?? undefined;
	// from 6 spaces up, a field filters the list (title or name); with a search in hand, each space also offers to run it there
	const FILTER_FROM = 6;
	let filter = $state("");
	let filterEl = $state<HTMLInputElement | null>(null);
	const filtered = $derived(filter.trim() ? spaces.list.filter((s) => `${labelOf(s)} ${s.name}`.toLowerCase().includes(filter.trim().toLowerCase())) : spaces.list);
	const query = $derived(search.q.trim());
	// in the app the bundled site is the same whatever the space: the choice is kept (cortex:space) and the app starts again from the page asked for
	const native = isNativeApp();
	const switchTo = (name: string, url = toRoute("/")) => { setAppSpace(name); location.assign(url); };
	const people = (name: string) => { const d = detailOf(name); return !d ? "" : d.visibility === "open" ? t("spaces.people.open") : t("spaces.people.members", { count: d.members.length }); };
</script>

{#if !shown && here && spaces.available}
	<!-- nothing to choose (one space, or not signed in): the space the visitor is in, as text -->
	<span class="min-w-0 truncate px-2 font-semibold" title={labelOf(here)}>{labelOf(here)}</span>
{:else if shown && here}
	<DropdownMenu.Root onOpenChange={(open) => {
		if (!open) { filter = ""; return; }
		void spaces.ensure(spaces.names);
		// with a filter field the focus starts there (after the menu's own move to the first item)
		if (spaces.list.length >= FILTER_FROM) setTimeout(() => filterEl?.focus());
	}}>
		<DropdownMenu.Trigger variant="ghost" class="bg-muted/60 hover:bg-muted h-11 max-w-full min-w-0 shrink justify-start gap-1.5 px-2.5 [&_svg:not([class*='size-'])]:size-4" title="{labelOf(here)} · {here.name}" aria-label={t("spaces.switch.current", { title: labelOf(here), name: here.name })}>
			<span class="min-w-0 truncate font-semibold">{labelOf(here)}</span><Icon name="chevron-down" size={16} />
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="start" class="w-80 max-w-[calc(100vw-2rem)]">
			<DropdownMenu.Label class="border-border border-b pb-2">{t("spaces.label")}</DropdownMenu.Label>
			{#if spaces.list.length >= FILTER_FROM}
				<div class="p-1">
					<label for="space-filter" class="sr-only">{t("spaces.filter")}</label>
					<input id="space-filter" bind:this={filterEl} bind:value={filter} type="text" autocomplete="off" placeholder={t("spaces.filter.placeholder")}
						class="border-input bg-card focus-visible:outline-ring h-9 w-full border px-2.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 pointer-coarse:h-11"
						onkeydown={(e) => { if (e.key === "Home" || e.key === "End") e.stopPropagation(); }} />
				</div>
				{#if !filtered.length}<p class="text-muted-foreground px-2 py-2 text-sm" role="status">{t("spaces.filter.none")}</p>{/if}
			{/if}
			{#each filtered as space (space.name)}
				{@const d = detailOf(space.name)}
				<div role="none" class="flex items-stretch">
				<!-- another space is another static site (its own base path): a full page load, never client-side routing -->
				<DropdownMenu.Item href={native ? undefined : `/s/${space.name}/`} onSelect={native ? () => switchTo(space.name) : undefined} data-sveltekit-reload aria-current={space.name === here.name ? "true" : undefined} title={labelOf(space)}
					class="h-auto w-auto min-w-0 flex-1 items-start gap-3 border-l-[3px] py-2.5 {space.name === here.name ? 'border-l-primary bg-accent text-accent-foreground' : 'border-l-transparent'}">
					<Icon name={(space.content.length ? space.content : (d?.content ?? [])).includes("notes") ? "journal" : "space"} size={20} class="mt-0.5 shrink-0" />
					<span class="flex min-w-0 flex-1 flex-col gap-0.5">
						<span class="truncate font-semibold">{labelOf(space)}</span>
						<span class="text-muted-foreground truncate text-sm">{space.name}{#if people(space.name)}{" · "}{people(space.name)}{/if}</span>
						<span class="mt-0.5 flex flex-wrap gap-1"><SpaceBadges content={space.content.length ? space.content : (d?.content ?? [])} readOnly={space.readOnly || (d?.readOnly ?? false)} /></span>
					</span>
					<span class="flex shrink-0 flex-col items-end gap-1">
						{#if d}<SpaceBadges visibility={d.visibility} />{/if}
						{#if space.name === here.name}<Icon name="success" size={16} /><span class="sr-only">{t("spaces.current")}</span>{/if}
					</span>
				</DropdownMenu.Item>
				{#if query}
					<!-- the same search, run in that space: a full load of its own search page (another space is another site) -->
					<DropdownMenu.Item href={native ? undefined : `/s/${space.name}/search/?q=${encodeURIComponent(query)}`} onSelect={native ? () => switchTo(space.name, `${toRoute("/search")}?q=${encodeURIComponent(query)}`) : undefined} data-sveltekit-reload aria-label={t("spaces.searchHere.label", { q: query, title: labelOf(space) })} title={t("spaces.searchHere.label", { q: query, title: labelOf(space) })}
						class="h-auto w-auto shrink-0 flex-col justify-center gap-1 px-2.5 text-xs"><Icon name="search" size={16} />{t("spaces.searchHere")}</DropdownMenu.Item>
				{/if}
				</div>
			{/each}
			<DropdownMenu.Separator />
			{#if spaces.canCreate}
				<DropdownMenu.Item href={toRoute("/account/new")}><Icon name="kind-add" size={16} />{t("spaces.create")}</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Item href={toRoute("/account")}><Icon name="account" size={16} />{t("spaces.manage")}</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/if}
