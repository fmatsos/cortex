import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildSiteData } from "./export";
import { publishSiteDb, writeSiteDb } from "./site-db";

/** Wikis and `site.db` files for the tests of the read API (src/site-api.test.ts, src/serve-site-api.test.ts). Not a test file: both import it. */

const FIXTURE = join(import.meta.dir, "../tests/ui/fixture");
export const AT = new Date("2026-11-04T11:00:00Z");

/** A copy of the UI fixture (not its local `.cortex/` of earlier UI runs) with the review notion on. */
export function fixtureWiki(): string {
  const root = mkdtempSync(join(tmpdir(), "cortex-siteapi-"));
  cpSync(FIXTURE, root, { recursive: true, filter: (src) => basename(src) !== ".cortex" });
  writeFileSync(join(root, "cortex.json"), '{ "review": true }');
  return root;
}

/**
 * The fixture plus `n` generated pages, built to make paging and sorting hard: few distinct modification dates (ties), degrees that
 * repeat, pages with no date at all (NULL `modified`), equal titles, tags drawn from a small pool, a mix of statuses, reviewed and unreviewed
 * pages, and a journal citing some of them. Deterministic (no clock, no random).
 */
export function bigWiki(n = 300): string {
  const root = fixtureWiki();
  writeFileSync(join(root, "cortex.json"), '{ "review": true, "drafts": true }'); // without `drafts` a draft page is published as stable
  const kinds = ["Concept", "Entity", "Synthesis"], dirs = ["concepts", "entities", "syntheses"], status = ["stable", "draft", "deprecated"];
  const day = (i: number) => `2026-10-${String(1 + (i % 6)).padStart(2, "0")}T10:00:00+01:00`; // six dates only: many pages share one
  const raw = ["01a1a5c9-5e80-7075-ae13-aab03b0a8697", "01a1a5c9-5e80-7075-ae13-aab03b0a8699"];
  for (const d of dirs) mkdirSync(join(root, "wiki", d), { recursive: true });
  const path = (i: number) => `wiki/${dirs[i % 3]}/p${String(i).padStart(3, "0")}.md`;
  for (let i = 0; i < n; i++) {
    const links = [(i * 7 + 1) % n, (i * 13 + 5) % n, i % 5 === 0 ? 0 : (i * 3 + 2) % n].filter((j) => j !== i).map((j) => `[page ${j}](/${path(j)})`).join(", ");
    const tags = [`t${i % 12}`, ...(i % 3 === 0 ? [`t${(i * 5) % 12}`] : []), ...(i % 17 === 0 ? [`t${i % 12}`] : [])]; // a tag may repeat in one front matter
    const gen = i % 10 < 7 ? `generated: { by: test, at: ${day(i)} }\n` : ""; // 3 pages in 10 have no date
    const ver = i % 4 === 0 ? `verified: { by: human:test, at: ${i % 8 === 0 ? "2026-11-01T10:00:00+01:00" : "2026-09-01T10:00:00+01:00"} }\n` : "";
    const stale = i % 5 === 2 ? "stale_after: 2026-01-15\n" : ""; // an expired page: the upkeep lists it
    const src = i % 9 === 0 ? `sources:\n  - id: s1\n    resource: /raw/2026/11/${raw[i % 2]}/source.md\n    title: "Source ${i % 2 ? "two" : "one"}"\n` : "";
    writeFileSync(join(root, path(i)), [
      "---", `type: ${kinds[i % 3]}`, `title: ${i % 11 === 0 ? "Same title" : `Page ${i} ${["alpha", "beta", "gamma", "delta"][i % 4]}`}`,
      `description: ${i % 13 === 0 ? "" : `About page ${i}.`}`, `tags: [${tags.join(", ")}]`, `status: ${status[i % 3 === 1 ? 1 : i % 29 === 0 ? 2 : 0]}`, gen + ver + stale + src + "---",
      `Page ${i} links to ${links}.${src ? "[^s1]" : ""}`, "", ...(src ? ["## Notes", "", "[^s1]: precision"] : []), "",
    ].join("\n"));
  }
  const log: string[] = [];
  for (let e = 0; e < 150; e++) {
    const k = ["update", "ingest", "lint", "query", "add"][e % 5]!, at = `2026-10-${String(1 + (e % 28)).padStart(2, "0")}`; // a day only: pages cited the same day share their date
    const pages = [path((e * 7) % n), path((e * 11 + 3) % n)];
    log.push(JSON.stringify({ at, kind: k, text: k === "ingest" ? "compiled: 1 page(s) created, 0 updated." : `entry ${e} ${e % 7 === 0 ? "50% of the _wiki_" : "about the wiki"}`, ...(k === "ingest" && { sources: [raw[e % 2]] }), ...(k !== "lint" && { pages }) }));
  }
  writeFileSync(join(root, "wiki/log.jsonl"), [...log, ""].join("\n") + readFileSync(join(FIXTURE, "wiki/log.jsonl"), "utf8")); // the fixture's own entries after the generated ones
  return root;
}

/** `site.db` of the wiki at `root`, written the way the export writes it (temp file, then rename), in a folder of its own. */
export async function siteDbOf(root: string, at = AT): Promise<{ file: string; buildId: string; contentHash: string }> {
  const file = join(mkdtempSync(join(tmpdir(), "cortex-siteapi-db-")), "site.db");
  const w = writeSiteDb(file, { ...(await buildSiteData(root, () => {}, at)), generatedAt: at });
  publishSiteDb(w.tmp, file);
  return { file, buildId: w.buildId, contentHash: w.contentHash };
}
