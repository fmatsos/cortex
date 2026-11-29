<script lang="ts">
	import ActivityTabs from "#lib/components/activity-tabs.svelte";
	import { onMount, tick } from "svelte";
	import { afterNavigate, goto } from "$app/navigation";
	import ChipButton from "#lib/components/chip-button.svelte";
	import Icon from "#lib/components/icon.svelte";
	import KindBadge from "#lib/components/kind-badge.svelte";
	import LogEntryItem from "#lib/components/log-entry.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { toRoute } from "#lib/links.js";
	import { toMaintenance } from "#lib/path-links.js";
	import { archives, countBy, dayLabel, dayOf, dayShort, filterEntries, filterQuery, groupDays, isUnfiltered, type LogFilter, monthLabel, NO_FILTER, readFilter, withIds } from "#lib/log-view.js";
	import { KINDS, kindColor, kindDescription, kindIcon, kindLabel } from "#lib/type-meta.js";
	import { t } from "#lib/i18n/index.js";

	const STEP = 20; // entries displayed per slice
	let { data } = $props();

	// The filters (type, text, period) are authoritative in the URL: the prerendered page knows none of them, they are read in the browser.
	let f = $state<LogFilter>({ ...NO_FILTER });
	let extra = $state(0); // additional slices requested
	let targetId = $state(""); // entry targeted by the direct link (#e-…): always displayed
	let ready = $state(false);
	let search = $state<HTMLInputElement | null>(null);

	const all = $derived(withIds(data.entries));
	const total = $derived(all.length);
	const filtered = $derived(filterEntries(all, f));
	const targetIdx = $derived(targetId ? filtered.findIndex((e) => e.id === targetId) : -1);
	const count = $derived(Math.max(STEP + extra, targetIdx + 1));
	const visible = $derived(filtered.slice(0, count));
	const remaining = $derived(filtered.length - visible.length);
	const days = $derived(groupDays(visible));
	const dayTotals = $derived(countBy(filtered, dayOf));

	// per-facet counts: each list takes the other filters into account, not its own
	const kindCounts = $derived(countBy(filterEntries(all, f, "kind"), (e) => e.kind));
	const kindsShown = $derived(KINDS.filter((k) => kindCounts.has(k.kind) || f.kind === k.kind));
	const kindTotal = $derived([...kindCounts.values()].reduce((a, b) => a + b, 0));
	const months = $derived(archives(filterEntries(all, f, "month")).months);
	const dayList = $derived(archives(filterEntries(all, f, "day")).days);
	const monthValue = $derived(f.month || f.day.slice(0, 7));
	const dayGroups = $derived(
		(f.month ? [f.month] : months.map((m) => m.month)).map((month) => ({ month, days: dayList.filter((d) => d.day.startsWith(month)) })).filter((g) => g.days.length),
	);

	// Filters other than the search field sit in one panel, closed on a phone so the entries come first: its summary names the
	// choices in force. Open from the start where there is room (set once mounted: the prerendered page does not know the width).
	let filtersOpen = $state(false);
	onMount(() => { filtersOpen = matchMedia("(min-width: 40rem)").matches; });
	const chosen = $derived(
		[
			f.kind && t("log.filters.kind", { value: kindLabel(f.kind) }),
			f.day ? t("log.filters.day", { value: dayShort(f.day) }) : f.month && t("log.filters.period", { value: monthLabel(f.month) }),
		].filter(Boolean).join(" · "),
	);

	const set = (next: Partial<LogFilter>) => {
		f = { ...f, ...next };
		extra = 0;
		targetId = "";
	};
	const reset = () => {
		set(NO_FILTER);
		void tick().then(() => search?.focus());
	};
	async function more() {
		const from = visible.length;
		extra = Math.max(extra, count - STEP) + STEP;
		await tick();
		document.getElementById(filtered[from]?.id ?? "")?.focus(); // focus moves to the first added entry
	}

	afterNavigate(async (nav) => {
		const url = nav.to?.url;
		if (!url) return;
		const next = readFilter(url.searchParams);
		if (filterQuery(next) !== filterQuery(f)) f = next;
		const hash = decodeURIComponent(url.hash.slice(1));
		targetId = /^e-[\w-]+$/.test(hash) ? hash : "";
		ready = true;
		if (targetId) {
			await tick();
			// let the entries collapse into summaries (the page height changes) before positioning
			setTimeout(() => document.getElementById(targetId)?.scrollIntoView(), 120);
		}
	});
	// typing updates the URL in place (without a history entry)
	const query = $derived(filterQuery(f));
	$effect(() => {
		if (!ready || location.search === query) return;
		void goto(`${toRoute("/log")}${query}`, { shallow: true, replace: true, keepFocus: true, noScroll: true });
	});

	const select = "border-input bg-card h-9 pointer-coarse:h-11 w-full rounded-md border px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
</script>

<svelte:head><title>{t("nav.log")} · Cortex</title></svelte:head>

<ActivityTabs current="log" />
<h1 class="text-3xl font-semibold tracking-tight">{t("nav.log")}</h1>
<p class="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm"><a href={toRoute("/changes")} class="text-link link-content inline-flex min-h-6 items-center gap-1.5 underline underline-offset-4"><Icon name="recent" size={16} />{t("home.news.changes")}</a><a href={toMaintenance()} class="text-link link-content inline-flex min-h-6 items-center gap-1.5 underline underline-offset-4"><Icon name="stale" size={16} />{t("maint.title")}</a></p>

