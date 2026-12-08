import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fold } from "../site/src/lib/fold";
import { iconUse } from "../site/src/lib/icons";
import { buildTerms } from "../site/src/lib/search-engine";
import { type Locale, setLocale, t } from "../site/src/lib/i18n/index";
import { MANIFEST_PLACEHOLDER, type Manifest, manifestPath } from "../site/src/lib/offline";
import type { GraphData, Link, LogEntryData, Note, PageData, SearchIndex, SiteData, SourceRef } from "../site/src/lib/types";
import { openWiki, type Wiki } from "./context";
import { type LogEntry, newestFirst } from "./log";
import { type Page, type RawFm, type Stamp, isoDate, pageId, pageState, pageRoute, sourceContent, toRawSource, toResource } from "./doc";
import { contentOf } from "./config";
import { isReservedPage, LINK_DIRS, linkPrefix, parseDoc, rawPath, related, sha256, slugify, spaceNameOf } from "./lib";
import { collator } from "./text";
import { isUnder } from "./paths";
import { sanitizeHtml } from "./sanitize";
import { paint, warn } from "./style";
import { LIMITS } from "./limits";
import { layoutGraph } from "./graph-layout";
import { maintenance } from "./maintenance";
import { readPaths, sitePaths } from "./reading-paths";
import { publishSiteDb, tmpPathOf, writeSiteDb } from "./site-db";

export const SITE_DIR = join(import.meta.dir, "../site");

/**
 * UI language of the site from `language` in cortex.json: French ("French", "Français", "fr", "fr-CA"…) or English (anything
 * else, unset included). `language` stays free text for the agent schema: "German" writes the wiki in German, the site UI
 * falls back to English.
 */
export const resolveLocale = (language?: string | null): Locale =>
  /^(fr(-[a-z]+)?|french|fran[cç]ais)$/i.test((language ?? "").trim()) ? "fr" : "en";

const CONTENT_LANGS: Record<string, string> = {
  english: "en", french: "fr", "français": "fr", francais: "fr", german: "de", deutsch: "de", spanish: "es", "español": "es", espanol: "es",
  italian: "it", italiano: "it", portuguese: "pt", "português": "pt", portugues: "pt", dutch: "nl", nederlands: "nl",
};
/**
 * Language of the wiki's own text (BCP 47, for the `lang` attribute of the content zones), from `language` in cortex.json: a known
 * language name or a tag (`German`, `pt-BR`), otherwise the UI locale (what `resolveLocale` gives, the default). Unlike the UI
 * language it is never changed by the visitor, so assistive technology keeps reading the prose in its own language.
 */
export const resolveContentLang = (language?: string | null): string => {
  const v = (language ?? "").trim().toLowerCase();
  return CONTENT_LANGS[v] ?? (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(v) ? v : resolveLocale(language));
};

const stamp = (x: Stamp | null | undefined) => (x?.at ? { by: String(x.by ?? ""), at: isoDate(x.at)! } : undefined);

