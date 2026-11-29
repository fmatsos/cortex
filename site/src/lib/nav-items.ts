import type { IconName } from "#lib/icons.js";

/**
 * One destination of the main navigation (the bottom bar of a phone, the rail of a wider screen, the "More" sheet).
 * `label` and `rail` are i18n keys (the components translate them at render, so a language change relabels live): `rail` is the
 * wider wording the rail uses when it differs ("Explore links" for the graph). `search` marks the search destination, which on a page
 * that has its own large field only focuses that field.
 */
export type NavItem = { href: string; icon: IconName; label: string; rail?: string; here: boolean; search?: boolean };