{#if total}
	<div class="mt-4 max-w-xl">
		<label for="log-search" class="mb-1 block text-sm font-medium">{t("log.search")}</label>
		<Input id="log-search" bind:ref={search} type="search" placeholder={t("log.search.placeholder")} autocomplete="off" value={f.q} oninput={(e) => set({ q: e.currentTarget.value })} />
	</div>

	<details bind:open={filtersOpen} class="group mt-3">
		<summary class="hover:bg-muted focus-visible:outline-ring touch-target -mx-2 flex min-h-6 cursor-pointer items-center gap-2 px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
			<Icon name="chevron-down" size={16} class="shrink-0 motion-safe:transition-transform group-open:rotate-180" />
			<span class="font-medium">{t("log.filters")}</span>
			<span class="text-muted-foreground min-w-0 truncate">{chosen || t("log.filters.none")}</span>
		</summary>
		<div class="mt-3 grid gap-3 sm:max-w-xl sm:grid-cols-2">
			<div>
				<label for="log-month" class="mb-1 block text-sm font-medium">{t("log.period")}</label>
				<select id="log-month" class={select} value={monthValue} onchange={(e) => set({ month: e.currentTarget.value, day: "" })}>
					<option value="">{t("log.period.all")}</option>
					{#each months as m (m.month)}
						<option value={m.month}>{monthLabel(m.month)} ({m.n})</option>
					{/each}
				</select>
			</div>
			<div>
				<label for="log-day" class="mb-1 block text-sm font-medium">{t("log.day")}</label>
				<select id="log-day" class={select} value={f.day} onchange={(e) => set({ day: e.currentTarget.value, month: "" })}>
					<option value="">{t("log.day.all")}</option>
					{#each dayGroups as g (g.month)}
						<optgroup label={monthLabel(g.month)}>
							{#each g.days as d (d.day)}
								<option value={d.day}>{dayShort(d.day)} ({d.n})</option>
							{/each}
						</optgroup>
					{/each}
				</select>
			</div>
		</div>

		<ul class="touch-gap mt-3 flex flex-wrap gap-2" aria-label={t("log.kindFilter")}>
			<li>
				<ChipButton pressed={f.kind === ""} onclick={() => set({ kind: "" })}>{t("log.kind.all")} <span class="text-muted-foreground">{kindTotal}</span></ChipButton>
			</li>
			{#each kindsShown as k (k.kind)}
				<li>
					<ChipButton pressed={f.kind === k.kind} describedby="type-{k.kind}" onclick={() => set({ kind: f.kind === k.kind ? "" : k.kind })}>
						<Icon name={kindIcon(k.kind)} size={16} style="color: {kindColor(k.kind)}" />
						{k.label} <span class="text-muted-foreground">{kindCounts.get(k.kind) ?? 0}</span>
					</ChipButton>
				</li>
			{/each}
		</ul>

		<details class="group/help mt-3">
			<summary class="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 touch-target inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-md text-sm focus-visible:ring-3 [&::-webkit-details-marker]:hidden">
				<Icon name="chevron-down" size={16} class="motion-safe:transition-transform group-open/help:rotate-180" />
				{t("log.kinds.help")}
			</summary>
			<dl class="mt-2 space-y-2 text-sm">
				{#each KINDS as k (k.kind)}
					<div class="grid items-baseline gap-x-3 gap-y-1 sm:grid-cols-[9.5rem_1fr]">
						<dt><KindBadge kind={k.kind} /></dt>
						<dd id="type-{k.kind}" class="text-muted-foreground">{kindDescription(k.kind)}</dd>
					</div>
				{/each}
			</dl>
		</details>
	</details>

	<p class="text-muted-foreground mt-4 text-sm" role="status">
		{filtered.length === total ? t("log.entries", { count: total }) : t("log.entriesOf", { shown: filtered.length, count: total })}{#if filtered.length && remaining}, {t("log.displayed", { count: visible.length })}{/if}
	</p>

	{#if filtered.length}
		<ol class="mt-6 space-y-10">
			{#each days as d (d.day)}
				<li>
					<h2 class="flex items-baseline gap-2 text-lg font-semibold first-letter:uppercase">
						<time datetime={d.day} class="tabular-nums">{dayLabel(d.day)}</time>
						<span class="text-muted-foreground text-sm font-normal tabular-nums">{t("log.entries", { count: dayTotals.get(d.day) ?? 0 })}</span>
					</h2>
					<ol class="border-border mt-4 ml-1 space-y-5 border-l pl-6">
						{#each d.entries as e (e.id)}
							<LogEntryItem entry={e} target={e.id === targetId} />
						{/each}
					</ol>
				</li>
			{/each}
		</ol>
		{#if remaining}
			<div class="mt-8">
				<Button variant="outline" onclick={more}>
					{t("log.more", { count: Math.min(STEP, remaining) })}
					<span class="text-muted-foreground">({t("log.remaining", { count: remaining })})</span>
				</Button>
			</div>
		{/if}
	{:else}
		<div class="mt-6">
			<p class="text-muted-foreground">{f.q.trim() ? t("log.noMatchFor", { q: f.q.trim() }) : t("log.noMatch")}</p>
			{#if !isUnfiltered(f)}
				<Button variant="outline" class="mt-3" onclick={reset}>
					<Icon name="clear" size={16} />
					{t("log.clearFilters")}
				</Button>
			{/if}
		</div>
	{/if}
{:else}
	<p class="text-muted-foreground mt-4">{t("log.empty")}</p>
{/if}
