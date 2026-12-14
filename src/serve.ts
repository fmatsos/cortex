import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Server, Subprocess } from "bun";
import { openWiki } from "./context";
import { answerSegments, blockRegistry, draftMarkdown } from "./answer-blocks";
import { md } from "./export";
import { EXTRA_TOOLS, type Stream } from "./backends/backend";
import { pageId } from "./doc";
import type { Config } from "./config";
import { askSitePrompt, askSiteSystem, scopePrefix, spacesPrefix } from "./prompts";
import { historyPart, pagesPart, relevantPages, spacesTools, wikiTools, type Core, type Turn } from "./ask-site";
import { spaceCite, spaceRoots } from "./ask-scope";
import { LIMITS } from "./limits";
import { fuseSpaces, search, searchSpaces } from "./search";
import { searchSite, type SearchHit } from "./search-api";
import { refresh } from "./embed";
import { searchInfo } from "./search-index";
import { inbox, SIDE, sharedKinds } from "./inbox";
import { verifyPage } from "./verify";
import { commitAndPush, git, pullRebase } from "./sync";
import { pendingSources } from "./pending";
import { accountRoute } from "./account-api";
import { acceptInvite, addSpaceMember, archivedSpaces, forgetSpace, getSpace, inviteSpace, memberRole, ownsASpace, setSpace, spaceVisibility, type User } from "./accounts";
import { checkContent, configFile, contentOf, disabledKind, loadConfig, readConfig, writeConfig } from "./config";
import { instanceRoot, isMultiSpace, listSpaces, spaceRoot, SPACE_NAME } from "./lib";
import { readOnlyMessage, readOnlyReason } from "./read-only";
import { addedPaths, addSpace, archiveSpace, recordable, restoreSpace } from "./space";
import { checkTitle, spaceAdmin } from "./space-admin";
import { legacyWorker } from "./legacy-worker";
import { appOrigin, bearerOf, isApiPath, preflight, versionRoute, withCors } from "./app-api";
import { siteApiRoute, siteDbReader } from "./site-api-route";

/**
 * `cortex serve`: the exported site, plus `POST /api/verify` (a human marks a page reviewed from the site). With
 * `sync`, the wiki is a git checkout kept in step with its remote: pull before a write, commit and push after it,
 * and `POST /api/sync` (loopback only: the CI, after its own push) pulls and rebuilds. The site is rebuilt after
 * every change into the other of two folders, then swapped; requests keep the previous build meanwhile. The build (Vite and the
 * prerender: seconds of CPU) runs in a child `cortex export`, never in this process, so the server stays responsive; a complete
 * build left by a previous run is served at once on start (`.cortex/serve/<a|b>.done` marks it complete), the rebuild follows.
 * It also serves the phone share target under /share/ (scripts/share-server.ts): a share is written to `inbox/`
 * (a local, untracked folder), then `cortex inbox` turns it into a source and only `raw/` and `wiki/` are committed.
 * An entry that fails stays in `inbox/` and is retried at the next share, sync or start.
 * `GET /api/search`: the hybrid search with the site's operators, and with `judge=1` the judge's ranking (src/search-api.ts).
 * In a multi-space instance, `GET /api/search?q=…&spaces=a,b|all` at the root searches several spaces for a signed-in visitor (`searchAcross`).
 * `GET /api/site/*`: the read API over `.cortex/site.db`, the derived store the export writes (src/site-api.ts, docs/SITE-API.md); never written here, reopened after each rebuild.
 * `GET /api/status`: is the site being rebuilt (a build running or waiting), and how the last one ended; the site shows a small indicator.
 * `GET /api/version`, and CORS on the API for the mobile app's origins only (src/app-api.ts).
 * `POST /api/compile`: compiles the space's pending sources now, one `cortex compile <id> --batch` child at a time, each committed (with
 * `sync`) and followed by a rebuild; `GET /api/compile` tells how far it is. For a signed-in member of the space, never an anonymous visitor.
 * User accounts (`auth` in cortex.json, src/account-api.ts): `/api/auth/*`, `/api/me*`, `/api/conversations*`, `/api/journeys*`,
 * stored in `.cortex/accounts.db`. The exported site (`cortex export`) has none of these routes and works without them.
 */
export type ServeOpts = {
  port: number; sync: boolean; reviewer: string; say?: (m: string) => void; ask?: AskFn;
  /** The command that exports the site into `out` (a child process; exit 0 = the site is complete). Default: this very cortex, `export --out`. */
  exportCmd?: (root: string, out: string, data?: "static" | "api") => string[];
  /** How the site gets its data (docs/SITE-API.md): `api` (default) or `static` (the rollback), passed to the export as `--data`. In api mode the client routes that are not files answer the shell with 200. */
  data?: "static" | "api";
  /** Quiet time before a rebuild starts, so the requests of one burst (sync, inbox, review) share one build. Default 300 ms. */
  settleMs?: number;
  /** The page embeddings' refresh (injectable for tests). Default: embed.ts. */
  embeddings?: (root: string) => Promise<{ embedded: number; removed: number } | undefined>;
  /** The command that compiles one source of `root` (a child process; exit 0 = compiled). Default: this very cortex, `compile <id> --batch`. */
  compileCmd?: (root: string, id: string) => string[];
};
/** `draft`: set by the agent that prepares display blocks, so the live draft can draw them (the text so far in, Markdown with the blocks out). `log`: the service journal. */
export type AskStream = Stream & { draft?: (md: string) => string; log?: (m: string) => void };
/**
 * A site question and the earlier turns → the agent's Markdown answer, and the pages it rests on when a judge chose them (injectable for tests).
 * `spaces`: the question reads these spaces of the instance (`root`'s own, as it is chosen by the server for the visitor), not `root` alone.
 */
export type AskFn = (root: string, question: string, history: Turn[], stream?: AskStream, spaces?: string[]) => Promise<{ md: string; core?: Core }>;

/** The cheapest model of each SDK client, used when `site_ask.model` is not set. */
const CHEAP: Record<string, string> = { claude: "haiku", codex: "gpt-6-luna" };
/** Earlier exchanges sent per client, for one whose provider defines a turn limit; the others get 10 (`site_ask.history_turns` wins). */
export const HISTORY_TURNS: Record<string, number> = {};
/** Exchanges (a question and its answer) of the conversation sent with each question: `site_ask.history_turns`, else the client's, else 10. */
export const askHistoryTurns = (cfg: Config) => cfg.site_ask?.history_turns ?? HISTORY_TURNS[askClient(cfg) ?? ""] ?? 10;
/** The client that answers the site's questions: `site_ask.client`, else the global one. */
export const askClient = (cfg: Config) => cfg.site_ask?.client ?? cfg.client;
/** The model that answers the site's questions (also shown on the site, next to the answer); the global one only for the global client. */
export const askModel = (cfg: Config) => {
  const client = askClient(cfg);
  return cfg.site_ask?.model ?? (client && CHEAP[client]) ?? (client === cfg.client ? cfg.model : undefined);
};

/**
 * Backend settings of the site's questions: site_ask's client, model and effort over the global ones (the global effort is
 * for compiling: not sent). The server: `site_ask.base_url`, else $CORTEX_ASK_BASE_URL, else the openai client's. Secret:
 * environment only, as $OPENAI_API_KEY: $CORTEX_ASK_API_KEY only goes to $CORTEX_ASK_BASE_URL (or a site_ask.base_url equal
 * to it), never to a URL only cortex.json names, since a cloned wiki could point it at any host.
 */
export function askSetup(cfg: Config): { cfg: Config & { temperature?: number }; ep?: { url: string; key?: string } } {
  const own = cfg.site_ask?.base_url, envUrl = process.env.CORTEX_ASK_BASE_URL, named = own ?? envUrl;
  const ep = named ? { url: named.replace(/\/+$/, ""), key: !own || own === envUrl ? process.env.CORTEX_ASK_API_KEY : undefined } : undefined;
  return { cfg: { ...cfg, client: askClient(cfg), model: askModel(cfg), effort: cfg.site_ask?.effort ?? undefined, temperature: cfg.site_ask?.temperature ?? undefined }, ep };
}

/**
 * The answer as the site shows it: segments of sanitized HTML (wiki links relative to the site root, which the assistant
 * resolves wherever it is open) and display blocks (answer-blocks.ts), and the ids of the wiki pages it cites, for the site
 * to list them with their real status: the trust signals never depend on what the model chose to write. `titles`: path → title.
 */
