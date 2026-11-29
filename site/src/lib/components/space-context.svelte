<script lang="ts">
	import { account } from "#lib/account.svelte.js";
	import { spaces } from "#lib/spaces.svelte.js";
	import { t } from "#lib/i18n/index.js";

	// What a space of a `cortex serve` of several spaces says outside the header: when it is read-only, why the writing actions are off
	// (the disabled controls point to this note, `#read-only-reason`). Its name and what it holds are in the space switcher and on the home
	// page. Absent on a static site and on a server of one space.
	const here = $derived(spaces.available ? spaces.info : undefined);
	// open or private is a member's knowledge (the detail of the space): read for the current space once it is shown (the home page shows it)
	$effect(() => { if (here && account.me) void spaces.ensure([here.name]); });
</script>

{#if here?.readOnly}
	<div class="border-border/60 border-b">
		<p id="read-only-reason" role="note" class="bg-note-background text-note-foreground">
			<span class="mx-auto block max-w-7xl px-4 py-2 text-sm lg:px-8">{t("spaces.readOnly.reason")} {t("spaces.readOnly.kept")}</span>
		</p>
	</div>
{/if}