/** Relative link from one route to another (both « a/b/ »): the site works under any prefix. */
function rel(from: string, to: string): string {
  const a = from.split("/").filter(Boolean), b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const up = "../".repeat(a.length - i);
  return (up + b.slice(i).map((s) => `${s}/`).join("")) || "./";
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
/** Markdown → sanitized HTML (whitelist, see sanitize.ts): the site injects it with `{@html}`, so nothing else comes out. */
export const md = (s: string) => sanitizeHtml(Bun.markdown.html(s, { tagFilter: true, headings: { ids: true }, autolinks: true }));
/** List sort: French alphabetical order of the visible titles, not path order. */
export const byTitle = (a: { title: string; id?: string }, b: { title: string; id?: string }) => collator.compare(a.title, b.title) || collator.compare(a.id ?? "", b.id ?? "");
const inline = (s: string) => md(s).trim().replace(/^<p>([\s\S]*)<\/p>$/, "$1");
export const plain = (html: string) => unesc(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/**
 * A partial-content warning (paywall, preview) is written in the note callout, on a `⚠️ …` line.
 * Recognized here for the `partial` metadata; other warnings do not count.
 */
export const isPartialWarning = (text: string) => /\b(?:partiel(?:le)?s?|partial(?:ly)?|paywall|aper[cç]u public|public preview|tronqu[eé]e?s?|truncated)\b/i.test(text);

/** In a callout body: the line starting with ⚠️ (and those following it in the paragraph) comes out. */
function splitWarnings(inner: string): { body: string; warnings: string[] } {
  const warnings: string[] = [];
  const body = inner.replace(/<p>([\s\S]*?)<\/p>/g, (all, text: string) => {
    const lines = text.split("\n"), at = lines.findIndex((l) => /^\s*⚠️?/.test(l));
    if (at < 0) return all;
    warnings.push(lines.slice(at).join("\n").replace(/^\s*⚠️?\s*/, "").trim());
    const keep = lines.slice(0, at).join("\n").trim();
    return keep ? `<p>${keep}</p>` : "";
  });
  return { body: warnings.length ? body.replace(/\n\s*\n/g, "\n") : body, warnings };
}
/** Generated chrome, added after sanitizing (author content cannot write `svg`): a reference to the sprite's symbol. */
const calloutIcon = (name: "note" | "warning") => iconUse(name, { class: "callout-icon" });
/** The callout title paragraph, its icon first. */
const calloutTitle = (cls: string, icon: "note" | "warning", title: string) => `<p class="${cls}">${calloutIcon(icon)}${title}</p>`;
const warningAside = (title: string, inner: string) => `<aside class="callout-warning" role="note">${calloutTitle("callout-warning-title", "warning", title)}${inner}</aside>`;
/** A callout title paragraph with its icon, to strip the title from the text (indexed text, warning excerpts). */
const CALLOUT_ICON = '(?:<svg class="callout-icon"[^>]*><use [^>]*/></svg>)?';

/**
 * Callouts: the Obsidian callout syntax `> [!note] Title` (optional title), rendered by Bun as a plain
 * quote, becomes an `<aside class="personal-note">`; `> [!warning] Title` (or caution, attention) an
 * `<aside class="callout-warning">`. In a note, a `⚠️ …` line leaves the callout to form, right after it, a separate
 * warning callout. Titles are in a `<p …-title>`, outside the indexed text.
 */
export const noteCallouts = (html: string) =>
  html.replace(/<blockquote>\s*<p>\[!(note|warning|caution|attention)\][ \t]*([^\n<]*)(\n|<\/p>\s*)([\s\S]*?)<\/blockquote>/gi, (_, kind: string, title: string, sep: string, rest: string) => {
    const inner = (sep === "\n" ? "<p>" : "") + rest, heading = title.trim();
    if (kind.toLowerCase() !== "note") return warningAside(title.trim() || t("callout.warning"), inner.replace(/^<p>\s*⚠️?\s*/, "<p>"));
    const { body, warnings } = splitWarnings(inner);
    return `<aside class="personal-note" role="note">${calloutTitle("personal-note-title", "note", heading || t("callout.note"))}${body}</aside>` +
      (warnings.length ? warningAside(t("callout.warning"), warnings.map((w) => `<p>${w}</p>`).join("")) : "");
  });

/**
 * Stable heading anchors: the heading text without accents (Bun's slug strips them: « Détail » → « dtail »),
 * suffixed -1, -2… on duplicates. A slug that would look like a UI id (`fn-`, `fnref-`, `src-`, `h-`,
 * `contenu-principal`) is prefixed with `t-`.
 */
export function anchors(html: string): string {
  const seen = new Map<string, number>();
  return html.replace(/<h([1-6])(?: id="[^"]*")?>([\s\S]*?)<\/h\1>/g, (_, l: string, inner: string) => {
    let slug = fold(plain(inner)).replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "section";
    if (/^(fn|fnref|src|h)-|^main-content$/.test(slug)) slug = `t-${slug}`;
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    return `<h${l} id="${n ? `${slug}-${n}` : slug}">${inner}</h${l}>`;
  });
}

/**
 * Tables: each is wrapped in a `.table-wrap` container, the scrolling region (horizontally, and vertically
 * for a tall table). `tabindex="0"` makes it reachable and scrollable by keyboard, `role="region"` and `aria-label` name it
 * by the preceding heading. Added after sanitizing: author content can write neither these attributes nor this class.
 */
export function wrapTables(html: string): string {
  const total = (html.match(/<table[\s>]/g) ?? []).length;
  if (!total) return html;
  let n = 0, heading = "";
  return html.replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>|<table[\s>][\s\S]*?<\/table>/g, (m, h?: string) => {
    if (h !== undefined) { heading = plain(h); return m; }
    n++;
    const name = `Tableau${total > 1 ? ` ${n} sur ${total}` : ""}${heading ? ` : ${heading}` : ""}`;
    return `<div class="table-wrap" role="region" tabindex="0" aria-label="${esc(name)}">${m}</div>`;
  });
}