export function askAnswer(md: string, titles: Map<string, string>) {
  const cited = [...new Set([...md.matchAll(/\]\(\/?(wiki\/[^)\s#]+\.md)/g)].map((m) => m[1]).filter((p) => titles.has(p)))].map(pageId);
  return { segments: answerSegments(md, titles), cited };
}
/**
 * The answer to a question that read several spaces: the same segments, with each citation `/s/<space>/wiki/….md` drawn as the link to that page
 * on its own site, and `refs`, the pages it cites (space, id, title) in the order it cites them; `cited` keeps only those of `home`, the space the
 * question was asked in (the ids the conversation saves). `titles`: space → wiki path → title, of the spaces the question read.
 */
export function askAnswerSpaces(md: string, titles: Map<string, Map<string, string>>, home?: string, partial = false) {
  const seen = new Set<string>(), refs: { space: string; id: string; title: string }[] = [];
  for (const m of md.matchAll(/\]\(\/(?:s|spaces)\/([a-z0-9][a-z0-9-]{0,39})\/(wiki\/[^)\s#]+\.md)/g)) {
    const title = titles.get(m[1]!)?.get(m[2]!), key = `${m[1]}/${m[2]}`;
    if (title === undefined || seen.has(key)) continue;
    seen.add(key);
    refs.push({ space: m[1]!, id: pageId(m[2]!), title });
  }
  return { segments: answerSegments(md, new Map(), partial, titles), cited: refs.filter((r) => r.space === home).map((r) => r.id), refs };
}
/** Wiki path → title of each of `names`, the spaces a question reads (a space that cannot be read is left out). */
export async function spaceTitles(instance: string, names: string[]) {
  const out = new Map<string, Map<string, string>>();
  for (const { space, root } of spaceRoots(instance, names)) {
    try { out.set(space, new Map((await openWiki(root).pages()).map((p) => [p.path, String(p.fm.title ?? p.path)]))); } catch { /* a broken space does not hide the others */ }
  }
  return out;
}
/**
 * What the agent is doing, as the site words it (structured, never free text from the model): a tool about to run, or "pages"
 * (choosing the pages). `titles`: wiki path → title. The path is read as the `get` tool does: relative to the root even with a
 * leading "/" (the prompt lists "/wiki/x.md"). `related` is only "work".
 */
export function stepOf(name: string, args: Record<string, unknown>, titles: Map<string, string>, spaces?: Map<string, Map<string, string>>) {
  if (name === "pages") return { kind: "pages" };
  if (name === "render_blocks") return { kind: "layout" };
  const arg = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  if (name === "search") return { kind: "search", query: arg("q").slice(0, 60) };
  const path = arg("path").trim().replace(/^\.?\/+/, "");
  if (name === "get" && /^wiki\/.+\.md$/.test(path)) return { kind: "read", path, title: titles.get(path) };
  const at = spaces && /^(?:s|spaces)\/([a-z0-9][a-z0-9-]{0,39})\/(wiki\/.+\.md)$/.exec(path); // a page of one of several spaces
  if (name === "get" && at) return { kind: "read", path: at[2], title: spaces.get(at[1]!)?.get(at[2]!) };
  return { kind: "work" };
}
const MAX_QUESTION = 500;
/** An earlier answer comes back as the site received it: long, but bounded (ask-site.ts cuts it again for the prompt). */
const MAX_TURN = 40_000;

/** The earlier turns the site sent (the last `exchanges` of them), the malformed ones dropped. */
export function turnsOf(value: unknown, exchanges: number): Turn[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-2 * exchanges).flatMap((t) => {
    const { role, text } = (t ?? {}) as Record<string, unknown>;
    return (role === "user" || role === "assistant") && typeof text === "string" && text.trim() ? [{ role, text: text.slice(0, MAX_TURN) }] : [];
  });
}

/**
 * `POST /api/ask`: the client's agent in read mode, on a cheap model. With a judge, the pages it retained for the question
 * are given in full (ask-site.ts); without one, the site search's hits (BM25 fused with the embeddings when `embed` is on).
 * Not `askCtx`: no tree hashing, and process.env stays untouched.
 */
export const agentAsk: AskFn = async (root, question, history, stream, spaces) => {
  stream?.step?.("pages", {});
  const cfg = await openWiki(root).config();
  if (spaces) return agentAskSpaces(root, cfg, question, history, spaces, stream);
  const core = await relevantPages(root, question, history);
  stream?.signal?.throwIfAborted(); // the reader left while the pages were judged: the agent never starts
  let hits: string[] = [];
  if (!core) {
    // a question rarely has all its words in one page ("qu'est-ce que…"): then any of them, BM25 ranking the pages that have most
    const find = (any: boolean) => search(root, question, { in: "wiki", limit: 8, any }).catch(() => []);
    const all = await find(false);
    hits = (all.length ? all : await find(true)).map((h) => `/${h.path} « ${h.title} »`);
  }
  const ask = askSetup(cfg);
  // the wiki tools and the display blocks go through the run's own tools: only the clients that take them (the others answer in plain Markdown)
  const titles = new Map((await openWiki(root).pages()).map((p) => [p.path, String(p.fm.title ?? p.path)]));
  const blocks = EXTRA_TOOLS.has(ask.cfg.client ?? "") ? blockRegistry({ titles, log: stream?.log }) : undefined;
  const prompt = scopePrefix(root, false, cfg.language) + askSitePrompt({ question, language: cfg.language, pages: pagesPart(core, hits), history: historyPart(history, askHistoryTurns(cfg)), blocks: !!blocks });
  const { backendFor } = await import("./backends");
  if (blocks && stream) stream.draft = blocks.draft; // the live draft draws the blocks the agent prepared, where the text names them
  const md = await (await backendFor(root, ask.cfg, ask.ep)).run(root, prompt, "read", undefined, undefined, blocks && [...wikiTools(root), blocks.tool], { ...stream, onlyExtra: true, system: askSiteSystem(cfg.language), toolRounds: LIMITS.askToolRounds, blocksReady: blocks?.ready });
  return { md: blocks ? blocks.assemble(md) : md, core };
};

/**
 * `agentAsk` for a question that reads several spaces of the instance `root` belongs to. No judge: it scores the pages of one wiki, one call per page,
 * and a question over several spaces would multiply that bill without being asked; the agent starts from the fused search (`searchSpaces`) and reads
 * with the tools of `spacesTools` (the openai and claude clients) or the tool pack of the sandboxed process (the others), both bound to `spaces`.
 * No display blocks either: a block names a page by its path in one space.
 */
async function agentAskSpaces(root: string, cfg: Config, question: string, history: Turn[], spaces: string[], stream?: AskStream) {
  const instance = instanceRoot(root), ask = askSetup(cfg);
  const find = (any: boolean) => searchSpaces(spaceRoots(instance, spaces), question, { in: "wiki", limit: 8, any }).catch(() => []);
  const all = await find(false), hits = (all.length ? all : await find(true)).map((h) => `${spaceCite(h.space, h.path)} « ${h.title} »`);
  stream?.signal?.throwIfAborted();
  const prompt = spacesPrefix(instance, spaces, cfg.language) + askSitePrompt({ question, language: cfg.language, pages: pagesPart(undefined, hits), history: historyPart(history, askHistoryTurns(cfg)), spaces });
  const { backendFor } = await import("./backends");
  const extra = EXTRA_TOOLS.has(ask.cfg.client ?? "") ? spacesTools(instance, spaces) : undefined;
  const md = await (await backendFor(instance, ask.cfg, ask.ep)).run(instance, prompt, "read", undefined, undefined, extra, { ...stream, onlyExtra: true, system: askSiteSystem(cfg.language, spaces), toolRounds: LIMITS.askToolRounds }, spaces);
  return { md, core: undefined };
}

export { commitAndPush, pullRebase };

/**
 * Same origin only (behind the proxy the scheme may differ, the host does not); `Origin: null` is cross-origin. The mobile app's origins pass
 * only with an `Authorization: Bearer` header (app-api.ts): a browser cannot be tricked into sending it cross-site (the preflight only allows the app's origins), so there is no CSRF to fear.
 */
export function sameOrigin(h: Headers): boolean {
  const origin = h.get("origin");
  if (!origin || (appOrigin(h) && bearerOf(h))) return true;
  try { return new URL(origin).host === (h.get("x-forwarded-host") ?? h.get("host")); } catch { return false; }
}

/** Commit message of an inbox run: the subject, then one line per source processed. */
export const inboxCommitMessage = (sources: string[]) =>
  `inbox: add sources from inbox${sources.length ? `\n\n${sources.map((s) => `- ${s}`).join("\n")}` : ""}`;

/** The files of the static mirror of `/api/site` (written by a static build, site/src/routes/api/site/): the pages', the lists' and the home's. Nothing else of the live API is ever a file. */
const SITE_MIRROR = /^\/api\/site\/(?:(?:pages|paths)\/.+|home|tags|log|changes|review|maintenance|paths)\.json$/;

/** The routes of the site that an api build does not prerender: the SPA shell answers them. */
const CLIENT_ROUTE = /^\/(?:search|tags|log|changes|review|maintenance|paths)?\/?$/;
/** Whether the shell is the right answer for this path in an api build: the lists and the home always, a path or a page only when `site.db` has it (else a 404, shell or not). Never `/api/`, `/_app/` or a file. */
function clientRoute(pathname: string, db?: Database): boolean {
  if (CLIENT_ROUTE.test(pathname)) return true;
  const m = /^\/(wiki|paths)\/(.+?)\/?$/.exec(pathname);
  if (!m || !db) return false;
  let key: string;
  try { key = decodeURIComponent(m[2]!); } catch { return false; }
  return !!db.query(m[1] === "wiki" ? "SELECT 1 FROM pages WHERE id = ?" : "SELECT 1 FROM paths WHERE slug = ?").get(key);
}

/** File of the export for a URL path: `x/` → x/index.html, `x` → x, x.html or x/index.html; never outside `dir`. */
export function fileFor(dir: string, pathname: string): string | undefined {
  let p: string;
  try { p = decodeURIComponent(pathname); } catch { return; }
  const base = resolve(dir), f = resolve(base, "." + p);
  if (f !== base && !f.startsWith(base + sep)) return;
  for (const c of [f, f + ".html", join(f, "index.html")]) if (existsSync(c) && statSync(c).isFile()) return c;
}

/**
 * A build folder is complete once its marker exists: `<dir>.done`, a sibling (never served), written by `serve` after the export
 * child exited with 0 and removed before the folder is emptied for the next build. A folder without it (a build running, killed or
 * failed) is never served.
 */
export const markerOf = (dir: string) => `${dir}.done`;
export function markComplete(dir: string, data?: "static" | "api", base = "") {
  const tmp = `${markerOf(dir)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), data, base }));
  renameSync(tmp, markerOf(dir)); // atomic: the marker is whole or absent
}
/**
 * When a complete build ended (ms since the epoch), undefined when the folder is not a complete one. With `base` (the mount of the site,
 * "" or `/s/<name>`): an api build made for another base is not one, its shell holds absolute paths (a static build has relative ones).
 */
export function completedAt(dir: string, base?: string): number | undefined {
  try {
    const m = JSON.parse(readFileSync(markerOf(dir), "utf8")), at = Date.parse(m.at);
    if (base !== undefined && m.data === "api" && (m.base ?? "") !== base) return undefined;
    return Number.isFinite(at) && existsSync(join(dir, "index.html")) ? at : undefined;
  } catch { return undefined; }
}

/** The export children running now: killed when this process stops, so none keeps `site/.export.lock` or writes into a folder of the next run. */
const children = new Set<Subprocess>();
let hooked = false;
function hookExit() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => children.forEach((c) => c.kill()));
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.once(sig, () => process.exit(code));
}
/** Longest an export may take before it is killed (a stuck build must not hold the single build slot for ever). */
const EXPORT_TIMEOUT_MS = 15 * 60_000;

/** The child that exports the site: the cortex running this code (the sources, or the sources a binary unpacked; `BUN_BE_BUN` is inherited in the latter). */
export const exportArgv = (_root: string, out: string, data?: "static" | "api") => [process.execPath, join(import.meta.dir, "cortex.ts"), "export", "--out", out, ...(data ? ["--data", data] : [])];

/** The child that compiles one source: the cortex running this code, as `exportArgv`. `--batch`: no conversation, the Source page is prepared by cortex. */
export const compileArgv = (_root: string, id: string) => [process.execPath, join(import.meta.dir, "cortex.ts"), "compile", id, "--batch"];
/** Most sources one click of the site's compile button takes (a click spends model tokens; the next one goes on). */
export const MAX_COMPILE = 40;

/** Runs `argv` with `root` as the wiki; resolves on exit 0, rejects with the end of its output otherwise (or when it is killed). `what` names it in the error. */
async function runChild(root: string, argv: string[], onStart: (c: Subprocess) => void, env: Record<string, string> = {}, what = "export"): Promise<void> {
  hookExit();
  const child = Bun.spawn(argv, { env: { ...process.env, ...env, CORTEX_ROOT: root }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: EXPORT_TIMEOUT_MS });
  children.add(child); onStart(child);
  try {
    const [out, err, code] = await Promise.all([new Response(child.stdout as ReadableStream).text(), new Response(child.stderr as ReadableStream).text(), child.exited]);
    if (code === 0) return;
    const tail = `${err}\n${out}`.trim().split("\n").slice(-6).join("\n");
    throw new Error(`${what} exited with ${child.signalCode ?? `code ${code}`}${tail ? `:\n${tail}` : ""}`);
  } finally { children.delete(child); }
}

/** What the sites of one server share: the git queue, the export queue (the build folder `site/` and its lock are single), and the guards of the routes that cost (a model call). */
type Shared = { say: (m: string) => void; serial: <T>(f: () => Promise<T> | T) => Promise<T>; exports: <T>(f: () => Promise<T> | T) => Promise<T>; busy: { asking: boolean; judging: boolean; compiling: boolean } };
/** One space's site and APIs, as `serve` mounts it: `fetch` gets the URL with the space's prefix already stripped. */
type Site = {
  fetch(req: Request, srv: Server<undefined>, url: URL): Promise<Response>;
  /** Serves the build of a previous run at once (and rebuilds in the background), or awaits the first build. Returns when the previous build ended, if any. */
  start(): Promise<number | undefined>;
  /** What `POST /api/sync` does: pull, then rebuild and take in the inbox (both queued, not awaited). */
  sync(): Promise<void>;
  /** Queues a rebuild (not awaited): the export holds what the space holds, so a change of its content is picked up. */
  rebuild(): void;
  stop(): void;
  /** `stop`, then waits until the export child has exited and the build loop has ended: nothing of this site writes into its folder afterwards. */
  halt(): Promise<void>;
  /** The build folder served now (for the journal). */
  current(): string | undefined;
  /** Whether the build served now has this path: a file, or in api mode a client route that the shell answers (`clientRoute`). */
  has(pathname: string): boolean;
};

/** `base`: where the site is mounted (`/s/<space>` in a multi-space instance, "" otherwise), the export's `CORTEX_SITE_BASE`. */
/** The spaces a visitor may have a question read, from what they asked for (`spaces` of the body): the names (those they may see), or the response to give instead. */
type Reach = (req: Request, asked: string[] | "all") => Promise<string[] | Response>;
/** The response that refuses a request to a route of members who write (401 not signed in, 403 signed in but not of the space), undefined when the visitor may. */
type Writer = (req: Request) => Promise<Response | undefined>;
/** The state of the space's compile run: what `GET /api/compile` tells, with the count of pending sources read at that moment. */
type CompileRun = { running: boolean; done: number; failed: number; current?: { id: string; title: string }; lastError?: string };
async function makeSite(root: string, o: ServeOpts, { say, serial, exports, busy }: Shared, base = "", readOnly: () => string | undefined = () => undefined, reach?: Reach, writer: Writer = async () => Response.json({ error: "not signed in" }, { status: 401, headers: noStore })): Promise<Site> {
  const dirs = [join(root, ".cortex/serve/a"), join(root, ".cortex/serve/b")];
  const settleMs = o.settleMs ?? 300, exportCmd = o.exportCmd ?? exportArgv, embeddings = o.embeddings ?? refresh;
  // the newest complete build of a previous run is served at once; the other folder is where the next build goes
  const done = dirs.map((d) => completedAt(d, base)), previous = done[0] === undefined && done[1] === undefined ? undefined : (done[1] ?? -1) > (done[0] ?? -1) ? 1 : 0;
  let current: string | undefined = previous === undefined ? undefined : dirs[previous], next = previous === undefined ? 0 : 1 - previous;
  const siteDb = siteDbReader(join(root, ".cortex/site.db")); // written by the export (renamed into place): read-only here, reopened when its file is replaced

  // Rebuilds: one build at a time, in a child process, and one slot of waiting. A request made while a build runs, or while the
  // quiet time before it lasts, joins the next build: any number of requests give one build, plus one if they came during it.
  // Callers do not wait (`void rebuild()`): a response means "accepted", the site is swapped in once the build ends.
  let building: Promise<void> | undefined, dirty = false, requests = 0, stopped = false, exporter: Subprocess | undefined;
  // what `GET /api/status` tells: since when the site has been busy (a build running or waiting: `building` is set), and how the last build ended
  let since: number | undefined, last: { at: string; ok: boolean; ms: number } | undefined;
  const asked = (n: number) => (n === 1 ? "1 request" : `${n} requests merged into one build`);
  const rebuild = (now = false): Promise<void> => {
    dirty = true; requests++;
    if (!building) since = Date.now();
    return building ??= (async () => {
      try {
        for (let first = true; dirty && !stopped; first = false) {
          if (!(now && first)) await Bun.sleep(settleMs);
          if (stopped) break;
          dirty = false;
          const out = dirs[next]!, n = requests, t0 = performance.now(), took = () => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
          requests = 0;
          rmSync(markerOf(out), { force: true }); // first: a folder being emptied is never taken for a complete one
          await rm(out, { recursive: true, force: true });
          try {
            // one export at a time for the whole process: every space's export writes `site/` under one lock, so the others wait their turn
            await exports(() => (stopped ? undefined : runChild(root, exportCmd(root, out, o.data), (c) => (exporter = c), base ? { CORTEX_SITE_BASE: base } : {})));
            if (!existsSync(join(out, "index.html"))) throw new Error("the export wrote no index.html");
            markComplete(out, o.data, base);
            current = out; next = 1 - next;
            siteDb.get(); // the export renamed a new site.db into place before it ended: take it now (a request would, at its first call)
            last = { at: new Date().toISOString(), ok: true, ms: Math.round(performance.now() - t0) }; // with the swap: "not building" is only seen once the new site is served
            say(`site rebuilt in ${took()} (${out}), ${asked(n)}`);
            void reindex(); // after the swap: the site never waits for the embeddings
          } catch (e) {
            if (!stopped) {
              last = { at: new Date().toISOString(), ok: false, ms: Math.round(performance.now() - t0) };
              say(`export failed after ${took()}, the previous site stays (${asked(n)}): ${(e as Error).message}`);
            }
          }
          finally { exporter = undefined; }
        }
      } finally { building = undefined; since = undefined; }
    })();
  };

  // the page embeddings (embed in cortex.json): incremental, for the site's questions and the related pages. Its own slot, apart from
  // the build: a first index of a large wiki takes minutes and delays neither the swap nor the next build. Failure: a line, nothing else.
  let indexing: Promise<void> | undefined, indexDirty = false;
  const reindex = (): Promise<void> => {
    indexDirty = true;
    return indexing ??= (async () => {
      try {
        while (indexDirty && !stopped) {
          indexDirty = false;
          const t0 = performance.now();
          try {
            const r = await embeddings(root);
            if (r && (r.embedded || r.removed)) say(`embeddings: ${r.embedded} embedded, ${r.removed} page(s) removed (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
          } catch (e) { say(`embeddings: ${(e as Error).message}`); }
        }
      } finally { indexing = undefined; }
    })();
  };
  const pull = () => o.sync && pullRebase(root);

  /** `cortex inbox`, then (sync) the new sources committed and pushed; the site rebuilt when something was added. */
  let failures = new Map<string, string>(); // inbox entry → why its last attempt failed (replaced at each run), what `GET /api/inbox` tells
  const ingest = () => serial(async () => {
    if (stopped) return; // archived: its folder is no longer ours
    const why = readOnly();
    if (why) return say(`inbox: ${why}`); // a read-only space takes in nothing: what waits in inbox/ stays there
    pull();
    const r = await inbox(root, {}, (m) => say(m.text));
    failures = new Map(r.failures.map((f) => [f.entry, f.reason]));
    if (!r.ok) say("inbox: some entries failed, they stay in inbox/ for the next run");
    const changed = Bun.spawnSync(["git", "-C", root, "status", "--porcelain", "--", "raw", "wiki"]).stdout.toString().trim();
    if (!changed) return;
    if (o.sync) commitAndPush(root, inboxCommitMessage(r.sources), ["raw", "wiki"]);
    void rebuild();
  }).catch((e) => say(`inbox: ${(e as Error).message}`));
  // Compile now (`POST /api/compile`), what the scheduled job does for the whole queue: one `cortex compile <id> --batch` child at a time, in the space's
  // folder. The child runs outside `serial` (it lasts minutes: reviews and shares must not wait for it); the pull before the batch, each commit and each
  // restore go through it. A source the child fails on is put back as it was in git (raw/ and wiki/ of the space) and stays pending; the next one goes on.
  const compileCmd = o.compileCmd ?? compileArgv, run: CompileRun = { running: false, done: 0, failed: 0 };
  let compiler: Subprocess | undefined, compiling: Promise<void> | undefined;
  const compileStatus = async () => ({ running: run.running, pending: (await pendingSources(root)).length, done: run.done, failed: run.failed, ...(run.current && { current: run.current }), ...(run.lastError && { lastError: run.lastError }) });
  const lines = (e: unknown, n = 600) => (e as Error).message.slice(0, n);
  /** raw/ and wiki/ back to HEAD, files the child created included (what the scheduled job does for a source that fails). Only with `sync`: without it nothing is committed, so HEAD holds none of the sources compiled before. */
  const restore = () => {
    if (!o.sync) return say("compile: not restored (without --sync nothing is committed, there is no state to go back to)");
    for (const d of ["raw", "wiki"]) {
      try { git(root, "checkout", "-q", "HEAD", "--", d); } catch (e) { if (!/did not match/.test((e as Error).message)) throw e; } // nothing tracked there yet
      git(root, "clean", "-fdq", "--", d);
    }
  };
  const compileBatch = async (by: string) => {
    const tried = new Set<string>(), t0 = performance.now();
    const took = (t = t0) => `${((performance.now() - t) / 1000).toFixed(1)} s`;
    try {
      if (o.sync) await serial(() => { if (!stopped) pull(); }); // what the scheduled job pushed meanwhile is compiled already
      while (tried.size < MAX_COMPILE && !stopped) {
        // read again before each source: the next pending one now (one the hourly job compiled and a pull brought in is not), never one already tried in this run
        const next = (await pendingSources(root)).find((s) => !tried.has(s.id));
        if (!next) break;
        tried.add(next.id);
        run.current = { id: next.id, title: next.title };
        const t1 = performance.now();
        say(`compile: ${next.id} (${tried.size} of at most ${MAX_COMPILE})`);
        try {
          await runChild(root, compileCmd(root, next.id), (c) => (compiler = c), {}, "compile");
          if ((await pendingSources(root)).some((s) => s.id === next.id)) throw new Error("the source is still pending after the compile");
        } catch (e) {
          compiler = undefined;
          if (stopped) break; // the server stops or the space is archived: nothing more is touched
          run.failed++; run.lastError = `${next.id}: ${lines(e)}`;
          say(`compile: ${next.id} failed after ${took(t1)}: ${lines(e, 300).split("\n")[0]}`);
          await serial(() => { if (!stopped) restore(); });
          continue;
        }
        compiler = undefined;
        try { await serial(() => { if (!stopped && o.sync) commitAndPush(root, `compile: ${next.id} (${by})`, ["raw", "wiki"]); }); }
        catch (e) { run.done++; run.lastError = `${next.id}: compiled but not committed: ${lines(e)}`; void rebuild(); throw e; } // the checkout is no longer clean: nothing else is run on it
        run.done++;
        void rebuild();
        say(`compile: ${next.id} compiled in ${took(t1)}`);
      }
    } catch (e) {
      run.lastError ??= lines(e);
      say(`compile: stopped: ${lines(e, 300)}`);
    } finally {
      say(`compile: ${run.done} compiled, ${run.failed} failed in ${took()}`);
      run.running = false; run.current = undefined; busy.compiling = false; compiler = undefined;
    }
  };
  const { route: shareRoute, ShareRefused } = await import("../scripts/share-server");
  const deliver = async (files: { path: string; content: string | Uint8Array }[]) => {
    const cfg = await loadConfig(root), why = sharedKinds(files).map((k) => disabledKind(cfg, root, k)).find(Boolean); // a link, a PDF (or a share that says `as`) is refused by a space that leaves its kind out: the sender is told; a typed text takes the space's content
    if (why) throw new ShareRefused(why);
    mkdirSync(join(root, "inbox"), { recursive: true });
    for (const f of files) await Bun.write(join(root, f.path), f.content);
    void ingest(); // the phone gets its answer now; the source is fetched and committed in the background
  };

  const site: Site = {
    async start() {
      if (!current) { // no complete build: the first one is awaited, as nothing can be served before it
        pull();
        await rebuild(true);
        if (!current) throw new Error("the first export failed: nothing to serve.");
        void ingest(); // entries left by a previous run
      }
      if (previous !== undefined) {
        // started on a previous build: what changed since (the remote, the inbox, the binary itself) is picked up in the background
        void serial(pull).catch((e) => say(`pull: ${(e as Error).message}`)).then(() => { void rebuild(true); void ingest(); });
      }
      return previous === undefined ? undefined : done[previous];
    },
    async sync() { await serial(pull); void rebuild(); void ingest(); },
    rebuild() { void rebuild(); },
    // stopping the server stops the export child too (it holds site/.export.lock)
    stop() { stopped = true; exporter?.kill(); compiler?.kill(); siteDb.close(); },
    current: () => current,
    has: (pathname) => !!current && (!!fileFor(current, pathname) || (o.data === "api" && existsSync(join(current, "404.html")) && clientRoute(pathname, siteDb.get()?.db))),
    async halt() { site.stop(); await exporter?.exited.catch(() => {}); await building?.catch(() => {}); await compiling?.catch(() => {}); },
    async fetch(req, srv, url) {
      if (url.pathname === "/api/verify") {
        const why = readOnly(); // a read-only space: the probe answers 409 (the site tells why instead of offering the button), a review is refused
        if (req.method === "HEAD" || req.method === "GET") return new Response(null, { status: why ? 409 : 204 }); // probe: the site shows its button
        if (req.method !== "POST") return new Response(null, { status: 405 });
        if (!sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403 });
        if (why) return Response.json({ error: why }, { status: 409 });
        const id = await req.json().then((b: { id?: unknown }) => b?.id, () => undefined);
        if (typeof id !== "string" || !id) return Response.json({ error: "expected { id }" }, { status: 400 });
        try {
          const path = await serial(async () => {
            pull();
            const p = await verifyPage(openWiki(root), id, o.reviewer);
            if (o.sync) commitAndPush(root, `review: ${id} (human:${o.reviewer})`);
            return p;
          });
          void rebuild();
          say(`reviewed: ${path}`);
          return Response.json({ ok: true, path, by: `human:${o.reviewer}` });
        } catch (e) {
          return Response.json({ error: (e as Error).message }, { status: /unknown page/.test((e as Error).message) ? 404 : 500 });
        }
      }
      if (url.pathname === "/api/status") {
        // is the site being rebuilt: the state of the build queue, read-only, no account. Polled by the site, so never cached
        const headers = { "cache-control": "no-store" };
        if (req.method === "HEAD") return new Response(null, { status: 204, headers }); // probe
        if (req.method !== "GET") return new Response(null, { status: 405, headers });
        const isBuilding = building !== undefined; // a build, or the quiet time before it, or one more build waiting behind it
        return Response.json({ building: isBuilding, ...(isBuilding && since !== undefined && { since: new Date(since).toISOString() }), ...(last && { last }) }, { headers });
      }
      if (url.pathname === "/api/compile") {
        // compile the pending sources now. It spends model tokens: for a signed-in member of the space who may write, never anonymous, even on an open space
        if (req.method !== "GET" && req.method !== "POST") return new Response(null, { status: 405, headers: noStore });
        const post = req.method === "POST", fail = (error: string, status: number) => Response.json({ error }, { status, headers: noStore });
        if (post && (!req.headers.get("origin") || !sameOrigin(req.headers))) return fail("cross-origin request refused", 403);
        const refused = await writer(req);
        if (refused) return refused;
        if (!post) return Response.json(await compileStatus(), { headers: noStore }); // the site probes it: only a member who writes gets an answer
        const why = readOnly();
        if (why) return fail(why, 409);
        const cfg = await loadConfig(root).catch((e: Error) => e);
        if (cfg instanceof Error) return fail(cfg.message, 500);
        if (!cfg.client) return fail("compile needs a client in cortex.json (claude, codex…): cortex compile --batch runs the model's agent.", 400);
        if (run.running) return fail("this space is already being compiled", 409);
        if (busy.compiling) return fail("another space is being compiled: one compile at a time for the server", 409);
        busy.compiling = true; run.running = true; run.done = 0; run.failed = 0; run.current = undefined; run.lastError = undefined;
        compiling = compileBatch(`${cfg.client}/${cfg.model ?? "default"}`);
        return Response.json(await compileStatus(), { status: 202, headers: noStore });
      }
      if (url.pathname === "/api/inbox") {
        // what waits in inbox/ (a share whose source could not be fetched stays there), with the last failure known; the member may remove one. Same access as /api/compile
        if (!["GET", "DELETE"].includes(req.method)) return new Response(null, { status: 405, headers: noStore });
        const del = req.method === "DELETE", fail = (error: string, status: number) => Response.json({ error }, { status, headers: noStore });
        if (del && (!req.headers.get("origin") || !sameOrigin(req.headers))) return fail("cross-origin request refused", 403);
        const refused = await writer(req);
        if (refused) return refused;
        const dir = join(root, "inbox");
        if (del) {
          const name = url.searchParams.get("name") ?? "";
          if (!name || /[\\/]|\.\./.test(name) || name.startsWith(".") || name === "urls.txt" || SIDE.test(name)) return fail("not an inbox entry", 400);
          const why = readOnly();
          if (why) return fail(why, 409);
          if (!existsSync(join(dir, name))) return fail("no such entry in the inbox", 404);
          for (const x of [name, `${name}.note`, `${name}.origin`, `${name}.as`, `${name}.of`]) rmSync(join(dir, x), { force: true });
          failures.delete(name);
        }
        const items = (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).filter((e) => e.isFile() && !e.name.startsWith(".") && e.name !== "urls.txt" && !SIDE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name)).map(({ name }) => {
          const link = name.endsWith(".url"), reason = failures.get(name);
          return { name, kind: link ? "url" : "file", ...(link && { url: readFileSync(join(dir, name), "utf8").trim().split(/\s+/)[0] }), ...(reason && { reason }), since: statSync(join(dir, name)).mtime.toISOString() };
        });
        return Response.json({ items }, { headers: noStore });
      }
      if (url.pathname === "/api/search") {
        // the hybrid search with the site's operators; `judge=1` also ranks the hits with the judge (search-api.ts). Always on in serve: reading, no account
        const headers = { "cache-control": "no-store" };
        if (req.method === "HEAD") return new Response(null, { status: 204, headers }); // probe: the site offers the search by meaning
        if (req.method !== "GET") return new Response(null, { status: 405, headers });
        const judge = ["1", "true"].includes(url.searchParams.get("judge") ?? "");
        // the judge spends tokens: a page of another site must not start it (the answer stays unreadable to it, the cost does not)
        if (judge && ((req.headers.get("sec-fetch-site") === "cross-site" && !appOrigin(req.headers)) || !sameOrigin(req.headers))) return Response.json({ error: "cross-origin request refused" }, { status: 403, headers });
        if (judge) srv.timeout(req, 0); // up to `judge.search_candidates` calls outlast Bun's 10 s idle timeout
        try {
          const r = await searchSite(root, url.searchParams.get("q") ?? "", {
            limit: Number(url.searchParams.get("limit")), judge, siteDb, fav: url.searchParams.get("fav"),
            lock: () => { if (busy.judging) return; busy.judging = true; return () => { busy.judging = false; }; },
          });
          return Response.json(r.body, { status: r.status, headers });
        } catch (e) {
          say(`search: ${(e as Error).message}`);
          return Response.json({ error: (e as Error).message }, { status: 500, headers });
        }
      }
      if (url.pathname === "/api/site" || url.pathname.startsWith("/api/site/")) {
        // the static mirror of the API (`api/site/pages/<id>.json` and the list files, written by a static build) is a file of the site: it goes on to the files below, not to the live
        // route (which would look for a page whose id ends in `.json`). Only those (`SITE_MIRROR`); nothing else of the live API is ever a file. The access check already ran (the space's visibility).
        const mirror = SITE_MIRROR.test(url.pathname) && current && fileFor(current, url.pathname);
        if (!mirror) return siteApiRoute(req, url, siteDb, say); // GET and HEAD only
      }
      if (url.pathname === "/api/markdown") {
        // a Markdown text drawn as the wiki's pages are (the same sanitized renderer): the preview of the site's Add page. No model, nothing written
        if (req.method !== "POST") return new Response(null, { status: 405 });
        if (!req.headers.get("origin") || !sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403 });
        const text = await req.json().then((b: { md?: unknown }) => b?.md, () => undefined);
        if (typeof text !== "string" || text.length > 1_000_000) return Response.json({ error: "expected { md } (1,000,000 characters at most)" }, { status: 400 });
        return Response.json({ html: md(text) }, { headers: { "cache-control": "no-store" } });
      }
      if (url.pathname === "/api/ask/render") {
        // the answers of a saved conversation drawn again as the site shows them (no model involved): the panel resumes it
        const askCfg = await openWiki(root).config();
        if (!askCfg.site_ask || !askClient(askCfg)) return new Response(null, { status: 404 });
        if (req.method !== "POST") return new Response(null, { status: 405 });
        if (!req.headers.get("origin") || !sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403 });
        const body = await req.json().then((b: { answers?: unknown }) => b ?? {}, () => ({} as { answers?: unknown }));
        const answers = body.answers;
        if (!Array.isArray(answers) || answers.length > 200 || answers.some((a) => typeof a !== "string") || answers.reduce((n: number, a: string) => n + a.length, 0) > 1_000_000) {
          return Response.json({ error: "expected { answers } (up to 200 Markdown answers, 1,000,000 characters in all)" }, { status: 400 });
        }
        const titles = new Map((await openWiki(root).pages()).map((p) => [p.path, String(p.fm.title ?? p.path)]));
        // an answer that cites pages of several spaces (`/s/<space>/wiki/…`) is drawn with the spaces its reader may see: the conversation is theirs
        // (an answer that mixes both forms was written for one space: its links with no space are that space's, so it is drawn as one)
        const cites = (md: string) => /\]\(\/(?:s|spaces)\/[a-z0-9-]+\/wiki\//.test(md) && !/\]\(\/?wiki\//.test(md);
        const wide = reach && (answers as string[]).some(cites);
        const seen = wide ? await reach!(req, "all") : undefined;
        const across = seen && !(seen instanceof Response) ? await spaceTitles(instanceRoot(root), seen) : undefined;
        const home = base.replace(/^\/s\//, "");
        return Response.json({ answers: (answers as string[]).map((md) => across && cites(md) ? askAnswerSpaces(md, across, home) : askAnswer(md, titles)) });
      }
      if (url.pathname === "/api/ask") {
        // opt-in (the route spends tokens), and only through an SDK client: the agnostic CLI ignores the model and may keep its own tools
        const askCfg = await openWiki(root).config();
        if (!askCfg.site_ask || !askClient(askCfg)) return new Response(null, { status: 404 });
        if (req.method === "HEAD" || req.method === "GET") return new Response(null, { status: 204, headers: { "x-ask-history-turns": String(askHistoryTurns(askCfg)) } }); // probe: the site shows its ask button, and the depth of the history
        if (req.method !== "POST") return new Response(null, { status: 405 });
        // a browser always sends Origin on a POST fetch: no Origin is a script, not the site
        if (!req.headers.get("origin") || !sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403 });
        const body = await req.json().then((b: { q?: unknown; history?: unknown; spaces?: unknown }) => b ?? {}, () => ({} as { q?: unknown; history?: unknown; spaces?: unknown }));
        const q = body.q;
        if (typeof q !== "string" || !q.trim() || q.length > MAX_QUESTION) return Response.json({ error: `expected { q } (1 to ${MAX_QUESTION} characters)` }, { status: 400 });
        // more than this space: the spaces the visitor asked for and may see (several of them, or `all`, for someone signed in), read for this question only
        let scope: string[] | undefined;
        if (body.spaces !== undefined) {
          const asked = body.spaces === "all" ? "all" : Array.isArray(body.spaces) && body.spaces.length <= 40 && body.spaces.every((s) => typeof s === "string") ? (body.spaces as string[]) : undefined;
          if (!asked || !reach) return Response.json({ error: 'expected spaces: a list of space names, or "all"' }, { status: 400 });
          const names = await reach(req, asked);
          if (names instanceof Response) return names;
          if (!names.length) return Response.json({ error: "none of these spaces can be read" }, { status: 400 });
          scope = names.length === 1 && names[0] === base.replace(/^\/s\//, "") ? undefined : names; // this space alone is the ordinary question
        }
        if (busy.asking) return Response.json({ error: "a question is already being answered" }, { status: 429 });
        busy.asking = true;
        srv.timeout(req, 0); // an agent answer outlasts Bun's 10 s idle timeout
        const across = scope && await spaceTitles(instanceRoot(root), scope); // titles of the spaces this question reads, for the links of the answer
        const home = base.replace(/^\/s\//, "");
        const answer = async (stream?: AskStream) => {
          const { md, core } = await (o.ask ?? agentAsk)(root, q.trim(), turnsOf(body.history, askHistoryTurns(askCfg)), stream, scope);
          if (across) return { ...askAnswerSpaces(md, across, home), md, retained: [], related: [], model: askModel(askCfg) ?? askClient(askCfg) };
          const titles = new Map((await openWiki(root).pages()).map((p) => [p.path, String(p.fm.title ?? p.path)]));
          // the pages under the answer: retained and related are chosen by code (the judge), never by what the model wrote
          const ids = (refs?: { id: string }[]) => refs?.map((r) => r.id) ?? [];
          return { ...askAnswer(md, titles), md, retained: ids(core?.retained), related: ids(core?.related), model: askModel(askCfg) ?? askClient(askCfg) };
        };
        // the site reads the answer as it is written: one JSON event per line (step, delta, draft, reset, then done with the payload below, or error)
        if (req.headers.get("accept")?.includes("application/x-ndjson")) {
          const enc = new TextEncoder();
          const known = new Map((await openWiki(root).pages()).map((p) => [p.path, String(p.fm.title ?? p.path)]));
          let ctrl: ReadableStreamDefaultController<Uint8Array>;
          const left = new AbortController(); // the client left: the run stops (it would be paid for nobody) and frees the lock as it settles
          const send = (e: object) => { if (!left.signal.aborted) try { ctrl.enqueue(enc.encode(`${JSON.stringify(e)}\n`)); } catch { /* the client is gone */ } };
          // the text so far, drawn as the final answer is (same renderer, so already sanitized), at most every 200 ms and always the last state
          let draft = "", timer: ReturnType<typeof setTimeout> | undefined;
          const flush = () => { timer = undefined; try { send({ t: "draft", segments: across ? answerSegments(draftMarkdown(draft), new Map(), true, across) : answerSegments(live.draft?.(draft) ?? draftMarkdown(draft), known, true) }); } catch { /* half-written Markdown: the next draft will do */ } };
          const live: AskStream = {
            text: (text) => { draft += text; send({ t: "delta", text }); timer ??= setTimeout(flush, 200); },
            reset: () => { draft = ""; clearTimeout(timer); timer = undefined; send({ t: "reset" }); },
            step: (name, args) => send({ t: "step", step: stepOf(name, args, known, across || undefined) }),
            signal: left.signal,
            log: say,
          };
          const out = new ReadableStream<Uint8Array>({
            start(c) {
              ctrl = c;
              void answer(live).then(
                (r) => send({ t: "done", ...r }),
                (e) => { say(left.signal.aborted ? "ask: aborted, the client left" : `ask: ${(e as Error).message}`); send({ t: "error", error: (e as Error).message }); },
              ).finally(() => { clearTimeout(timer); busy.asking = false; try { c.close(); } catch { /* already cancelled */ } });
            },
            cancel() { left.abort(); clearTimeout(timer); },
          });
          return new Response(out, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no" } });
        }
        try {
          return Response.json(await answer({ signal: req.signal, log: say }));
        } catch (e) {
          if (req.signal.aborted) { say("ask: aborted, the client left"); return new Response(null, { status: 499 }); }
          say(`ask: ${(e as Error).message}`);
          return Response.json({ error: (e as Error).message }, { status: 500 });
        } finally { busy.asking = false; }
      }
      if (url.pathname === "/share" || url.pathname.startsWith("/share/")) {
        const why = req.method === "POST" && url.pathname === "/share/api" ? readOnly() : undefined;
        if (why) return new Response(why, { status: 409 }); // a share is a write: the phone keeps it and says why
        const full = new URL(req.url).pathname; // what this site is mounted under (`/s/<space>`, or nothing): the share app's links and API stay inside it
        return shareRoute(req, deliver, full.slice(0, full.length - url.pathname.length));
      }
      if (url.pathname === "/api/sync" && req.method === "POST") {
        if (!loopback(req, srv)) return new Response(null, { status: 403 });
        try { await site.sync(); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 500 }); }
        return Response.json({ ok: true }); // pulled; the rebuild is queued, not finished (the site is swapped when it ends)
      }
      if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
      const f = fileFor(current!, url.pathname);
      if (f) return new Response(Bun.file(f));
      const nf = join(current!, "404.html");
      if (o.data === "api") { // a missing asset or API path is a plain 404, not the shell
        if (existsSync(nf) && clientRoute(url.pathname, siteDb.get()?.db)) return new Response(Bun.file(nf), { headers: { "content-type": "text/html; charset=utf-8" } });
        if (/^\/(?:api|_app)\/|\.[^/]+$/.test(url.pathname) && !/^\/wiki\//.test(url.pathname)) return notFound();
      }
      return new Response(existsSync(nf) ? Bun.file(nf) : "Not found", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    },
  };
  return site;
}

