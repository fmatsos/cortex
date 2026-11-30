# Site data API: `site.db` and `/api/site`

Status: **accepted 2026-11-30** with the recommendations of section 7 (seam: universal loads plus static mirror; sync: `revs` manifest; `serve` builds in api mode). Implementation follows the rollout of section 6. Numbers marked *measured* come from this repo (Bun 1.4.4, SQLite 3.53.4, Linux); *synthetic* means a generated wiki (see 5); *estimate* and *unverified* are said as such.

**Problem.** The export writes whole JSON files that browsers or `serve` load whole: `data.json` 4.7 MB, `search-index.json` 1.5 MB, `graph.json` 369 KB for 366 pages (about 13, 4, 1 KB per page, user's instance). Linear: about 130, 40, 10 MB at 10 000 pages. The Capacitor app must not download them.

**Decided** (from you): per-space derived `<space>/.cortex/site.db` written by `cortex export`; `accounts.db` unchanged; `search.db` untouched; a small versioned read API from `cortex serve` over `site.db`; static export keeps working from the same model; markdown in git stays the truth.

## 1. Inventory

Files written by `exportSite` (src/export.ts) into `.cortex/site-data/`, all from one in-memory model (`buildSiteDataCtx`):

| File | Content | Read by | Computed in the browser today |
|---|---|---|---|
| `data.json` | pages (meta, sanitized `html`, `md`, sources, notes, toc, backlinks, related), tags, log, locale, features | `server/data.ts` at build, never the browser | nothing (all at build) |
| `graph.json` | nodes (x, y, community, degree), directed links, communities, continents, per-page Voronoi cells | browser (`graph-view`, `journey-session`), build (home degrees) | filters, degree per filter, label placement, `packBoxes` repack, sigma render |
| `search-index.json` | docs with full text, inverted `terms`, `vocab` | browser (`search-client.loadEngine`): search page, palette, home favourites, assistant id-to-title map | all ranking (inverted index, Fuse on words), operators (`query.ts`), facet counts, suggestions, highlight, `is:fav` |
| `paths.json`, `maintenance.json`, `build.json` | reading paths, upkeep summary, export date | build (`paths-data.ts`, `footer.json`) | none (nav read by browser via `/paths.json`) |
| `footer.json`, `paths.json` (routes) | figures, path nav | browser (layout, article) | none |
| per-page `__data.json` | what each `+page.server.ts` returns (the wiki route no longer has one since step 2: its data is the mirror file `api/site/pages/<id>.json`) | browser on client navigation, service worker, `journey-session.preloadData` | see below |

Routes (all `prerender = true`, `trailingSlash = always`):

| Route | Load (server) | Data | Browser work on top |
|---|---|---|---|
| `/` | `+page.server.ts` | seed counts, 30 featured, 60 facts, 12 log entries, hubs, recent, people; reads `graph.json` for degrees | daily pick, brief merging (`news.ts`), favourites |
| `/wiki/[...path]` | yes | whole page + `shared` (computed over all pages) | `?q=` highlight, path prev/next from `paths.json` |
| `/search` | seed only | counts, top tags, examples | whole search (needs `search-index.json`) |
| `/graph` | none | none (fetches `graph.json`) | everything |
| `/tags` | yes | all tags with counts | filter, sort |
| `/log` | yes | **whole journal** | filter, local search on `search`, slices of 20 |
| `/changes` | yes (`changesOf`, capped 300) | changes | "since last visit" watermark |
| `/review` | yes (`reviewQueue`, uncapped) | queue | session memory |
| `/paths`, `/paths/[slug]` | yes | paths | none |
| `/maintenance` | yes | whole upkeep lists (orphans, broken, stale, uncapped) | none |
| `account*`, `add`, `queue`, `server` | none | live `/api/*` (accounts, compile, instance check) | n/a |
| `activity`, `help`, `design-system` | none | no data load (only opened for their imports, not read in detail) | n/a |

Findings: `md` is 8.5 of 21 KB per synthetic page (about 40 percent of `data.json`) and is only used by "Copy the Markdown" and journey export. `related()` is quadratic (see 5). `searchSite` (src/search-api.ts) calls `openWiki(root)` per request and the memo lives for that call, so each search re-reads and parses every wiki file (`w.pages()`: 288 ms at 10 000 synthetic pages, *measured*).

## 2. `site.db`

**Location and roles.** `<spaceRoot>/.cortex/site.db`, one per space (a multi-space instance has `spaces/<n>/.cortex/site.db`). Disposable: delete it and the next export recreates it. Separate from `search.db` because vectors are expensive to rebuild and `site.db` is cheap; separate from `accounts.db` because that one is authoritative.

**Not stored:** search index (text, `terms`, `vocab`: `/api/search` serves search), embeddings and FTS (search.db), `raw/` bodies, titles and paths (only `url`, `partial`, note flags already in the model), conversations, journeys, memberships, favourites (account store or browser), frontend version, service-worker manifest, footer figures (derived from `meta`).

Schema v1 (`PRAGMA user_version = 1`, `application_id` set; text primary keys are `WITHOUT ROWID`):

| Table | Columns | Indexes / notes |
|---|---|---|
| `meta` | `key` PK, `value` | `schema`, `build_id`, `content_hash`, `generated_at`, `locale`, `content_lang`, `features` (json), `content` (json), `space`, counts, `graph_cell`, upkeep scalars (`raw_pending`, `raw_late`, `raw_late_days`, `stale_days`, `review`) |
| `pages` | `id` PK, `seq` (title-collation order of today's `pages[]`), `type`, `title`, `title_fold`, `description`, `status`, `verified_by`, `verified_at`, `generated_by`, `generated_at`, `stale_after`, `needs_review`, `partial`, `from_notes`, `degree`, `modified_at`, `created_at`, `review` ('never', 'modified', null), `review_seq`, `rev` | `(type, seq)`, `(degree DESC, id)`, `(modified_at DESC, id)`, `(review_seq)` partial, `(title_fold)`; `modified_at`/`created_at`/`review*` come from `changesOf` and `reviewQueue`, run at export |
| `page_body` | `id` PK, `html`, `md`, `toc` json, `notes` json | big columns isolated so list scans never touch them |
| `page_sources` | `page_id`, `n`, `source_id`, `title`, `url`, `via_page_id`, `partial`, `note` | PK `(page_id, n)`, index `(source_id)` (replaces `sharedSources`) |
| `related` | `page_id`, `rank`, `related_id`, `reasons` json | PK `(page_id, rank)`: stored, not derivable cheaply |
| `links` | `src`, `dst` | directed, PK `(src, dst)`, index `(dst, src)`; backlinks = `dst`; `mutual` computed (reverse exists), merged and oriented as `graphLinks` |
| `tags`, `page_tags` | `tag` PK, `slug` unique, `count`; `(tag, page_id)` | PK `(tag, page_id)` with `INSERT OR IGNORE` (a tag repeated in one front matter would otherwise duplicate; `data.json` has that today), index `(page_id)` |
| `log` | `seq` PK (0 = newest), `at`, `kind`, `html`, `text`, `created`, `updated`, `search` | `(kind, seq)`; `search` kept for server-side `LIKE` (20 000 entries is a few ms) |
| `log_pages`, `log_sources` | `(seq, page_id, ord)`; `(seq, raw_id, page_id, named, ord)` | `(page_id, seq)` |
| `paths` | `slug` PK, `seq`, `title`, `goal`, `intro`, `steps` json | nav form derived (`toPathNav`) |
| `maintenance_items` | `kind` (orphan, broken, stale), `seq`, `page_id`, `detail` json | PK `(kind, seq)` |
| `graph_nodes` | `id` PK, `x`, `y`, `gx`, `gy`, `community`, `degree` | `(gx, gy, degree DESC)`: grid of `graph_cell` units. R-tree exists in this Bun SQLite (measured) but not verified on Homebrew SQLite (macOS), so a plain grid |
| `communities`, `continents`, `cells` | as `GraphData`; `cells(page_id PK, continent, points)` | cells fetched by page ids |

Prototype (*measured*, synthetic 10 000 pages): file 211 MB (about the size of `data.json`: `html` + `md` dominate); page by id 0.06 ms, keyset list of 50 0.04 ms, 1-hop neighbourhood 0.06 ms, tag counts 0.8 ms, unindexed scans under 1 ms. Queries are not the cost; size is. Storing `md` compressed is possible (`Bun.zstdCompressSync` exists), not measured.

**Writing.** One writer: `exportSite`. `writeSiteDb(file, model)` takes the objects already built for the JSON files (one model, two serializers: `data.json` etc. stay). Steps: write `site.db.tmp-<pid>` in `.cortex/`, `journal_mode = OFF`, `synchronous = OFF`, fixed `page_size`, one transaction, rows inserted in primary-key order, close, then **rename onto `site.db` at the very end of `exportSite`**, after the Vite build and `stampServiceWorker` succeeded. A failed build leaves the previous `site.db` (as `serve` keeps the previous site). The Vite build (static mirror, section 4) reads the **temp file**, whose path `exportSite` passes in `CORTEX_SITE_DB` as it does `CORTEX_SITE_DATA`; it never reads the published `site.db`, which would be absent on a first export and the previous one afterwards. No `-wal`/`-shm` (unlike `search.db`): the file is replaced, never updated.

**Reading.** `serve` opens `new Database(file, { readonly: true })`, keeps `(ino, build_id)`. It reopens (a) after each successful rebuild swap in `makeSite`, and (b) when `stat(file).ino` differs (an external `cortex export`, CI). An in-flight request keeps its old handle. `serve` never writes it, never migrates it.

**Version policy.** `SITE_DB_VERSION` is `user_version`. Reader seeing another value, or no file: `503 {code:"building"}` with `Retry-After`; serve's existing start-up rebuild produces the new file. Unlike `search.db` (self-rebuilds on open) the reader does not rebuild, to keep one writer. Cost: after an upgrade that bumps the version the API is unavailable until the export ends (minutes at scale). Bump rarely; additive changes (new nullable column, new table the reader tests for) do not bump.

**Reproducibility** (DESIGN 10 bis: same wiki, same bytes). Applies to `data.json` etc. unchanged (`generatedAt` stays in `build.json`, `SOURCE_DATE_EPOCH` honoured). For a SQLite file byte equality depends on the SQLite build (header carries its version; Bun upgrades change it), so it is not promised. Kept instead: (1) `content_hash` in `meta` = sha256 of every inserted row, canonical JSON, streamed by `writeSiteDb` in fixed table and key order, **excluding** `generated_at`, `content_hash`, `build_id`; (2) `build_id = content_hash[0..16]`; (3) tests compare `content_hash` and a canonical per-table dump of two exports (with `SOURCE_DATE_EPOCH` pinned), plus a non-gating byte comparison with the same library. The hash is clock-free except through `maintenance()`, which takes the export date `now` (late and stale thresholds): an unchanged wiki gives the same hash and a 304 between threshold crossings, not forever. The export does not read `search.db` or vectors: the `semantic` related reason (`RelatedReason`) is produced only by `src/extras.ts` (tools), never by `related()` used at export (grep), so `site.db` does not depend on embeddings. Per-page `rev` = hash of the page's whole payload (meta, body, sources, notes, toc, backlinks, related): it changes when a backlink appears even though the file did not, which is right for a client cache.

**As built (step 1a).** `writeSiteDb(file, model)` writes `<file>.tmp-<pid>` and returns it with `buildId` and `contentHash`; `publishSiteDb(tmp, file)` renames; `exportSite` passes the temp path in `CORTEX_SITE_DB` and renames after `stampServiceWorker`; `openSiteDb(file)` is the read-only open (`missing`, `invalid`, `version`). Differences from the text above, all from the real code: `tags.slug` is a plain index, not UNIQUE (`slugify` drops non-ASCII letters, so "C++" and "C#" share a slug and a UNIQUE would fail the export); `tags.count` counts distinct pages (as `page_tags`, unlike `data.json`); meta `links` is `graph.links.length` (a mutual pair once, as `build.json`) while the `links` table holds both directions; the counts in meta are flat keys (`pages`, `links`, `tags`, `log`, `paths`, `verified`), no `byType` (a query); meta has no `space` row for a legacy single wiki; `exportSite` removes stale `site.db.tmp-*` files (an export killed before it could clean up) once it holds the build lock; per-page `rev` is the first 16 hex digits of a sha256 and also covers degree, modified, created and review reason (what the card shows), not `review_seq`; `log_sources.named` is 1 when the text already names the source; `pages.modified_at`/`created_at` are epoch ms; `page_size` is 4096 and `graph_cell` 100 graph units; `log_pages` and `log_sources` (int composite keys) are also WITHOUT ROWID, and `log_sources` has the `(page_id, seq)` index too.

## 3. API contract (`API` v1)

**Mount.** Inside `makeSite.fetch`, next to `/api/search`: `/s/<space>/api/site/...` on a multi-space instance, `/api/site/...` on a single-space one (no root `/api/site` on a multi-space instance, like root `/api/search`). `GET`/`HEAD` only (405 otherwise). JSON, UTF-8. Every body carries `build`.

| Endpoint | Query | Response (payload next to `build`) |
|---|---|---|
| `meta` | | `{site:1, schema:1, generatedAt, space, locale, contentLang, features:{review,drafts}, content:[...], counts:{pages,links,tags,log,paths,verified,byType:{}}, limits:{}}`. Replaces `footer.json`, `build.json`, and the Vite defines `locale`/`features` (the app bundle is built from a fixture: these must be read at runtime) |
| `home` | | `{day, seed:{total,nbTags,types,tags,examples}, featured[30], facts[60], hubs[6], people[12], recent[6]}` (cards), log entries come from `log?limit=12` |
| `pages` | `type`, `tag`, `status`, `from_notes`, `review=never,modified`, `sort=title,degree,modified`, `limit` (50, max 200), `cursor` | `{items:[Card], next, total}`; `Card = {id,type,title,description,tags,status,verified?,needsReview,partial,degree,modified?}` |
| `pages` | `ids=a,b` (max 200 cards, 20 with `include=html`), `include=` | `{items, missing:[]}`: id-to-title for favourites, assistant, journey |
| `pages/<id>` (id has slashes) | `include=` among `html,md,toc,notes,sources,backlinks,related` (default all but `md`) | `{rev, page:{...Card, generated, stale_after, html, toc, notes, sources, backlinks, related}, shared:{relatedId:[source titles]}}`; 404 `page_not_found` |
| `revs` | `limit` (max 5000), `cursor` | `{items:[[id, rev]], next}`: the incremental sync, see below |
| `tags` | `limit` (500), `cursor` | `{items:[{tag,slug,count}], next}`; pages of a tag = `pages?tag=` |
| `log` | `kind`, `q`, `page=<id>`, `limit` (50), `cursor` | `{items:[LogEntryData minus search], next, kinds:{kind:count}}` |
| `changes` | `limit` (100, max 300) | `{items:[{id,title,type,modified,created?}]}` newest first |
| `review` | `limit`, `cursor` | `{enabled, items:[ReviewItem], next}` |
| `paths`, `paths/<slug>`, `path-nav` | | `PathData` list (no steps in the list), one path, `PathNavData[]` (today's `/paths.json`; `path-nav` is its own endpoint so no reading-path slug can collide) |
| `maintenance` | `limit` (50) | upkeep scalars plus counts and the first `limit` of each list; `maintenance/<orphans,broken,stale>?cursor` for the rest |
| `graph/overview` | | `{frame, continents (boxes, no cells), communities (top 300 by size, rest as `misc` count), hubs (top 200 nodes, links among them)}` |
| `graph/neighbourhood` | `id`, `depth` (1-2), `limit` (150, max 500) | `{nodes, links, truncated}`: BFS, kept by degree |
| `graph/area` | `x0,y0,x1,y1`, `limit` (500, max 2000) | `{nodes, links among them, cells, truncated}` via the grid index |
| `graph/nodes` | `ids=` (max 200) | nodes with cells (journey mode, selection panel) |
| `suggest`, `facets` | `q` | phase 2, shapes only sketched: titles by prefix, tag and filter values; counts by type/status/tag for the operator subset. Vocabulary terms are not in `site.db` (open question 8) |

Node = `{id,title,type,degree,x,y,community}` (`description`, `tags` with `include=`). Coordinates are in the **export frame**: the client still repacks continents (`packBoxes`) from `graph/overview` boxes and shifts nodes by community, as `graph-sigma.ts` does today. Links keep `{source,target,mutual?}`.

**Incremental sync (the app).** There is no change history in a rebuilt-from-scratch file, so a bare `updated_since` has nothing true to filter on (`generated_at` is front matter, not change time; backlinks change on pages whose file did not; deletions need tombstones). Two options:
- **B, recommended for v1: stateless manifest.** Client keeps `{id: rev}`. `If-None-Match: build` gives 304 when nothing changed; else `revs` (about 30 B per page, 300 KB at 10 000, paged), diff locally, fetch changed ids with `pages?ids=&include=html,md`. Deletions are ids absent from `revs`. No state, deterministic, survives loss of `site.db`.
- **A, later if the manifest hurts:** carry a monotonic `seq` per page from the previous `site.db` plus a tombstones table, `pages?updated_since=<seq>`. Needs the old file at export, `seq` outside `content_hash`, and a client full-resync when `build_id` lineage breaks.

**Pagination.** Opaque cursor = base64url `{k:[sort key..., id], b: build}`, keyset on `(seq|degree|modified, id)`, never offset. A cursor whose `b` is not the current build gets `409 {code:"stale_cursor", build}` (positions in title order shift between builds); the client restarts the list.

**Caching.** `ETag: W/"<build_id>-<cortex version>"` on every GET (same for all URLs: data only changes per build; the version part so that a server upgrade that changes a response shape on an unchanged wiki is not answered 304 forever; weak so compression keeps it valid), `If-None-Match` honoured with 304 before any query. `Cache-Control: private, no-cache` (private spaces, cookie or Bearer), `Vary: Authorization, Cookie` (`Origin` is added by `withCors`). No `immutable` URLs in v1.

**Errors.** `{error, code}` as the rest of serve: 400 `bad_request` (bad param, limit over max), 404 `not_found`/`page_not_found`, 405, 409 `stale_cursor`, 503 `building`.

**Access.** Nothing new: the mount already runs `access(name, req)` before `site.fetch` (cookie via `accounts.userOf`, Bearer accepted there); a space the visitor may not see answers 404. `/api/site/` is not in `lent` (invitation shell paths), so an invitation cookie never reaches it. A single-space instance has no check, like `/api/search` today.

**CORS.** `isApiPath` already matches `/s/<n>/api/`. Changes in `app-api.ts`: `withCors` also exposes `etag, retry-after` (today only `x-ask-history-turns`); `preflight` also allows `if-none-match` (a script-set conditional request is not CORS-safelisted; cache-added ones are not preflighted, so this matters when the app sets it itself).

**Compression.** serve has none (grep). Budgets below are uncompressed. Add a small in-process gzip/zstd for JSON over 1 KB when accepted (about 15 lines); synthetic page JSON gzips 2.2x (random words, real prose should do better; not measured).

**As built (step 1b).** `src/site-api.ts` holds the pure handlers `siteApi(db, url, { build })` (`url.pathname` is what the mount leaves, `/api/site/<endpoint>`), `src/site-api-route.ts` the HTTP side (reader, 405, 503, 304, gzip) and `makeSite` mounts it next to `/api/search`. Differences and choices where the text above is open, all from the real schema and code:
- **Errors and headers.** Every body, errors included, carries `build` (the 503 has none: there is no build). 405 and 503 are `{error, code}` too (`method_not_allowed`, `building`). `ETag` is set on the 200 and 304 answers only, not on an error. `Vary` is `Authorization, Cookie, Accept-Encoding` (`Origin` is added by `withCors`). The 304 is decided from the cached build id after one `stat` of the file, before the route is even matched, so an unknown path with the right validator is a 304 too. `HEAD` answers the `Content-Length` the `GET` would. gzip only (no zstd), JSON over 1 KB, when the request accepts it.
- **Reader.** `get()` runs at every request (one `stat`): a changed inode reopens, a missing file or a file of another version or application is 503 (a refused file is not reopened until its inode changes). A replaced handle is closed 30 s later, handlers being synchronous. After a rebuild swap `makeSite` calls it at once.
- **Limits left open by the table** (also published in `meta.limits`): `revs` 1000 by default, 5000 at most; `tags` 500 / 1000; `log` 50 / 200; `review` 100 / 500; `maintenance` 50 / 200 per list; `changes` 100 / 300; `pages` 50 / 200; `ids` 200, or 20 with `include=html` or `md`. A limit over its maximum, `limit=0` or `limit=abc` is a 400, never clamped (unlike `/api/search`).
- **Cursors** are `{k, b}` as said, with no field naming the sort: a key of the wrong arity or type is a 400 (`modified` takes `[int|null, id]`, a page with no date coming last), but a `degree` cursor offered to `sort=title` has the same shape and just reads as a position. `next` is `null` at the end. Lists that page also give `total` (`pages`, `revs`, `tags`, `log`, `review`, `maintenance/<kind>`).
- **`meta`:** `space` is `null` for a legacy single wiki (no row); `counts.byType` is a query; `limits` is the table above.
- **`home`:** no `news` (take `log?limit=12`); cards carry `degree` (the page's `links`), at most 4 tags; `seed.examples` are `{q, hint}` with the translation keys of `search-seed.ts`; `recent` adds `at`; equal degrees follow `seq` (the numeric collation of titles), not `localeCompare`.
- **Cards:** `tags` come from `page_tags`, so alphabetical and without repeats (front-matter order is not kept); `fromNotes: true` is added when it holds; `modified` is epoch ms. `pages?type=` is matched without regard to case (the type is an open set: an unknown one lists nothing).
- **`pages?ids=`:** `include` defaults to none (cards), each item is `{rev, ...page}` as `pages/<id>` gives it. **`pages/<id>`** is `{rev, page, shared}`; `shared` is `{}` unless `related` is included; the default `include` is every part but `md`; `include=` (empty) none.
- **`tags`** are sorted here, not in SQL (no `seq` column, and SQLite has no French collation): by distinct pages (what `tags.count` holds, not `data.json`'s `ids.length`), then `Intl.Collator("fr")`, then binary; the cursor is `[count, tag]`.
- **`log`:** items are `LogEntryData` minus `search`, with no anchor `id` (the client's `withIds` hashes `search`: an `id` can be added later, additively); `kinds` counts the entries matching `q` and `page`, not `kind` (a facet); `q` needs every folded word in `search`, which does not hold the localized kind label the browser also matches; `%` and `_` in `q` are characters.
- **`changes`** is `changesOf`'s order exactly (ties by `localeCompare("fr")`, which is why the rows tied with the last one are read), no cursor. **`review`** is `{enabled, items, next, total}` (`ReviewItem`, in `review_seq` order).
- **Paths:** `paths` lists `{slug, title, goal, intro, stepCount}`, `paths/<slug>` is `{path}` (404 `not_found`), `path-nav` is `{items: PathNavData[]}` (a body is an object, it carries `build`).
- **`maintenance`:** `{raw, staleDays, review, counts:{orphans,broken,stale}, orphans:{items,next,total}, broken:{...}, stale:{...}}`, the first `limit` of each; `maintenance/<orphans|broken|stale>` is `{items, next, total}`; a `cursor` on the bare route is a 400.
- **Not yet:** `graph/*`, `suggest`, `facets` answer 404 `not_found`.

**What `/api/version` adds:** `site: 1` (contract of `/api/site`), next to `version` and `api`. The app checks `meta.site` against its `APP_SITE` like `APP_API`.

**Breaking vs additive.** Additive (no bump): new endpoint, new optional query parameter, new optional response field, new value in an open set (`type`, `kind`, `reasons[].kind`: clients must ignore unknown). Breaking (bump `site` and ship a compatible app; the server keeps the previous shape one release if cheap): removing or renaming a field, changing a type or meaning, changing a default, tightening a limit, changing the cursor or id format, changing the error shape or status for an existing case. Rule from the brief, kept: any breaking change to what the app uses bumps `API_VERSION` (src/app-api.ts), so a breaking `/api/site` change bumps **both** `API_VERSION` and `site`; `site` is the extra, finer number proposed here so an app can tell which contract it faces (open question 11).

**Stored HTML is not portable.** `html` is rendered at export: links are relative to the page's own route (`wiki/<id>/`; log entries relative to `log/`, paths to `paths/<slug>/`), callout titles follow the export locale, icons are `<use>` references to the frontend sprite. Contract: render it only on the same route it was made for; another context must rebase, and an app older than the server may show a blank icon (graceful). Canonical link markers would remove this but change the renderer (open question 2).

**What replaces the heavy files** (API mode):

| Today | Replacement | Stays |
|---|---|---|
| `data.json` | `pages`, `pages/<id>`, `tags`, `log` | written, for static hosting |
| `graph.json` | `graph/overview`, `neighbourhood`, `area`, `nodes`; never the whole graph | written, static |
| `search-index.json` | `/api/search` (unchanged), `suggest`, `facets`, `pages?ids=` | written, static |
| per-page `__data.json` | `pages/<id>` | baked in static mode as `api/site/pages/<id>.json` (wiki route, step 2); the other routes still have theirs |
| `footer.json`, `paths.json`, `build.json` | `meta`, `path-nav` | static |

## 4. Consumers and the seam

| Route | Calls in API mode | Notes |
|---|---|---|
| `/` | `meta`, `home`, `log?limit=12` | degrees now in `pages.degree` (no `graph.json` read) |
| `/wiki/[...path]` | `pages/<id>`, `path-nav` | `shared` comes from the API |
| `/search` | `meta`, `/api/search`, `suggest`, `facets` | local engine only in static mode; `is:fav` stays client |
| `/graph` | `graph/overview`, then `area` on pan and zoom, `neighbourhood` on selection | needs sigma changes (largest piece) |
| `/tags`, `/log`, `/changes`, `/review`, `/paths*`, `/maintenance` | `tags`, `log`, `changes`, `review`, `paths*`, `maintenance` | log and maintenance gain real pagination |
| layout footer | `meta` | |
| journey export | `pages?ids=&include=md`, `graph/nodes` | replaces `preloadData` of `__data.json` and `graph.json` |

**Seam.** `site/src/lib/data/source.ts` defines `SiteSource` (one method per endpoint, added as routes are converted; `page` so far). Routes never import server code. Two implementations of the same interface, selected by the build constant `__SITE_MODE__`:
- `http-source.ts`: `fetch` against `spaceApi("/api/site/...")` (`site/src/lib/space.ts`: adds the `/s/<space>` prefix read from `location` at call time, then `apiUrl` for the app's instance), with `credentials: apiCredentials()` and `headers: apiHeaders()` (Bearer in the app, cookie on the web), like every other call to the server. Not `apiUrl` alone: in a multi-space instance the live API is under `/s/<space>/`, and in the app `spacePrefix()` is empty (the bundled site runs on the Capacitor origin: one space per instance for now, as for every other call). Same code in browser and app. Not used while prerendering (api mode does not prerender the converted routes).
- `static-source.ts`: the same calls mapped to a **static mirror**: `+server.ts` routes under `routes/api/site/` whose `GET` runs the real handler (`siteApi` of `src/site-api.ts`, pure `(db, url) -> {status, body}`) against the build's `site.db` (`CORTEX_SITE_DB`, the temp file `exportSite` has just written, opened read-only once per prerender worker by `site/src/lib/server/site-api.ts`; `bun:sqlite` works inside SvelteKit's prerender workers, which are Bun workers). One implementation of every endpoint, serve and prerender alike. The files are `pages/[...id].json/+server.ts` (a `.json` suffix: an extensionless file clashes with the folder of a page whose id is the prefix of another's, `entities/gamma` and `entities/gamma/sub`, as `prerender_directory_conflict`), export **only `GET`** (no `entries`, no `prerender`: a mirror endpoint is prerendered for exactly the pages that fetch it, inheriting from them; with an `entries` and no `prerender` the build fails with a misleading `ENOENT`), and are saved as `<path>.json` fetched through `resolve("/api/site/<path>.json")` of `$app/paths`. The mirror body is the live body **without `build`** (the hash of the whole `site.db`: it would change every mirror file, and every page HTML that inlines it, at each export, and the incremental offline update would download the whole wiki); `rev` stays, it only changes with the page. Not every endpoint can be mirrored. Path-addressed ones (`meta`, `home`, `pages/<id>`, `paths*`, `path-nav`) are mirrored as is. List endpoints with query parameters (`pages?tag=&sort=&cursor=`, `log?kind=&q=&cursor=`, `tags`, `review`, `maintenance/<x>`) are mirrored as the **whole unpaginated list** (exactly what those routes ship today, so no regression in static) and `static-source` filters, sorts and pages in memory with the same semantics (parity tests against the SQL handler). Truly spatial or text-shaped ones (`graph/area`, `neighbourhood`, `nodes`, `suggest`, `facets`, search) are not mirrored: static mode uses `graph.json` and `search-index.json` with the existing client engines. So routes only know `SiteSource`, but static-mode lists stay unbounded: the scale fix is for API mode.

**Build mode.** `cortex export --data static|api` (default `static`) gives `exportSite` its `mode`, which it passes in the build's variables (`CORTEX_SITE_MODE`, never read from the shell's environment: a stray one changes nothing) and adds to the frontend `version` hash (two bundles must not share a cache name); the Vite `define` `__SITE_MODE__` is read in `site/vite.config.ts`. A converted route sets `export const prerender = __SITE_MODE__ !== "api"` in its `+page.server.ts`: an empty `entries()` would not do, the crawler follows the links and prerenders the connected wiki anyway. In `api` mode the converted routes are not prerendered and no mirror file is written (a deep link falls to the `404.html` shell, whose router runs the universal load in the browser, see risks (b)). `site.db` is written in both modes.

**Why universal loads** (checked in SvelteKit 3.1 docs via ctx7): a universal `load` runs at build time when prerendered, again on hydration reusing `fetch` responses, then in the browser for every later navigation; a server `load` always runs on the server, so client navigation fetches its `__data.json`. A route that must run in the app therefore keeps no server `load`. Files named `*.server.*` or in a `server` directory cannot be imported by universal code (`server_only_import` build error, checked on the client environment), so server code stays out of `+page.ts`: a converted dynamic route has its `entries` and `prerender` in a `+page.server.ts` **without a `load`** (Kit then sees no server load: no `__data.json`), and `+page.ts` only calls `siteSource()` with `fetch`. (A dead dynamic import guarded by a build constant passes only when the guard is false in the client build, `import.meta.env.SSR`: not needed.)

Convert, in this order: `wiki/[...path]` (step 2, done), `tags`, `log`, `changes`, `review`, `paths`, `paths/[slug]`, `maintenance`, `/`, `search` (seed). `footer.json`, `paths.json`, `graph.json`, `search-index.json` routes stay for static.

**Risks.** (a) Static output changes (done for the wiki route): its data is inlined as a fetched response in each page HTML (a deep link replays it, no request) and read from the mirror on client navigation, instead of `__data.json`; `offline.ts` and `service-worker.ts` follow (see "As built (step 2)"); `journey-session` still uses `preloadData`, which runs the universal load (works, `md` is in the mirror; in api mode `http-source` asks for `md` too). Not yet followed: every other route keeps its `__data.json`. (b) In `api` mode a deep link `/wiki/x/` has no file: `serve`'s `fileFor` falls to `404.html` with status 404; it must answer 200 for known route patterns (the shell works either way: checked in Chrome through a real `cortex serve`, the page renders and navigates on a 404 status; but a crawler, a link checker or a service worker that keeps only 200s does not), and `legacyTarget` (src/serve.ts), which redirects legacy un-prefixed paths with `fileFor`, stops matching them. **Not changed in step 2** (the 404 handling is step 6); a static mirror under `serve` did need one change (see "As built"). No-JS and prerendered SEO are lost for the dynamic site, kept for static. (c) `features` and `locale` are build-time today (`features.ts`, `__CORTEX_LOCALE__`): the app bundle needs them from `meta` at runtime. (d) Settled by the spike (2026-11-30, SvelteKit 3.1.1, Vite 8.3.5, Bun 1.4.4, Chrome through Playwright, `tests/ui/fixture`, 5 pages; throwaway code, not kept): `bun:sqlite` and an import of `src/site-api.ts` work in the prerender workers (`typeof Bun` is `"bun"`, `process.env` is visible, the SSR bundle keeps `bun:sqlite` external); a universal `+page.ts` with the data in prerendered `+server.ts` JSON hydrates without refetch, navigates and goes back and forward with one request per load (the browser keeps no cache of load data, and a hovered link preloads its data); the same under `CORTEX_SITE_BASE=/s/demo`; adapter-static accepts the non-prerendered routes with a `fallback`. Costs found: the findings above (a mirror endpoint with `entries` and no `prerender` fails with `ENOENT .svelte-kit/output/prerendered/pages/...`; `entries = []` alone still prerendered all pages through the crawler; extensionless mirror files clash; `apiUrl` instead of `spaceApi` in a route still prerendered in api mode with a base failed with `getaddrinfo ENOTFOUND sveltekit-prerender`) and the offline breakages fixed in step 2. Still open: build time and memory of the prerender at 10 000 pages (one crawler fetch per page, and the inlined copy doubles the JSON per page HTML, about 3.3 KB for a 2.7 KB mirror file here), `vite dev` with the mirror path `/api/site/`, the types of a universal `load` (`svelte-check` is not installed here). This repo already deviates from documented SvelteKit (DESIGN 10 bis: `createBuilder().buildApp()`).

## 5. Scale targets and budget (10 000 pages)

*Synthetic*: generated wiki (random words, 3 to 6 sections per page), about 21 KB and 20 links per page, heavier than your instance (13 KB; its link density is unknown to me, and 1 KB of graph per page does not settle it). Both columns are given; the projection assumes linear growth from your 366-page figures.

| Artifact | Real instance, 366 pages (yours) | Synthetic, 10 000 (*measured*) | Real projected, 10 000 (*estimate*) |
|---|---|---|---|
| `data.json` | 4.7 MB | 215 MB | about 130 MB |
| `search-index.json` | 1.5 MB | 120 MB | about 40 MB |
| `graph.json` | 369 KB | 15.2 MB | about 10 MB |
| `site.db` | n/a | 211 MB | about 130 MB |

Per page, synthetic: `html` 8.7 KB, `md` 8.6, `backlinks` 1.5, `related` 0.9, `toc`+`notes` 0.3. Graph: node 290 B, link 54 B, cell 137 B.

Payload budget per call, uncompressed (*estimate* from the ratios above, to be asserted by tests at 10 000):

| Endpoint | Target | Endpoint | Target |
|---|---|---|---|
| `meta` | 1 KB | `log` (50) | 25 KB |
| `home` | 25 KB | `revs` (5000) | 150 KB |
| `pages` list (50 cards) | 15 KB | `graph/overview` | 150-250 KB |
| `pages/<id>` | 6-12 KB (+8 KB with `md`) | `graph/neighbourhood` (150) | 60 KB |
| `tags` (500) | 25 KB | `graph/area` (500) | 220 KB |
| `maintenance` | 20 KB | hard cap | 2 MB (400 above) |

Cold start of the app: `meta` + `home` + `log?limit=12` about 50 KB, against 40 MB of search index plus the pages it opens today.

**Build time.** `buildSiteData` (*measured*, synthetic): 1.7 s at 1 000 pages, 6.5 s at 3 000, 45 s at 10 000, so superlinear. `related()` is quadratic: 2.5 ms per page at 10 000 (200-page sample), about 25 s; page rendering about 1.4 s; the remaining about 18 s (graph layout, search index) not profiled. Writing `site.db`: not timed. Vite prerender at 10 000 pages: **not measured** (2.2 s at 47 pages, DESIGN). "Cheap to rebuild" holds to a few thousand pages; fixing `related()` (inverted index by tag, source, link) is a separate task that gates 10 000.

**Stays client-side:** query grammar and highlight (`query.ts`), `is:fav`, daily picks, brief merging, the "since last visit" watermark, favourites and recent (`localStorage`), theme and language, sigma rendering and `packBoxes` repack, TOC and reading position.

## 6. Rollout

| Step | Lands | Tests |
|---|---|---|
| 0 | **Done** (go with changes, folded into section 4: its evidence is in risk (d)). Spike, no product code, on one route | n/a |
| 1 | **1a done** (`src/site-db.ts`: writer, hash, atomic rename in `exportSite`, `openSiteDb`; tests in `src/site-db.test.ts`). **1b done** (see "As built (step 1b)" in 3): `src/site-api.ts` (pure handlers), `src/site-api-route.ts`, `/api/site/*` in `makeSite` for `meta`, `home`, `pages` (list, `ids`, one), `revs`, `tags`, `log`, `changes`, `review`, `paths`, `path-nav`, `maintenance`, `site: 1` in `/api/version`, CORS and gzip, serve reopen. Graph, `suggest` and `facets` come in 4 and 5. **No route of the site touched, no spike needed.** Usable by curl and by the app | `src/site-api.test.ts` and `src/serve-site-api.test.ts`: fixture and 300 generated pages; same wiki twice gives same `content_hash` and dump (1a); ETag 304; cursor 409; limits 400; private space 404, Bearer ok; wrong `user_version` 503; rename while serving; space single and multi; payload budgets at fixture and 300-page scale |
| 2 | **Done** (see "As built (step 2)" below): `SiteSource` (`page`), `http-source`, `static-source`, the mirror of `pages/<id>`, `wiki/[...path]` only, `--data static\|api` and `__SITE_MODE__`, the offline fixes. **Remains** of the seam: the other routes (step 3), `meta` and the rest of the sources | `src/site-mirror.test.ts`, `tests/ui/wiki-data.spec.ts` (and `offline-update.spec.ts`): static output same visible content; api mode checked once by hand through a real `serve`, no committed browser test of it yet (`exportArgv` of `serve` cannot pass `--data`: step 6) |
| 3 | Convert the list routes (and `/`, `search`, `tags`): each gets its `+page.ts`, `+page.server.ts` (`entries` if dynamic, `prerender = __SITE_MODE__ !== "api"`), mirror `+server.ts` and `SiteSource` method; the shared `api/site/` files that are not `pages/` need their own place in `isContentPath` (base or content); `journey-session` to `pages?ids=` | per-route Playwright; offline manifest updated |
| 4 | Graph endpoints and sigma in api mode; journey ids | graph tests at 2 000 nodes; area truncation |
| 5 | `suggest`, `facets`; `searchSite` reads metadata from `site.db` instead of re-parsing wiki; api mode drops `search-index.json` | search parity with the local engine |
| 6 | api mode default for `serve` builds and the app bundle; 200 for deep links; runtime `meta` for locale and features; revs-based offline sync | app on device (not verifiable here) |

**As built (step 2).** Files: `site/src/lib/data/{source,page-query,static-source,http-source}.ts`, `site/src/lib/server/site-api.ts`, `site/src/routes/api/site/pages/[...id].json/+server.ts`, `site/src/routes/wiki/[...path]/{+page.ts,+page.server.ts}` (the old server load is gone, `+page.svelte` untouched), `__SITE_MODE__` in `site/vite.config.ts`, `exportSite(root, out, say, mode)`, `--data` in `src/cli-options.ts` and `src/cortex.ts`. Differences from the text above and from the spike:
- **Data shape.** The page reads `{page, shared}` as before; `page` is the API's page with every part, `md` included (Copy the Markdown, journey export), from `PAGE_INCLUDE` (one constant for the mirror and `http-source`). In api mode that is about 8 KB more per page than the default `pages/<id>` (*estimate* from section 5, gzip not counted); a later step may fetch `md` only when asked, which touches `+page.svelte`. Visible differences from `data.json`, both from site.db and already in section 3: a page's `tags` are alphabetical and without repeats (the front-matter order is not kept); `degree`, `modified` and `fromNotes` come along (unused). Everything else, in the same order, is compared field by field with `data.json` for the 305 pages of the generated wiki (equal titles, repeated tags, `src/site-api.test.ts`) and for the fixture (`src/site-mirror.test.ts`): only `tags` differ.
- **Page ids in URLs** use `encodeURI` (`pageEndpoint`), not `encodeURIComponent` per segment: the prerender saves a mirror file at the path decoded with `decodeURI`, so a page `été c++ & x` came out as `c%2B%2B %26 x.json` on disk, not found by any host that decodes the request (found by a test with such a page; only `?` and `#` stay encoded to remain part of the path; an id holding one is not tested).
- **`build` is dropped from the mirror** (above); the parity test compares each mirror file with the live endpoint's body minus `build`, the same `include`.
- **`serve` shadowed the mirror.** `makeSite` sent every `/api/site/*` to the live handler, so `/api/site/pages/<id>.json` of a static build served by `cortex serve` would have been a 404 `page_not_found` (a page whose id ends in `.json`). Now an existing file under `/api/site/pages/` ending in `.json` is served as the file (after the access check), everything else stays live (`src/serve-site-api.test.ts`). Neither the spike nor `tests/ui` (their own static server) could see it.
- **Offline** (`site/src/lib/offline.ts`, `service-worker.ts`). `isMirrorPath` (`api/site/pages/*.json`) is content: `isContentPath` matches it, so it is not precached at install but kept with the page (runtime cache as visited, or the core cache by "Download the whole wiki"), and `isApiPath` no longer bypasses it, so the fetch handler answers it network first with the copy as a fallback, like the page (a client navigation works offline once the page was read). The live `/api/site/pages/<id>` (no `.json`) and every other `/api/` stay bypassed (account-scoped, never cached). `WIKI_PAGES` leaves the mirror files out; the file count, the estimate (`AVG_WIKI_FILE_BYTES`, still 20 KB a file: a page's HTML inlines its data, so page plus mirror stays about 40 KB, not re-measured) and "Download the whole wiki" (the `WIKI` list) include them. The incremental update still costs one page plus its JSON (`wiki/<id>/` and `api/site/pages/<id>.json`, plus `footer.json` and `search-index.json` as before: measured 4 requests, 54 744 bytes on the fixture). The mode is part of `version`, so an api and a static build do not share a cache.
- **Verified here:** `bun test`, Chrome through Playwright on the fixture export (deep link without a data request, client navigation with one mirror request and no `__data.json`, back and forward, related pages and shared sources equal to a deep link's, Copy the Markdown, unknown page, offline), and one run of each mode through a real `cortex serve` (api mode: the live `/api/site/pages/<id>?include=...` request with the page, `md` and shared sources rendered, back and forward, the 404 shell with a 404 status rendering). A multi-space `serve` (a space under `/s/demo/`, built with its base) was run in both modes: static, a deep link makes no data request and a client navigation gets a 200 on `/s/demo/api/site/pages/<id>.json`; api, the same on the live URL. The mirror file of a private space answers like the rest of the space (`src/serve-site-api.test.ts`). **Not verified:** the app (Capacitor, Bearer, instance base: written like the other calls, no device), `svelte-check` (not installed; `tsc -p site` reports missing `bun:sqlite` types in `lib/server/site-api.ts` and implicit `any` on load parameters, as `paths/[slug]` already does), build time at scale.
- **Known limits.** (1) The mirror lives under `/api/`: anything that treats `/api/*` as the server's (a catch-all mock in the UI specs, which now let it fall through; by inference a reverse proxy that routes `/api/*` to a backend in front of a static export) swallows it. (2) After an upgrade from a build older than step 2, a visited page keeps its HTML offline but not the data of a client navigation to it until it is visited again (its mirror file has no previous holder); "Download the whole wiki" users are unaffected. (3) A page whose id ends in `.json` would have its live api-mode URL taken for a mirror file by the service worker and cached. Not handled (an id is a file name without `.md`: unlikely).

## 7. Open questions, recommendations

| # | Question | Recommendation |
|---|---|---|
| 1 | Sync protocol: `revs` manifest (B) or carried `seq` plus tombstones (A) | B now, A only if the manifest hurts |
| 2 | Keep route-relative `html` or store canonical link markers | Keep relative, document the contract; revisit when the app renders outside `wiki/<id>/` |
| 3 | Seam: universal loads plus static mirror, or two route sets by build | Universal plus mirror (confirmed by the spike and step 2) |
| 4 | Compression in serve | Add in step 1 |
| 5 | `md` in the default page payload | No, `include=md` |
| 6 | Static `cortex export` also writes `site.db` (about the size of `data.json`) | Yes; add `--no-db` only if size complains |
| 7 | `related()` quadratic blocks 10 000 | Separate task, before step 2 at scale |
| 8 | Vocabulary suggestions: needs `fts5vocab` on `search.db` (read-only use, file untouched) or drop terms | Drop terms in v1 |
| 9 | Communities at scale: a random synthetic graph gives 4 256 communities; `graph/overview` aggregates (top 300 plus `misc`) | Check on a real large wiki |
| 10 | 503 window after a `user_version` bump | Accept; bump rarely |
| 11 | `site` next to `API_VERSION` (both bumped on a breaking site change), or `API_VERSION` alone | Keep both: `site` costs one field |
| 12 | Cursor and build changing mid-list: 409 or best effort | 409 |

**Not verified:** anything on a device or on macOS (Homebrew SQLite R-tree, hence the grid); the SvelteKit points left open in risk (d) of section 4; Vite prerender time at scale; real-instance numbers beyond the three file sizes you gave; `site.db` write time; gzip ratio on real prose; `Bun.serve` behaviour with weak ETags.

**The 3 decisions I most need:**
1. **Seam**: universal loads plus a static mirror of the API (recommended), at the price that `__data.json` disappears for converted routes and static output changes shape. Or two route sets.
2. **Sync protocol**: stateless `revs` manifest (recommended) or carried `seq` with tombstones.
3. **Default for `serve` builds**: api mode (recommended: no per-page prerender at 10 000, deep links answered by the shell) at the cost of no-JS and SEO on the dynamic site, or keep prerendering and use the API only in the app.