/** The `<a href="/wiki/…">` / `/raw/…` links of rendered HTML (same prefix as the Markdown scan, see `linkPrefix`). */
const HTML_LINK = new RegExp(`<a href="(${linkPrefix(...LINK_DIRS)}[^"]*)"[^>]*>([\\s\\S]*?)<\\/a>`, "g");

/** Fenced code block (``` or ~~~), up to its closing fence or the end of the text. */
const FENCE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;
/** Inline code span: a backtick run, a body without blank line, the same run again. */
const INLINE_CODE = /(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])+?(?<!`)\1(?!`)/g;

/**
 * Markdown body → HTML. `/wiki/x.md` links rewritten as relative links (a link to a missing page becomes a
 * `<span class="missing-link">`, never a 404; a link to `raw/` is not published); `[^id]` footnotes numbered.
 */
export function render(body: string, from: string, pages: Set<string>) {
  // code is set aside first: footnote definitions and markers are rewritten outside code only, then the code is put back untouched
  const code: string[] = [];
  const stash = (m: string) => `\u0000${code.push(m) - 1}\u0000`;
  const restore = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => code[+i]);
  const defs = new Map<string, string>();
  const text = body.replace(FENCE, stash).replace(INLINE_CODE, stash)
    .replace(/^\[\^([\w-]+)\]:[ \t]*(.*(?:\n[ \t]+\S.*)*)$/gm, (_, k, v) => (defs.set(k, v.replace(/\n[ \t]+/g, " ").trim()), ""));
  const order: string[] = [], seen = new Map<string, number>();
  const withRefs = restore(text.replace(/\[\^([\w-]+)\](?!:)/g, (_, k) => {
    if (!order.includes(k)) order.push(k);
    const n = order.indexOf(k) + 1, c = (seen.set(k, (seen.get(k) ?? 0) + 1), seen.get(k));
    return `<sup class="fn-ref"><a href="#fn-${k}" id="fnref-${k}-${c}" aria-label="${t("cite.note", { n })}">${n}</a></sup>`;
  }));
  // wiki links of the body and of the footnote texts alike: a `/wiki/x.md` left as is would be crawled as a page route
  const links = (h: string) => h.replace(HTML_LINK, (_, href: string, label: string) => {
    const [path, frag = ""] = href.split("#");
    const page = path.replace(/^\//, "");
    if (page === "wiki/index.md" || page === "wiki/log.md") return `<a href="${rel(from, page === "wiki/log.md" ? "log/" : "")}${frag && `#${frag}`}">${label}</a>`; // navigation pages of the site
    if (!pages.has(page)) return `<span class="missing-link" title="${page.startsWith("raw/") ? t("export.rawUnpublished") : t("export.pageToWrite")}">${label}</span>`;
    return `<a href="${rel(from, pageRoute(page))}${frag && `#${frag}`}">${label}</a>`;
  });
  const html = wrapTables(links(anchors(noteCallouts(md(withRefs)))));
  const notes: Note[] = order.map((k, i) => ({
    n: i + 1, id: k, refs: seen.get(k) ?? 1, // refs: number of occurrences in the text (one ↩ back-link per occurrence)
    html: defs.has(k) ? links(inline(restore(defs.get(k)!))) : "",
  }));
  const toc = [...html.matchAll(/<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g)].map((m) => ({ level: +m[1] as 2 | 3, id: m[2], text: plain(m[3]) }));
  const warnings = [...html.matchAll(/<aside class="callout-warning"[^>]*>([\s\S]*?)<\/aside>/g)].map((m) => plain(m[1].replace(new RegExp(`<p class="callout-warning-title">${CALLOUT_ICON}[^<]*</p>`), "")));
  return { html, notes, toc, warnings };
}

/**
 * Reads the frontmatter of raw sources (read-only, confined to raw/). Only `url`, `partial` and `content` (note or resource) come out of it, never
 * the body. Each source is read and parsed at most once per reader: a reader lives for one export (REL-10).
 */