/** The CI's direct call only: loopback, and not through the reverse proxy (same host, so loopback too, but it carries x-forwarded-*). */
const loopback = (req: Request, srv: Server<undefined>) =>
  /^(127\.|::1$|::ffff:127\.)/.test(srv.requestIP(req)?.address ?? "") && !req.headers.has("x-forwarded-for") && !req.headers.has("x-forwarded-host");

const notFound = () => new Response("Not found", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
const noStore = { "cache-control": "no-store" };

export async function serve(root: string, opts: ServeOpts) {
  const o: ServeOpts = { ...opts, data: opts.data ?? "api" }; // api is the default; `--data static` is the way back
  const say = o.say ?? console.log;
  // one change at a time (pull, write, commit, push): git and the files are shared
  // ponytail: one queue (and one "question at a time") for every space of the instance, a monorepo has one git index; per space when it hurts
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T> | T): Promise<T> => { const r = queue.then(f); queue = r.catch(() => {}); return r; };
  // the exports have their own queue (a build is long: it must not hold up the pulls and commits of `serial`)
  let exportQueue: Promise<unknown> = Promise.resolve();
  const exports = <T>(f: () => Promise<T> | T): Promise<T> => { const r = exportQueue.then(f); exportQueue = r.catch(() => {}); return r; };
  const shared: Shared = { say, serial, exports, busy: { asking: false, judging: false, compiling: false } };
  // multi-space instance (a `spaces/` folder): every space under /s/<name>/, the accounts and /api/spaces at the root. Otherwise one site, at the root.
  const multi = isMultiSpace(root), sites = new Map<string, Site>(), creating = new Set<string>();
  let previous: number | undefined;
  const accounts = accountRoute({
    root, say, config: () => loadConfig(root),
    titles: async (space) => multi && !space ? new Map() : new Map((await openWiki(space ? spaceRoot(root, space) : root).pages()).map((p) => [pageId(p.path), String(p.fm.title ?? p.path)])),
  });
  /** Why a write to this space is refused now (it is read-only), else undefined; a store that fails refuses too. */
  const readOnlyOf = (name: string) => () => { try { return getSpace(accounts.store(), name)?.read_only ? readOnlyMessage(name) : undefined; } catch { return `space ${name}: the accounts' store failed, nothing is written.`; } };
  /** Who may use the routes that spend tokens or write (`/api/compile`): someone signed in and, in a multi-space instance, a member of the space (open or private: seeing is not enough). Whatever is not sure is a refusal. */
  const writerOf = (name: string): Writer => async (req) => {
    try {
      const user = await accounts.userOf(req);
      if (!user) return Response.json({ error: "not signed in" }, { status: 401, headers: noStore });
      if (!name || memberRole(accounts.store(), name, user.id)) return;
      return Response.json({ error: "only the members of this space may do that" }, { status: 403, headers: noStore });
    } catch { return Response.json({ error: "cannot tell who you are: nothing is done" }, { status: 403, headers: noStore }); }
  };
  // the spaces a question or a search across may read: decided once `may` and `visible` exist (below); the sites are mounted before
  let scopeOf: Reach = async () => new Response(null, { status: 404 });
  const reach: Reach = (req, asked) => scopeOf(req, asked);
  const mount = (name: string) => makeSite(spaceRoot(root, name), o, shared, `/s/${name}`, readOnlyOf(name), reach, writerOf(name));
  if (multi) {
    for (const name of listSpaces(root)) {
      const site = await mount(name);
      try { await site.start(); sites.set(name, site); } catch (e) { site.stop(); say(`space ${name}: ${(e as Error).message}`); }
    }
    if (!sites.size) throw new Error("no space to serve: cortex space add <name> first.");
  } else {
    sites.set("", await makeSite(root, o, shared, "", () => readOnlyReason(root), undefined, writerOf(""))); // a space served alone (--space) is still read-only if it is set so
    previous = await sites.get("")!.start();
  }

  /**
   * Who may see a space: anyone for an open one (no row in `spaces` is open), its members for a private one. Whatever is not sure is a no:
   * a private space stays hidden when the store fails, when sign-in is not configured (nobody can be a member) or when cortex.json is broken.
   */
  const access = async (name: string, req: Request): Promise<"ok" | "denied" | "error"> => {
    try {
      const store = accounts.store();
      if (spaceVisibility(store, name) === "open") return "ok";
      const user = await accounts.userOf(req);
      return user && memberRole(store, name, user.id) ? "ok" : "denied";
    } catch { return "error"; }
  };
  const may = async (name: string, req: Request) => (await access(name, req)) === "ok";
  const visible = async (req: Request) => { const out: string[] = []; for (const n of sites.keys()) if (await may(n, req)) out.push(n); return out; };
  /**
   * The spaces one request may read when it names several (a search across, a question): `all`, or the names asked for. More than one space (or all) is for
   * someone signed in, decided on what was asked, before anything is checked; a single named space is that space's own, open or private as it is. Each
   * is checked with `may`: a space the visitor may not see, one that does not exist and an archived one (not mounted) are silently left out.
   */
  scopeOf = async (req, asked) => {
    const every = asked === "all";
    if ((every || asked.length > 1) && !(await accounts.userOf(req))) return Response.json({ error: "not signed in" }, { status: 401, headers: noStore });
    const out: string[] = [];
    for (const n of every ? await visible(req) : asked) if (sites.has(n) && (every || await may(n, req))) out.push(n);
    return out;
  };
  /** The space the paths of the site from before the spaces lead to: `default_space`, else the only space (the CLI's rule). */
  const defaultSpace = async () => {
    const def = await loadConfig(root).then((c) => c.default_space, () => undefined);
    return typeof def === "string" && sites.has(def) ? def : sites.size === 1 ? [...sites.keys()][0] : undefined;
  };
  /** The default space, when the visitor may see it and its build has this path: a file (`/wiki/x/` is wiki/x/index.html) or, in api mode, a client route; else undefined. */
  const legacyTarget = async (req: Request, url: URL) => {
    const name = await defaultSpace();
    return name && sites.get(name)?.has(url.pathname) && await may(name, req) ? name : undefined;
  };
  /** The space `/` leads to: `default_space` if the visitor may see it, else the first they may. */
  const landing = async (names: string[]) => { const def = await loadConfig(root).then((c) => c.default_space, () => undefined); return def && names.includes(def) ? def : names[0]; };

  /** Who may create a space: any signed-in person with `site_spaces.create: "anyone"`; by default only someone who already owns a space (the first owner is named with `cortex space member <name> add <user> --role owner`). */
  const mayCreate = async (user: User) => {
    try { return (await loadConfig(root)).site_spaces?.create === "anyone" || ownsASpace(accounts.store(), user.id); } catch { return false; }
  };

  /** `POST /api/spaces`: a signed-in visitor creates a space they alone can see, and gets its URL once its first build is served. */
  const createSpace = async (req: Request): Promise<Response> => {
    if (!req.headers.get("origin") || !sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403, headers: noStore });
    if (!(await accounts.configured())) return Response.json({ error: "sign-in is not configured: spaces are created with cortex space add." }, { status: 403, headers: noStore });
    const user = await accounts.userOf(req);
    if (!user) return Response.json({ error: "not signed in" }, { status: 401, headers: noStore });
    if (!(await mayCreate(user))) return Response.json({ error: "creating a space is for the owners of a space (site_spaces.create in cortex.json)." }, { status: 403, headers: noStore });
    const body = await req.json().then((b: Record<string, unknown> | null) => b ?? {}, () => ({} as Record<string, unknown>));
    const { name } = body, bad = (error: string) => Response.json({ error }, { status: 400, headers: noStore });
    if (typeof name !== "string" || !SPACE_NAME.test(name) || "schema" in body) // a schema is never a path from the web
      return bad("expected { name, title?, content? }: a name of lowercase letters, digits and dashes (40 at most, starting with a letter or digit); content, if any, is a list of resources and notes.");
    const title = body.title === undefined ? undefined : checkTitle(body.title), kind = body.content == null ? undefined : checkContent(body.content);
    if (title && "error" in title) return bad(title.error);
    if (kind && "error" in kind) return bad(kind.error);
    const content = kind?.content;
    if (sites.has(name) || creating.has(name) || existsSync(spaceRoot(root, name))) return Response.json({ error: `space ${name} already exists.` }, { status: 409, headers: noStore });
    const store = accounts.store();
    if (getSpace(store, name)?.archived_at) return Response.json({ error: `space ${name} is archived: restore it, or pick another name.` }, { status: 409, headers: noStore });
    creating.add(name);
    let site: Site | undefined;
    try {
      await addSpace(root, name, undefined, { content }); // what `cortex space add` does
      forgetSpace(store, name); // nothing of an earlier space of that name carries over
      setSpace(store, name, { visibility: "private", ...(title && { title: title.title }) });
      addSpaceMember(store, name, user.id, "owner");
      site = await mount(name);
      await site.start();
      sites.set(name, site);
    } catch (e) {
      site?.stop(); rmSync(spaceRoot(root, name), { recursive: true, force: true }); forgetSpace(store, name);
      if (content) await readConfig(root).then((c) => { delete (c.spaces as Record<string, unknown> | undefined)?.[name]; return writeConfig(configFile(root), c); }).catch(() => {});
      say(`space ${name}: ${(e as Error).message}`);
      return Response.json({ error: `the space could not be created: ${(e as Error).message}` }, { status: 500, headers: noStore });
    } finally { creating.delete(name); }
    say(`space ${name} created for ${user.name ?? user.id}`);
    if (o.sync) await serial(async () => commitAndPush(root, `space: add ${name}`, await addedPaths(root, name, content && recordable(content)))).catch((e) => say(`space ${name}: not committed: ${(e as Error).message}`));
    return Response.json({ name, url: `/s/${name}/` }, { status: 201, headers: noStore });
  };

  /**
   * The invitation flow, at the root. The page that accepts it is the site's own (`/s/<name>/account/invite/?token=…`, its route
   * `account/invite`), served here before the visibility check: the token, validated first, is what lets a non-member in. They also need the
   * site's files (`/_app/…`, icons, fonts) to run it, and those sit behind the same check: a valid token puts a short-lived, path-scoped
   * cookie on the browser that lends them (`invited`), re-validated each time; the pages and the data of the space stay closed. The page is
   * no-store and `no-referrer` (the link is the secret). A link of the earlier form, `/s/<name>/invite/<token>`, leads there.
   * Also: `POST /api/invites/<token>/accept`, `GET /api/spaces/archived`, `POST /api/spaces/<name>/restore`.
   */
  const INVITE_COOKIE = "cortex_invite", INVITE_PAGE = /^\/s\/([a-z0-9][a-z0-9-]*)\/account\/invite\/$/, TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
  const lent = /^\/(_app\/|fonts\/|favicon[^/]*$|apple-touch-icon\.png$)/; // the files of the site's shell, nothing of the wiki
  const invitedTo = (token: string | undefined | null, name: string) => {
    try { return !!token && TOKEN.test(token) && sites.has(name) && inviteSpace(accounts.store(), token, Date.now()) === name; } catch { return false; /* closed */ }
  };
  const inviteHeaders = { ...noStore, "referrer-policy": "no-referrer" };
  /** Whether this request, refused by the visibility check, is a GET of a file of the site's shell made with the cookie of a valid invitation. */
  const invited = (req: Request, name: string, path: string) =>
    (req.method === "GET" || req.method === "HEAD") && lent.test(path) && invitedTo(/(?:^|;\s*)cortex_invite=([A-Za-z0-9_-]+)/.exec(req.headers.get("cookie") ?? "")?.[1], name);

  const invitations = async (req: Request, url: URL, srv: Server<undefined>): Promise<Response | undefined> => {
    const get = req.method === "GET" || req.method === "HEAD";
    const old = /^\/s\/([a-z0-9][a-z0-9-]*)\/invite\/([A-Za-z0-9_-]{16,128})$/.exec(url.pathname);
    if (old && get) return invitedTo(old[2], old[1]!) ? new Response(null, { status: 302, headers: { ...inviteHeaders, location: `/s/${old[1]}/account/invite/?token=${old[2]}` } }) : notFound();
    const page = INVITE_PAGE.exec(url.pathname), token = url.searchParams.get("token");
    if (page && get && invitedTo(token, page[1]!)) {
      const res = await sites.get(page[1]!)!.fetch(req, srv, new URL("/account/invite/", url));
      if (res.status !== 200) return notFound(); // the site has no such page (built before it existed)
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(inviteHeaders)) headers.set(k, v);
      const secure = url.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
      headers.append("set-cookie", `${INVITE_COOKIE}=${token}; Path=/s/${page[1]}/; Max-Age=900; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
      return new Response(res.body, { status: 200, headers });
    }
    const accept = /^\/api\/invites\/([A-Za-z0-9_-]{16,128})\/accept$/.exec(url.pathname);
    if (accept) {
      if (req.method !== "POST") return new Response(null, { status: 405 });
      if (!req.headers.get("origin") || !sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403, headers: noStore });
      const user = await accounts.userOf(req);
      if (!user) return Response.json({ error: "not signed in" }, { status: 401, headers: noStore });
      try {
        const store = accounts.store(), space = inviteSpace(store, accept[1]!, Date.now());
        const joined = space && sites.has(space) ? acceptInvite(store, accept[1]!, user.id, Date.now()) : undefined;
        if (joined) return Response.json({ space: joined.space, role: joined.role, url: `/s/${joined.space}/` }, { headers: noStore });
      } catch (e) { say(`invitation: ${(e as Error).message}`); }
      return Response.json({ error: "this invitation is not valid" }, { status: 404, headers: noStore });
    }
  };

  const archived = async (req: Request, url: URL): Promise<Response | undefined> => {
    const restore = /^\/api\/spaces\/([a-z0-9][a-z0-9-]*)\/restore$/.exec(url.pathname);
    if (url.pathname !== "/api/spaces/archived" && !restore) return;
    const user = await accounts.userOf(req);
    if (url.pathname === "/api/spaces/archived") {
      if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
      if (!user) return Response.json({ error: "not signed in" }, { status: 401, headers: noStore });
      const config = await loadConfig(root).catch(() => ({} as Config)); // `spaces.<name>` stays in cortex.json while the space is archived
      const rows = archivedSpaces(accounts.store(), user.id).map((r) => ({ name: r.name, title: r.title, content: contentOf(config, r.name), archived_at: new Date(r.archived_at).toISOString() }));
      return Response.json({ archived: rows }, { headers: noStore });
    }
    const name = restore![1]!;
    if (req.method !== "POST") return new Response(null, { status: 405 });
    if (!req.headers.get("origin") || !sameOrigin(req.headers)) return Response.json({ error: "cross-origin request refused" }, { status: 403, headers: noStore });
    if (!user) return Response.json({ error: "not signed in" }, { status: 401, headers: noStore });
    const store = accounts.store();
    if (!getSpace(store, name)?.archived_at || memberRole(store, name, user.id) !== "owner") return Response.json({ error: "not found" }, { status: 404, headers: noStore });
    if (sites.has(name) || creating.has(name) || existsSync(spaceRoot(root, name))) return Response.json({ error: `a space ${name} exists now: nothing is restored over it.` }, { status: 409, headers: noStore });
    creating.add(name);
    let site: Site | undefined;
    try {
      await serial(() => restoreSpace(root, name, o.sync));
      site = await mount(name);
      await site.start();
      sites.set(name, site);
    } catch (e) {
      site?.stop();
      say(`space ${name}: restore failed: ${(e as Error).message}`);
      await archiveSpace(root, name, false).catch(() => {}); // back where it was: the space is not left half served
      return Response.json({ error: `the space could not be restored: ${(e as Error).message}` }, { status: 500, headers: noStore });
    } finally { creating.delete(name); }
    say(`space ${name} restored for ${user.name ?? user.id}`);
    return Response.json({ name, url: `/s/${name}/` }, { headers: noStore });
  };

  /**
   * `GET /api/search?q=…&spaces=a,b|all` at the root: the site's own search (operators included, no judge) in each requested space the visitor may
   * see, fused by `fuseSpaces`, every hit with its `space`. A space they may not see (or that does not exist) is dropped without a word. Looking
   * into more than one space is for a signed-in person (decided on what was asked, before anything is checked): a single named space is the
   * space's own search, open or private as it is.
   */
  const searchAcross = async (req: Request, url: URL): Promise<Response> => {
    if (req.method === "HEAD") return new Response(null, { status: 204, headers: noStore });
    if (req.method !== "GET") return new Response(null, { status: 405, headers: noStore });
    const asked = url.searchParams.get("spaces") ?? "", every = asked === "all", names = every ? [] : [...new Set(asked.split(",").map((s) => s.trim()).filter(Boolean))];
    const q = url.searchParams.get("q") ?? "", limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("limit"))) || LIMITS.searchLimit, 1), LIMITS.searchMaxLimit);
    if (!q.trim() || q.length > LIMITS.searchQueryChars) return Response.json({ error: `expected q (1 to ${LIMITS.searchQueryChars} characters)` }, { status: 400, headers: noStore });
    if (!every && !names.length) return Response.json({ error: "expected spaces=a,b or spaces=all" }, { status: 400, headers: noStore });
    const targets = await scopeOf(req, every ? "all" : names);
    if (targets instanceof Response) return targets;
    const lists = await Promise.all(targets.map(async (space) => {
      try { return { space, hits: ((await searchSite(spaceRoot(root, space), q, { limit, trust: true })).body.hits ?? []) as SearchHit[] }; }
      catch (e) { say(`search in ${space}: ${(e as Error).message}`); return { space, hits: [] as SearchHit[] }; } // one broken space does not hide the others
    }));
    const hits = fuseSpaces(lists, limit).map(({ space, id, title, type, extract, match, status, verified, needsReview }) => ({ space, id, title, type, extract, match, status, verified, needsReview }));
    return Response.json({ hits, spaces: targets }, { headers: noStore });
  };

  const admin = spaceAdmin({ root, say, store: accounts.store, userOf: accounts.userOf, sameOrigin, serial, sync: o.sync, unmount: async (name) => { const site = sites.get(name); sites.delete(name); await site?.halt(); }, rebuild: (name) => sites.get(name)?.rebuild() });

  const handle = async (req: Request, srv: Server<undefined>, url: URL): Promise<Response> => {
      const account = await accounts(req);
      if (account) return account;
      if (!multi) return sites.get("")!.fetch(req, srv, url);
      const flow = await invitations(req, url, srv) ?? await archived(req, url);
      if (flow) return flow;
      if (url.pathname === "/api/search") return searchAcross(req, url);
      if (url.pathname === "/api/spaces") {
        if (req.method === "POST") { srv.timeout(req, 0); return createSpace(req); } // the first build of the space outlasts Bun's 10 s idle timeout
        if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
        const names = await visible(req);
        const info = (name: string) => { try { return getSpace(accounts.store(), name); } catch { return undefined; } };
        const config = await loadConfig(root).catch(() => ({} as Config));
        return Response.json({ spaces: names.map((name) => { const row = info(name); return { name, title: row?.title ?? null, read_only: row?.read_only ?? false, content: contentOf(config, name) }; }), canCreate: await (async () => { const user = await accounts.userOf(req); return !!user && (await accounts.configured()) && (await mayCreate(user)); })(), default: (await landing(names)) ?? null }, { headers: noStore });
      }
      const at = /^\/s\/([a-z0-9][a-z0-9-]*)(\/.*)?$/.exec(url.pathname);
      if (at) {
        const name = at[1]!, site = sites.get(name);
        // one line per 404 under /s/<name>/, saying which branch answered: the service worker of a space has been seen failing, and these four look alike from outside
        const miss = (why: string) => { say(`404 ${req.method} ${url.pathname}: ${why}`); return notFound(); };
        if (!site) return miss("no such site (unknown, archived, or not mounted yet)");
        const allowed = await access(name, req);
        if (allowed !== "ok" && !invited(req, name, at[2] ?? "")) return miss(allowed === "error" ? "the accounts' store failed (closed)" : "not allowed to see this space"); // a space the visitor may not see is a space that does not exist
        if (allowed !== "ok") return site.fetch(req, srv, Object.assign(new URL(url), { pathname: at[2]! })); // the shell of the site, lent to someone who holds an invitation
        if (!at[2]) return new Response(null, { status: 302, headers: { location: `/s/${name}/${url.search}` } });
        const managed = await admin(req, name, at[2]) ?? await accounts(req, { space: name, path: at[2] });
        if (managed) return managed;
        const inner = new URL(url);
        inner.pathname = at[2];
        const res = await site.fetch(req, srv, inner);
        if (res.status === 404) say(`404 ${req.method} ${url.pathname}: not a file nor a route of the site (build in use: ${site.current() ?? "none"})`);
        return res;
      }
      if (url.pathname === "/") {
        const to = await landing(await visible(req));
        return to ? new Response(null, { status: 302, headers: { location: `/s/${to}/`, ...noStore } }) : notFound();
      }
      // the phone's share target: a stable URL, it delivers to the default space
      if (url.pathname === "/share" || url.pathname.startsWith("/share/")) {
        const to = await landing(await visible(req));
        return to ? sites.get(to)!.fetch(req, srv, url) : notFound();
      }
      if (url.pathname === "/api/sync" && req.method === "POST") {
        if (!loopback(req, srv)) return new Response(null, { status: 403 });
        try { for (const site of sites.values()) await site.sync(); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 500 }); }
        return Response.json({ ok: true });
      }
      // the worker the root site installed in browsers (scope `/`): replaced by one that removes itself and its caches (src/legacy-worker.ts)
      if (url.pathname === "/service-worker.js" && (req.method === "GET" || req.method === "HEAD")) return legacyWorker();
      // a path of the site from before the instance had spaces (a bookmark, a link shared as `/wiki/<id>/`, `/search/?q=…`): the page of the
      // default space that has it, for a visitor who may see that space. Not the API (`/api/*` is the instance's, never a site's), not a path
      // that is no page of it: those stay a 404, as does a default space the visitor may not see.
      if ((req.method === "GET" || req.method === "HEAD") && !url.pathname.startsWith("/api/")) {
        const to = await legacyTarget(req, url);
        if (to) return new Response(null, { status: 301, headers: { location: `/s/${to}${url.pathname}${url.search}`, ...noStore } });
      }
      return notFound();
  };
  const server = Bun.serve({
    port: o.port,
    // the mobile app's WebView is another origin: CORS for its origins on the API (app-api.ts), and the version it checks before it signs in
    async fetch(req, srv) {
      const url = new URL(req.url), app = isApiPath(url.pathname) ? appOrigin(req.headers) : undefined;
      if (app && req.method === "OPTIONS") return preflight(app);
      const res = url.pathname === "/api/version" ? versionRoute(req) : await handle(req, srv, url);
      return app ? withCors(res, app) : res;
    },
  });
  const where = multi ? ` (${sites.size} space${sites.size > 1 ? "s" : ""}: ${[...sites.keys()].join(", ")})` : "";
  say(`cortex serve: http://localhost:${server.port}${where}${o.sync ? " (sync: pull before, commit and push after each review)" : ""}${previous === undefined ? "" : ` (serving the build of ${new Date(previous).toISOString()} while the site is rebuilt)`}`);
  void searchInfo().then((i) => say(`search: SQLite ${i.sqlite} (${i.library}), sqlite-vec ${i.knn ? i.vec : "not loaded (nearest neighbours in JS)"}`), () => {});
  const stop = server.stop.bind(server);
  server.stop = (force?: boolean) => { for (const s of sites.values()) s.stop(); return stop(force); };
  return server;
}
