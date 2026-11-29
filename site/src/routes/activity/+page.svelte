<script lang="ts">
	import { onMount } from "svelte";
	import { goto } from "$app/navigation";
	import { toRoute } from "#lib/links.js";
	import { t } from "#lib/i18n/index.js";

	// "Activity" is not a page of its own: its views are what's new, the log, the topics and the review. This address (what the navigation's
	// "Activity" stands for) sends to the first, in place of itself in the history.
	onMount(() => { void goto(toRoute("/changes"), { replaceState: true }); });
</script>

<svelte:head><title>{t("nav.activity")} · Cortex</title><meta name="robots" content="noindex" /></svelte:head>

<p class="text-muted-foreground" role="status"><a href={toRoute("/changes")} class="text-link underline underline-offset-4">{t("activity.redirect")}</a></p>