function rawReader(root: string) {
  const cache = new Map<string, RawFm | undefined>();
  const fm = (resource: string): RawFm | undefined => {
    if (cache.has(resource)) return cache.get(resource);
    const f = join(root, resource);
    const v = existsSync(f) && isUnder(root, "raw", f) ? toRawSource(parseDoc(f, readFileSync(f, "utf8"))).fm : undefined;
    cache.set(resource, v);
    return v;
  };
  return {
    /** Original URL of a source. Nothing else from raw/ is read or published. */
    originUrl(resource: string): string | undefined {
      const u = fm(resource)?.url;
      return /^https?:\/\//.test(String(u)) ? String(u) : undefined;
    },
    /** Whether the source is a note (`content: note`; a source with no `content` is a resource). */
    isNote(resource: string): boolean {
      const f = fm(resource);
      return !!f && sourceContent(f) === "note";
    },
    /** Partial extraction (`partial:` in the raw frontmatter, written by `cortex add` on a paywall). */
    partial(resource: string): boolean {
      const p = fm(resource)?.partial;
      return p != null && p !== false && String(p).trim() !== "" && !/^(false|no|non|0)$/i.test(String(p).trim());
    },
  };
}
type RawReader = ReturnType<typeof rawReader>;

/**
 * Page Markdown as it is in the wiki (frontmatter included), for the "Copy the Markdown" button.
 * raw/ is not published: each `/raw/…` path becomes the source's original URL, or disappears if it has none.
 */
function pageMarkdown(root: string, path: string, raw: RawReader): string {
  return readFileSync(join(root, path), "utf8")
    .replace(/\[([^\]]*)\]\((\/raw\/[^)\s]+)\)/g, (_, label: string, p: string) => { const u = raw.originUrl(p); return u ? `[${label}](${u})` : label; })
    .replace(/\/raw\/[^\s)"'\]]+/g, (p) => raw.originUrl(p) ?? `(${t("export.rawUnpublished")})`);
}

/**
 * Counts of the automatic compile entry (`compiled: N page(s) created, M updated.`, written by src/agent.ts): only that exact
 * text is read, any other text (typed by hand, older formats) gives `null` rather than a guessed figure.
 */
export function compileCounts(text: string): { created: number; updated: number } | null {
  const m = /^compiled: (\d+) page\(s\) created, (\d+) updated\.$/.exec(text);
  return m ? { created: +m[1]!, updated: +m[2]! } : null;
}

/**
 * Journal: wiki/log.jsonl as structured entries (most recent first). The text is rendered as inline HTML; the cited
 * pages become links (missing page: ignored), the sources the wiki Source page that cites them (raw/ is not published).
 */
function renderLog(root: string, entries: LogEntry[], paths: Set<string>, byPath: Map<string, Page>, sourcePage: Map<string, Page>, link: (d: Page) => Link): LogEntryData[] {
  return newestFirst(entries).map((e) => {
    const sources = (e.sources ?? []).map((id) => {
      const raw = rawPath(root, id), page = raw && sourcePage.get(toResource(raw));
      return { id, ...(page && { page: link(page) }) };
    });
    let html = inline(render(e.text, "log/", paths).html);
    // a raw id cited in the text becomes a link to its Source page
    for (const s of sources) if (s.page) html = html.replaceAll(`<code>${s.id}</code>`, `<a href="${rel("log/", pageRoute(`wiki/${s.page.id}.md`))}"><code>${s.id}</code></a>`);
    const pages = (e.pages ?? []).filter((p) => byPath.has(p)).map((p) => link(byPath.get(p)!));
    return {
      at: e.at, kind: e.kind, html, pages,
      // free text of the kinds with no structured summary, as plain text (home page brief); add and ingest are told by their sources and counts
      ...(e.kind !== "add" && e.kind !== "ingest" && { text: unesc(html.replace(/<[^>]+>/g, "")).trim() }), // inline html: dropping the tags keeps the spacing of the sentence
      counts: e.kind === "ingest" ? compileCounts(e.text) : null,
      sourceRefs: sources, // every source of the entry, including those the text already names (`sources` below is for the log page)
      sources: sources.filter((s) => !e.text.includes(`\`${s.id}\``)), // an id already named in the text is not repeated under the entry
      // everything the entry displays, folded like the search (no accents, lowercase): the browser only has to fold the query
      search: fold([e.kind, plain(html), ...pages.map((p) => p.title), ...sources.map((s) => `${s.id} ${s.page?.title ?? ""}`)].join(" ")),
    };
  });
}

/**
 * Directed graph links. `directed`: « source\ttarget » (source = page containing the link). A reciprocal pair
 * (a → b and b → a) gives a single `mutual: true` link, oriented from the smaller id to the larger (stable order).
 */
export function graphLinks(directed: Set<string>): GraphData["links"] {
  const out: GraphData["links"] = [];
  for (const e of [...directed].sort()) {
    const [source, target] = e.split("\t");
    if (!directed.has(`${target}\t${source}`)) out.push({ source, target });
    else if (source < target) out.push({ source, target, mutual: true });
  }
  return out;
}

