import { fold } from "../fold.js";
import type { LogEntryData } from "../types.js";

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/**
 * The `search` text of a log entry, which the API leaves out (it is in `site.db`, but twice the size of the entry's text for nothing the app reads): what the page
 * filters on and what its permalinks (`withIds`) hash. The same text `renderLog` of src/export.ts writes: tested equal to `data.json` (src/site-mirror.test.ts).
 */
export const logSearch = (e: Omit<LogEntryData, "search">): string =>
	fold([e.kind, unesc(e.html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(), ...e.pages.map((p) => p.title), ...e.sourceRefs.map((s) => `${s.id} ${s.page?.title ?? ""}`)].join(" "));
