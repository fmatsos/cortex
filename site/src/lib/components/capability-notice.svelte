<script lang="ts">
	import type { Snippet } from "svelte";
	import StatePanel from "#lib/components/ui/state-panel/state-panel.svelte";
	import type { IconName } from "#lib/icons.js";
	import { t } from "#lib/i18n/index.js";

	// What the visitor cannot do here, and why, in one voice: not signed in, a space that is read-only, a static copy with no server behind it,
	// a space the account is not a member of. The four are different situations with different ways out, so each kind has its own wording and its own
	// icon; a page that knows more says it (`title` and the text in `children` replace the default wording, `action` is the way out: sign in, go back).
	// Not an error: nothing is announced (no alert) unless the page asks for a `role` (a notice that replaces what the visitor was waiting for).
	let { kind, space, title, role, children, action }: {
		kind: "signed-out" | "read-only" | "no-server" | "not-member";
		space?: string; title?: string; role?: "alert" | "status" | "group" | "note"; children?: Snippet; action?: Snippet;
	} = $props();
	const icon = $derived<IconName>({ "signed-out": "sign-in", "read-only": "warning", "no-server": "offline", "not-member": "account" }[kind] as IconName);
	const heading = $derived(title ?? (kind === "read-only" && space ? t("capability.readOnly.titleSpace", { space }) : t(`capability.${kind}.title`)));
</script>

<StatePanel {icon} {role} title={heading} actions={action} data-capability={kind}>
	{#if children}{@render children()}{:else}{kind === "not-member" && space ? t("capability.not-member.textSpace", { space }) : t(`capability.${kind}.text`)}{/if}
</StatePanel>