/** The export date: SOURCE_DATE_EPOCH if provided (reproducible export), otherwise the clock. */
const exportNow = () => (process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : new Date());

export async function buildSiteDataCtx(w: Wiki, say: (m: string) => void = warn, now = exportNow()) {
  const root = w.root;
  // UI language of the site; the texts the export writes into the pages (callout titles, missing links…) follow it too
  const cfg = await w.config().catch(() => ({} as Awaited<ReturnType<Wiki["config"]>>));
  const locale = resolveLocale(cfg.language), contentLang = resolveContentLang(cfg.language);
  // optional notions (cortex.json): off, their data does not reach the site
  const features = { review: !!cfg.review, drafts: !!cfg.drafts };
  const content = [...contentOf(cfg, spaceNameOf(root))]; // what the space holds: the prerendered home is already the right one
  setLocale(locale);
  const all = await w.pages();
  for (const e of w.errors.pages) say(`page skipped, invalid frontmatter: ${e.path} (${e.msg})`);
  const docs = all.filter((d) => !isReservedPage(d.path)).sort((a, b) => a.path.localeCompare(b.path));
  const paths = new Set<string>(docs.map((d) => d.path));
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const link = (d: Page): Link => ({ id: pageId(d.path), title: String(d.fm.title ?? pageId(d.path)), type: String(d.fm.type ?? "") });

  // directed edges: Markdown links between existing wiki pages (source = page containing the link, target = cited page)
  const graph0 = await w.linkGraph(), directed = new Set<string>();
  for (const [from, targets] of graph0.links) for (const t of targets) directed.add(`${pageId(from)}\t${pageId(t)}`);
  const edges = graphLinks(directed);
  const resourcePage = new Map<string, Page>(); // raw resource → wiki Source page that cites it (the last one, if several do)
  for (const [res, ps] of await w.citations()) resourcePage.set(res, ps[ps.length - 1]);
  const raw = rawReader(root);

  const pages: PageData[] = docs.map((d) => {
    const { fm } = d;
    const r = render(d.body, pageRoute(d.path), paths);
    const sources: SourceRef[] = (fm.sources ?? []).map((s) => {
      const page = s.resource ? resourcePage.get(s.resource) : undefined;
      return {
        id: String(s.id), title: String(s.title ?? s.id), url: s.resource ? raw.originUrl(String(s.resource)) : undefined,
        ...(page && page !== d && { page: link(page) }),
        ...(s.resource && raw.partial(String(s.resource)) && { partial: true }),
        ...(s.resource && raw.isNote(String(s.resource)) && { note: true as const }),
      };
    });
    const fromNotes = sources.length > 0 && sources.every((x) => x.note); // every raw source it cites is a note: the page comes from the space's notes
    // partial source: `partial:` extraction of a cited raw source (Source page only: a concept citing a
    // partial source is not itself partial), or partial-content warning callout in the body
    const partial = (fm.type === "Source" && (fm.sources ?? []).some((s) => s.resource && raw.partial(s.resource))) || r.warnings.some(isPartialWarning);
    return {
      id: pageId(d.path), type: String(fm.type ?? ""), title: String(fm.title ?? pageId(d.path)),
      description: String(fm.description ?? ""), tags: (fm.tags ?? []).map(String),
      status: features.drafts || (fm.status ?? "draft") !== "draft" ? String(fm.status ?? "draft") : "stable",
      verified: features.review ? stamp(fm.verified) : undefined, generated: stamp(fm.generated),
      stale_after: isoDate(fm.stale_after), needsReview: features.review && pageState(fm).needsReview, partial,
      ...(fromNotes && { fromNotes: true as const }),
      html: r.html, md: pageMarkdown(root, d.path, raw), sources, notes: r.notes, toc: r.toc,
      backlinks: [...(graph0.backlinks.get(d.path) ?? [])].map((p) => link(byPath.get(p)!)).sort(byTitle),
      related: related(docs, d.path, graph0).slice(0, LIMITS.relatedPages).map((x) => ({ ...link(byPath.get(x.path)!), reasons: x.reasons.map((r) => (r.kind === "source" ? { kind: r.kind } : r)) /* raw/ paths are never published */ })),
    };
  });

  pages.sort(byTitle); // title in French collation (each collection's ids follow), not the path

  const tagMap = new Map<string, string[]>();
  for (const p of pages) for (const t of p.tags) tagMap.set(t, [...(tagMap.get(t) ?? []), p.id]);
  const tags = [...tagMap].map(([tag, ids]) => ({ tag, slug: slugify(tag), ids })).sort((a, b) => b.ids.length - a.ids.length || collator.compare(a.tag, b.tag));

  const degree = new Map<string, number>();
  for (const e of edges) for (const n of [e.source, e.target]) degree.set(n, (degree.get(n) ?? 0) + 1);
  const graph = layoutGraph({
    nodes: pages.map((p) => ({ id: p.id, title: p.title, description: p.description, type: p.type, tags: p.tags, degree: degree.get(p.id) ?? 0 })),
    links: edges,
  });

  const data: SiteData = { locale, contentLang, features, content, pages, tags, log: renderLog(root, w.journal().entries, paths, byPath, resourcePage, link) };

  // reading paths (<root>/paths/*.md) and the maintenance summary: files of their own, not part of the pages' data
  const readPathsOf = await readPaths(root);
  for (const e of readPathsOf.errors) say(`reading path skipped, invalid frontmatter: ${e.path} (${e.msg})`);
  const readingPaths = sitePaths(readPathsOf.paths, (p) => { const d = byPath.get(p); return d && { title: String(d.fm.title ?? pageId(p)), type: String(d.fm.type ?? ""), description: String(d.fm.description ?? "") }; },
    { inline: (m, from) => inline(render(m, from, paths).html), block: (m, from) => render(m, from, paths).html, plain: (h) => unesc(h.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() }, say);
  const upkeep = maintenance({ pages: docs, raws: await w.raws(), exists: (p) => existsSync(join(root, p)), review: features.review, now });
  return { data, graph, search: buildSearch(pages), paths: readingPaths, maintenance: upkeep };
}

export const buildSiteData = (root: string, say: (m: string) => void = warn, now?: Date) => buildSiteDataCtx(openWiki(root), say, now);

/** Precomputed search index: inverted index over the full content (folded word → pages) + autocomplete vocabulary. */
function buildSearch(pages: PageData[]): SearchIndex {
  const TITLE = new RegExp(`<p class="(?:personal-note|callout-warning)-title">${CALLOUT_ICON}([^<]*)</p>`, "g");
  // One tag strip per page: the callout titles leave the indexed text but still feed the autocomplete vocabulary.
  const titles: string[] = [];
  const docs = pages.map((p) => {
    const t: string[] = [];
    const text = plain(p.html.replace(TITLE, (_, title: string) => (t.push(title), "")));
    titles.push(plain(t.join(" ")));
    return { id: p.id, title: p.title, description: p.description, type: p.type, tags: p.tags, status: p.status, verified: !!p.verified, needsReview: p.needsReview, partial: p.partial, text };
  });
  const terms = buildTerms(docs);

  const freq = new Map<string, number>(), keep = new Set<string>();
  const foldedWords = (s: string) => fold(s).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  pages.forEach((p, i) => {
    for (const w of foldedWords(`${p.title} ${p.tags.join(" ")}`)) keep.add(w);
    for (const w of foldedWords(`${p.title} ${p.description} ${p.tags.join(" ")} ${docs[i].text} ${titles[i]}`)) freq.set(w, (freq.get(w) ?? 0) + 1);
  });
  const vocab = [...freq].filter(([w, n]) => keep.has(w) || (w.length >= 4 && n >= 2))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([w]) => w);
  return { docs, terms, vocab };
}

