<script lang="ts">
	import { features } from "#lib/features.js";
	import "../app.css";
	import { onMount, tick } from "svelte";
	import { afterNavigate, goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { Footer } from "#lib/types.js";
	import { favs } from "#lib/favs.svelte.js";
	import { search } from "#lib/search-state.svelte.js";
	import { searchQuery } from "#lib/search-context.js";
	import { parseQuery, token, wantsFav } from "#lib/query.js";
	import { theme } from "#lib/theme.svelte.js";
	import { lang } from "#lib/lang.svelte.js";
	import { intlLocale, t } from "#lib/i18n/index.js";
	import Icon from "#lib/components/icon.svelte";
	import CortexWordmark from "#lib/components/cortex-wordmark.svelte";
	import SearchBox from "#lib/components/search-box.svelte";
	import RailNav from "#lib/components/rail-nav.svelte";
	import BottomNav from "#lib/components/bottom-nav.svelte";
	import type { NavItem } from "#lib/nav-items.js";
	import { compile } from "#lib/compile.svelte.js";
	import PreferencesMenu from "#lib/components/preferences-menu.svelte";
	import { toRoute } from "#lib/links.js";
	import { toPaths, toMaintenance } from "#lib/path-links.js";
	import { ensureSymbols } from "#lib/icons.js";
	import AssistantPanel from "#lib/components/assistant/assistant-panel.svelte";
	import { Button } from "#lib/components/ui/button/index.js";
	import { assistant } from "#lib/assistant.svelte.js";
	import { account } from "#lib/account.svelte.js";
	import { registerConversationActions } from "#lib/assistant-session.js";
	import { registerJourneyActions } from "#lib/journeys.js";
	import AuthNotice from "#lib/components/auth-notice.svelte";
	import CompileNotice from "#lib/components/compile-notice.svelte";
	import BuildStatus from "#lib/components/build-status.svelte";
	import SpaceSwitcher from "#lib/components/space-switcher.svelte";
	import SpaceContext from "#lib/components/space-context.svelte";
	import { spaces } from "#lib/spaces.svelte.js";
	import { isNativeApp, serverBase, takeFirstLaunch } from "#lib/server-url.js";
	import { listenForShares } from "#lib/incoming-share.js";
	import { incomingShare } from "#lib/incoming-share.svelte.js";

	let { children } = $props();
	// what the account page can do with a saved conversation (resume in the panel, export) and journey (export): before its first render
	registerConversationActions();
	registerJourneyActions();
	// export date and figures: read from `footer.json` once the page is shown, not written into every page (see routes/footer.json).
	// Absent while loading and on failure (offline with no copy, static 404 fallback): the footer then only keeps its links.
	let f = $state<Footer>();
	const fmtDate = (d: string) => {
		const at = new Date(d);
		return t("footer.dateTime", { date: at.toLocaleDateString(intlLocale(), { day: "numeric", month: "long", year: "numeric" }), time: at.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" }) });
	};
	let header = $state<HTMLElement | null>(null);
	// the mobile app only: the instance entry of the navigation, and the first launch (no instance yet) opening the page that asks for it
	let native = $state(false);

	// favorites, search history, theme and language: specific to this browser (localStorage); an account, when the server has
	// one, then keeps theme, language and favorites (account.init reads the stores, so it comes after them)
	onMount(() => {
		// The prerendered page differs from the hydrated one where the browser knows more (the picks of the day, what the space holds): this marks the moment it is settled
		document.documentElement.dataset.hydrated = "";
		native = isNativeApp();
		if (takeFirstLaunch()) void goto(toRoute("/server"));
		// a share from another Android app (cold start included) opens the Add page, where it waits to be sent; with no instance chosen yet the server page comes first and the share stays pending
		listenForShares((raw) => { if (incomingShare.receive(raw) && serverBase()) void goto(toRoute("/add")); });
		theme.init(); lang.init(); search.init(); assistant.probe(); const stop = favs.init(); void account.init().then(() => spaces.load());
		fetch(resolve("/footer.json")).then((r) => (r.ok ? r.json() : undefined)).then((v: Footer | undefined) => { f = v; }, () => {});
		return stop;
	});

	// Real height of the sticky header → offset of anchors and of the skip link (never two assumed heights)
	$effect(() => {
		if (!header) return;
		const el = header, root = document.documentElement;
		const set = () => root.style.setProperty("--anchor-offset", `${Math.ceil(el.getBoundingClientRect().height) + 8}px`);
		set();
		const ro = new ResizeObserver(set);
		ro.observe(el);
		return () => { ro.disconnect(); root.style.removeProperty("--anchor-offset"); };
	});

	// Ctrl+K and "/": focus on the visible search field (the page's one when it has a large one, otherwise the header's); where no field
	// is on screen (a compact header hides its own), the search page opens with the query and scope in hand, and its field takes the focus
	function globalKeys(e: KeyboardEvent) {
		const target = e.target as HTMLElement | null;
		const typing = /^(input|textarea|select)$/i.test(target?.tagName ?? "") || target?.isContentEditable;
		if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
			e.preventDefault();
			if (!search.focus()) void goto(`${toRoute("/search")}${searchQuery(search.q.trim(), search.context)}`).then(() => tick()).then(() => search.focus());
		}
		// Ctrl+I (Cmd+I): the assistant, also from a text field
		else if (assistant.api && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "i") {
			e.preventDefault();
			assistant.setOpen(!assistant.open);
		}
	}
	// the home page starts again from an empty search; /search/ resumes its own from the URL
	// and the icon sprite gets the symbols of HTML injected with {@html} (exported callouts): the build-time scan only
	// covers the document the visitor landed on, not the pages reached by client navigation (also fires on the first
	// load, which covers the 404 shell)
	// and the return of a sign-in that failed (`?auth=`) is read once the router is up, announced and cleared from the URL
	afterNavigate((nav) => { if (nav.to?.route.id === "/") search.q = ""; ensureSymbols(); account.takeNotice(); });

	// active section: the route id also works at prerender (the relative URL cannot be compared)
	const current = (route: string) => page.route.id === route || !!page.route.id?.startsWith(`${route}/`);
	// "Favorites" = the search filtered on `is:fav` (same view everywhere); the shared query only exists in the browser
	const onFavs = $derived(page.route.id === "/search" && wantsFav(parseQuery(search.q)));
	// the home page and /search/ carry their own large field: no second field in the header
	const pageSearch = $derived(page.route.id === "/" || page.route.id === "/search");
	// Main navigation. Three destinations of the first level (search, activity, add), then the ones that explore (links, paths,
	// favorites), then the ones that serve the space (queue, spaces, help). A phone shows the first level in a bottom bar and the
	// rest in its "More" sheet; a wide screen shows everything in the left rail. To add a destination, add one entry here.
	const activity = $derived(["/changes", "/log", "/tags", "/activity", ...(features.review ? ["/review"] : [])].some(current));
	// adding needs a signed-in visitor, and a space that takes notes or resources and is not read-only (the server refuses the rest anyway)
	const canAdd = $derived(!!account.me && spaces.loaded && (spaces.accepts("notes") || spaces.accepts("resources")));
	const primary = $derived<NavItem[]>([
		{ href: toRoute("/search"), icon: "search", label: "nav.search", here: (current("/search") && !onFavs) || page.route.id === "/", search: true },
		{ href: toRoute("/changes"), icon: "activity", label: "nav.activity", here: activity },
		...(canAdd ? [{ href: toRoute("/add"), icon: "kind-add", label: "nav.add", here: current("/add") } satisfies NavItem] : []),
	]);
	// paths only when the wiki has some (footer.json, once loaded)
	const explore = $derived<NavItem[]>([
		{ href: toRoute("/graph"), icon: "graph", label: "nav.graph", rail: "nav.explore", here: current("/graph") },
		...(f?.paths ? [{ href: toPaths(), icon: "journey", label: "nav.paths", here: current("/paths") } satisfies NavItem] : []),
		{ href: `${toRoute("/search")}?q=${encodeURIComponent(token("is", "fav"))}`, icon: "favorites", label: "favs.title", here: onFavs },
	]);
	const tools = $derived<NavItem[]>([
		...(compile.available ? [{ href: toRoute("/queue"), icon: "generated", label: "nav.queue", here: current("/queue") } satisfies NavItem] : []),
		...(account.me && spaces.available ? [{ href: toRoute("/account"), icon: "space", label: "nav.spaces", here: current("/account") } satisfies NavItem] : []),
		...(native ? [{ href: toRoute("/server"), icon: "server", label: "server.title", here: current("/server") } satisfies NavItem] : []),
		{ href: toRoute("/help"), icon: "help", label: "help.label", here: current("/help") },
	]);
	// on a page that has its own large search field, "Search" focuses that field instead of loading the same page again (favorites
	// is a search view too, but its destination is the plain search: it navigates)
	function pick(e: MouseEvent, item: NavItem) {
		if (!item.search || !pageSearch || onFavs || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
		e.preventDefault();
		search.focus();
	}
</script>

<svelte:window onkeydown={globalKeys} />

{#key lang.current}
<a href="#main-content" class="bg-background focus:border-ring sr-only z-50 rounded-md border px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2">{t("layout.skip")}</a>

<!-- DOM order = visual order (mark, space, search, assistant, preferences) at all widths: tabbing follows the eye. The navigation is not
     in the header: a rail on the left from 56rem, a bar at the bottom of a phone (BottomNav, after the page). One row of 56 px: the mark,
     the space (it takes the room left and cuts its label), the assistant and the preferences as 44 px buttons. The search field joins them
     from 56rem of the header's width (CSS only: it is in the first paint, never mounted later) and stays while it has the focus; narrower,
     it is hidden, and the bottom bar and the search page are the way in. -->
<header bind:this={header} class="bg-header text-header-foreground border-header-border @container sticky top-0 z-40 border-b pt-(--safe-top)">
	<!-- relative: anchor of the header search panel, which spans the whole header width -->
	<div class="relative mx-auto flex min-h-[calc(3.5rem-1px)] max-w-7xl items-center px-3 @md:px-4 @5xl:px-8 gap-2 @4xl:gap-4 @7xl:gap-6">
		<!-- a rebuild of the site (cortex serve only): a dot hung beside the mark while it runs (out of the flow: the row never wraps
		     differently), a reload offer under it when it ends -->
		<div class="relative inline-flex shrink-0">
			<a href={toRoute("/")} class="inline-flex min-h-11 items-center gap-2 font-semibold tracking-tight" aria-current={page.route.id === "/" ? "page" : undefined}><CortexWordmark /></a>
			<BuildStatus />
		</div>
		<div class="flex min-w-0 flex-1 items-center @4xl:max-w-[14rem] @4xl:flex-none"><SpaceSwitcher /></div>
		{#if !pageSearch}<SearchBox wide class="@max-4xl:not-focus-within:hidden min-w-0 flex-1 ml-auto max-w-xl" />{/if}
		<!-- assistant | preferences -->
		<div class="flex shrink-0 items-center gap-2 {pageSearch ? 'ml-auto' : '@max-4xl:ml-auto'}">
			{#if assistant.api}
				<!-- label from the header's own width (@container): beside the docked panel the header has less room than the viewport
				     says; narrow, only the icon stays and the label stays as the accessible name -->
				<Button id="assistant-toggle" variant="outline" class="size-11 gap-2 px-2 @6xl:h-9 @6xl:w-auto @6xl:px-3 [&_svg:not([class*='size-'])]:size-5" aria-expanded={assistant.open} aria-controls="assistant-panel" aria-keyshortcuts="Control+I Meta+I" aria-busy={assistant.pending || undefined} title="{t('assistant.title')} (Ctrl I)"
					onclick={() => assistant.setOpen(!assistant.open)}>
					<Icon name="assistant" size={20} class={assistant.pending ? "motion-safe:animate-pulse" : ""} /><span class="sr-only @6xl:not-sr-only">{t("assistant.title")}</span>
				</Button>
			{/if}
			<PreferencesMenu class="size-11 @6xl:h-9 @6xl:w-auto" />
		</div>
	</div>
</header>

<div class="shell">
	<RailNav main={[...primary, ...explore]} {tools} onpick={pick} />
	<div class="shell-body">
		<SpaceContext />
		<AuthNotice />
		<CompileNotice />

		<main id="main-content" tabindex="-1" class="anchor-target mx-auto w-full max-w-7xl flex-1 px-4 py-8 lg:px-8 outline-none">
			{@render children()}
		</main>

		<footer class="text-muted-foreground border-t text-sm print:hidden">
			<div class="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
				<p>
					<a href={toRoute("/")} class="text-foreground font-semibold tracking-tight">Cortex</a>
					{#if f}<span aria-hidden="true">&nbsp;·&nbsp;</span>{t("footer.generated")} <time datetime={f.generatedAt}>{fmtDate(f.generatedAt)}</time>{/if}
					<span aria-hidden="true">&nbsp;·&nbsp;</span><a href={toRoute("/design-system")} class="hover:text-foreground">{t("footer.designSystem")}</a>
				</p>
				<!-- the layout data is absent on the static 404 fallback (no __data.json): the stats are skipped there -->
				{#if f}<ul class="flex flex-wrap gap-x-4 gap-y-1" aria-label={t("footer.stats")}>
					<li><a href="{toRoute('/search')}?q=" class="hover:text-foreground">{t("footer.pages", { count: f.pages })}</a>
						<span class="text-sm">({t("footer.concepts", { count: f.concepts })}, {t("footer.entities", { count: f.entities })}, {t("footer.syntheses", { count: f.syntheses })}, {t("footer.sources", { count: f.sources })})</span></li>
					<li><a href={toRoute("/graph")} class="hover:text-foreground">{t("footer.links", { count: f.links })}</a></li>
					<li><a href={toRoute("/tags")} class="hover:text-foreground">{t("footer.tags", { count: f.tags })}</a></li>
					{#if features.review}<li><a href="{toRoute('/search')}?q={encodeURIComponent(token('is', 'verified'))}" class="hover:text-foreground">{t("footer.reviewed", { verified: f.verified, pages: f.pages })}</a></li>{/if}
					<li><a href={toRoute("/log")} class="hover:text-foreground">{t("footer.log", { count: f.log })}</a></li>
					{#if f.paths}<li><a href={toPaths()} class="hover:text-foreground">{t("footer.paths")}</a></li>{/if}
					<li><a href={toMaintenance()} class="hover:text-foreground">{t("footer.maintenance")}</a></li>
				</ul>{/if}
			</div>
		</footer>
	</div>
</div>

<BottomNav main={primary} more={[...explore, ...tools]} onpick={pick} />

{#if assistant.api}<AssistantPanel />{/if}
{/key}
