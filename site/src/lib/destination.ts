import type { Content, SpaceRow } from "./spaces.svelte";

/**
 * Where an addition can go. A space takes a kind of source when it is not read-only and its content leaves that kind out only when it says so (nothing
 * known: the server decides, and refuses with its reason). Pure: the Add page passes the listing of `GET /api/spaces`.
 */
export const takes = (row: Pick<SpaceRow, "readOnly" | "content"> | undefined, kind: Content): boolean => !!row && !row.readOnly && (!row.content.length || row.content.includes(kind));

/** The spaces that take this kind, in the listing's order. */
export const compatible = (rows: SpaceRow[], kind: Content): SpaceRow[] => rows.filter((r) => takes(r, kind));

/** The destination an addition starts with: the space of the page when it takes the kind, else the first that does ("" when none, or when the site has no spaces). */
export const startDestination = (rows: SpaceRow[], kind: Content, current: string): string => (rows.some((r) => r.name === current && takes(r, kind)) ? current : (compatible(rows, kind)[0]?.name ?? ""));