/**
 * Refuses an output folder that the build would wrongly empty: the root, the wiki, raw/, the CLI, HOME,
 * their parents, and any non-empty folder that does not look like a previous export (no `_app/`).
 */
export function checkOut(root: string, out: string) {
  const o = resolve(out), keep = [root, join(root, "wiki"), join(root, "raw"), dirname(SITE_DIR), homedir(), "/"].map((p) => resolve(p));
  if (keep.some((p) => p === o || p.startsWith(o + sep))) throw new Error(`--out ${o}: refused, this folder is emptied at each export and contains (or is) a folder to keep.`);
  // Children of these folders are refused too: the build would write into them (raw/ is immutable, wiki/ is the agent's space).
  const inside = ["raw", "wiki", "inbox", ".git"].map((d) => resolve(root, d));
  if (inside.some((p) => p === o || o.startsWith(p + sep))) throw new Error(`--out ${o}: refused, this folder is inside raw/, wiki/, inbox/ or .git/, which the export must not touch.`);
  if (existsSync(o) && readdirSync(o).length && !existsSync(join(o, "_app"))) throw new Error(`--out ${o}: refused, this folder is not empty and does not look like a previous export (no _app/).`);
}

/**
 * Frontend fingerprint: site sources (src/), static assets (static/: favicon, icons, licenses), the design tokens
 * (design/tokens.json), Vite config, manifests and dependency lockfile. It is
 * the fingerprint of the build inputs, not of the files it produces: the version is embedded in the client bundle
 * (`$app/env`), so the hashed name of Vite's assets depends on it (circular fingerprint). Any change to the CSS, a
 * component or a dependency changes the produced assets, and this fingerprint with them.
 */
export function frontendFingerprint(siteDir = SITE_DIR): string {
  const tree = (d: string) => existsSync(join(siteDir, d)) ? (readdirSync(join(siteDir, d), { recursive: true }) as string[]).map((f) => join(d, f)) : [];
  const files = [...tree("src"), ...tree("static")]
    .concat(join("..", "design", "tokens.json"), "vite.config.ts", "package.json", join("..", "package.json"), join("..", "bun.lock"))
    .filter((f) => existsSync(join(siteDir, f)) && statSync(join(siteDir, f)).isFile()).sort();
  const h = new Bun.CryptoHasher("sha256");
  for (const f of files) h.update(`${f}\0`).update(readFileSync(join(siteDir, f))).update("\0");
  return h.digest("hex");
}

/**
 * How the site gets its data (docs/SITE-API.md): `static` prerenders every page with a mirror of the API next to it (a static host serves it all);
 * `api` leaves the converted routes unprerendered, the browser reads the live `/api/site` of `cortex serve` (`cortex export --data api`).
 * Part of the build inputs (the `version` below), passed to the build through its variables, never through the shell's environment.
 */
export type SiteMode = "static" | "api";

export async function exportSite(root: string, out: string, say: (m: string) => void = console.log, mode: SiteMode = "static") {
  checkOut(root, out);
  const t0 = performance.now();
  const at = exportNow(); // export date and time (SOURCE_DATE_EPOCH if provided, for a reproducible export): outside the site version
  const dataDir = join(root, ".cortex/site-data");
  const { data, graph, search, paths, maintenance: upkeep } = await buildSiteDataCtx(openWiki(root), say, at);
  mkdirSync(dataDir, { recursive: true });
  const size = async (name: string, v: unknown) => { const s = JSON.stringify(v); await Bun.write(join(dataDir, name), s); return s.length; };
  await size("data.json", data);
  await size("graph.json", graph);
  const idxBytes = await size("search-index.json", search);
  await size("paths.json", paths);
  await size("maintenance.json", upkeep);
  await Bun.write(join(dataDir, "build.json"), JSON.stringify({ generatedAt: at.toISOString(), links: graph.links.length }));
  say(`${data.pages.length} pages, ${graph.links.length} links, search index ${(idxBytes / 1024).toFixed(0)} KB`);
  // site.db (docs/SITE-API.md): written beside its place, renamed onto it once the build and the service worker stamp succeeded, so a failed export keeps the previous one
  const siteDb = join(root, ".cortex/site.db"), siteDbTmp = tmpPathOf(siteDb);

  // Vite and SvelteKit are only loaded here: the other commands stay as fast
  // version = fingerprint of the frontend (code, assets, language and options compiled into it), NOT of the data: it is written into every
  // page and into the hashed resources, so a data-dependent one would change every file at every export and leave no file in common
  // with the previous site. What the data changes is told, file by file, by the offline manifest (see `stampServiceWorker`).
  const version = sha256(frontendFingerprint() + data.locale + data.contentLang + JSON.stringify(data.features) + mode).slice(0, 12);
  const vars = { CORTEX_SITE_DATA: dataDir, CORTEX_SITE_OUT: resolve(out), CORTEX_SITE_LANG: data.locale, CORTEX_SITE_CONTENT_LANG: data.contentLang, CORTEX_SITE_FEATURES: JSON.stringify(data.features), CORTEX_SITE_VERSION: version, CORTEX_SITE_DB: siteDbTmp, CORTEX_SITE_MODE: mode };
  // The build is process-global (env, cwd, console) and shares site/.svelte-kit: one at a time per machine.
  const unlock = lockBuild();
  // The build reads these from the environment (SvelteKit's forked workers reload vite.config.ts): set for the build only, then restored.
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const cwd = process.cwd(), log = console.log;
  Object.assign(process.env, vars);
  console.log = () => {}; // SvelteKit and the adapter are chatty (« npm run preview »…); errors go through console.error
  try {
    for (const f of readdirSync(dirname(siteDb))) if (f.startsWith("site.db.tmp-")) rmSync(join(dirname(siteDb), f), { force: true }); // an export killed before its catch ran (the build lock is ours)
    writeSiteDb(siteDb, { data, graph, paths, maintenance: upkeep, search, generatedAt: at, space: spaceNameOf(root) }); // at tmpPathOf(siteDb), which the build is given
    const { createBuilder } = await import("vite");
    rmSync(join(SITE_DIR, ".svelte-kit"), { recursive: true, force: true }); // no stale pieces from a previous export
    process.chdir(SITE_DIR); // SvelteKit resolves src/ and .svelte-kit from the current folder
    // build() only builds one environment: SvelteKit orchestrates client, server, prerender and adapter via buildApp
    await (await createBuilder({ root: SITE_DIR, logLevel: "warn" })).buildApp();
  } catch (e) {
    const m = (e as Error).message;
    rmSync(siteDbTmp, { force: true });
    if (/native binding/i.test(m)) throw new Error(`Vite native binding not found for ${process.platform}-${process.arch}: reinstall with "bun install --omit optional" in the Cortex folder (see DESIGN §9).`);
    throw e;
  } finally {
    process.chdir(cwd); console.log = log;
    for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    unlock();
  }
  // an api build prerenders nothing at `/`: the shell (404.html, the same document) is also its index.html, which `serve` needs to take the build for complete
  if (mode === "api") copyFileSync(join(resolve(out), "404.html"), join(resolve(out), "index.html"));
  try { stampServiceWorker(resolve(out), version); publishSiteDb(siteDbTmp, siteDb); } catch (e) { rmSync(siteDbTmp, { force: true }); throw e; }
  say(`${paint.ok("✓")} Site written to ${resolve(out)} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
}

/**
 * Offline manifest of a built site: for each file that the service worker can cache and that is not named by its content
 * (everything but `_app/immutable/` and the service worker itself), a short fingerprint of its content, by manifest path (see
 * `manifestPath`). `id` fingerprints the whole, with the frontend `version`: it names the service worker's caches.
 */
export function buildManifest(out: string, version: string): Manifest {
  const files: Record<string, string> = {};
  for (const file of (readdirSync(out, { recursive: true }) as string[]).map((f) => f.split(sep).join("/")).sort()) {
    if (file === "service-worker.js" || file.startsWith("_app/immutable/") || !statSync(join(out, file)).isFile()) continue;
    files[manifestPath(file)] = sha256(readFileSync(join(out, file))).slice(0, 12);
  }
  return { id: sha256(version + JSON.stringify(files)).slice(0, 12), files };
}

/**
 * Writes the manifest into the built `service-worker.js` (the placeholder of its source), so that the browser sees a new
 * service worker exactly when a cacheable file changed (it compares the script, not the files it fetches) and that the new
 * one knows, file by file, what the previous one already holds. The hashes only exist once the site is prerendered, hence
 * after the build rather than through a Vite `define`. Refuses a build where the placeholder is not found exactly once
 * (renamed, minified differently): the offline mode would silently download everything again.
 */
export function stampServiceWorker(out: string, version: string) {
  const file = join(out, "service-worker.js");
  const source = readFileSync(file, "utf8");
  const placeholder = new RegExp(`["'\`]${MANIFEST_PLACEHOLDER}["'\`]`, "g");
  if ((source.match(placeholder) ?? []).length !== 1) throw new Error(`${file}: the manifest placeholder ${MANIFEST_PLACEHOLDER} must appear exactly once (service-worker.ts).`);
  // a JS string literal holding the JSON (`parseManifest` reads it back); the replacer function keeps `$` patterns literal
  writeFileSync(file, source.replace(placeholder, () => JSON.stringify(JSON.stringify(buildManifest(out, version)))));
}

/**
 * Lock file next to the build folder (`flag: "wx"`, holds the pid). The server bundle imports `@sveltejs/kit`, so
 * SvelteKit's output cannot leave the install tree (kit.outDir elsewhere fails to resolve it): the lock serializes
 * exports instead. A lock left by a dead process is taken over.
 */
function lockBuild(): () => void {
  const file = join(SITE_DIR, ".export.lock");
  for (let attempt = 0; ; attempt++) {
    try { writeFileSync(file, String(process.pid), { flag: "wx" }); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(readFileSync(file, "utf8"));
      const alive = !(pid > 0) || (() => { try { return process.kill(pid, 0), true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; } })();
      if (alive || attempt) throw new Error("an export is already running (lock: site/.export.lock).");
      rmSync(file, { force: true });
    }
  }
  return () => rmSync(file, { force: true });
}
