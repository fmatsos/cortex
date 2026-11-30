import { statSync } from "node:fs";
import pkg from "../package.json";
import { siteApi } from "./site-api";
import { openSiteDb, type SiteDbOpen } from "./site-db";

/**
 * `GET /api/site/*` of `cortex serve`: the HTTP side of src/site-api.ts. Everything here is synchronous after the checks, so a handle
 * retired by a rebuild can never be closed under a request that is running (the old one is closed a little later all the same).
 */

type Open = Extract<SiteDbOpen, { ok: true }>;
/** A retired handle is closed after this long: a request that took it before the swap is long done. */
const RETIRE_MS = 30_000;
/** What `Retry-After` tells while there is no usable `site.db`: seconds (a build takes that long to be swapped in). */
const RETRY_AFTER = "10";

/**
 * The read-only handle of `file` (`<space>/.cortex/site.db`), reopened when the file was replaced: its inode differs (an export renames a new file onto
 * it, from `serve`'s own child or from outside, the CI). `get()` is cheap enough for every request (one `stat`); serve also calls it right after
 * a rebuild's swap. A missing file, another application's file and another schema version give undefined: the API answers 503 until the export that
 * writes the right one has ended. Never writes, never migrates.
 */
export function siteDbReader(file: string) {
  let cur: Open | undefined, failed: number | undefined;
  const retire = (o: Open | undefined) => { if (o) setTimeout(() => { try { o.db.close(); } catch { /* already closed */ } }, RETIRE_MS).unref(); };
  const inode = () => { try { return statSync(file).ino; } catch { return undefined; } };
  return {
    get(): Open | undefined {
      const ino = inode();
      if (ino === undefined) { retire(cur); cur = undefined; failed = undefined; return undefined; }
      if (cur && cur.ino === ino) return cur;
      if (!cur && failed === ino) return undefined; // this very file was refused already: not opened again for every request
      const r = openSiteDb(file);
      retire(cur);
      cur = r.ok ? r : undefined;
      failed = r.ok ? undefined : ino;
      return cur;
    },
    close() { try { cur?.db.close(); } catch { /* already closed */ } cur = undefined; },
  };
}
export type SiteDbReader = ReturnType<typeof siteDbReader>;

/** `W/"<build>-<cortex version>"`, the same for every URL: the data only changes with a build, and a server upgrade that changes a shape must not be answered 304. Weak, so compression keeps it valid. */
export const siteEtag = (build: string) => `W/"${build}-${pkg.version}"`;
const matches = (header: string | null, etag: string) => !!header && header.split(",").some((t) => t.trim() === "*" || t.trim().replace(/^W\//, "") === etag.replace(/^W\//, ""));
const accepts = (header: string | null, coding: string) =>
  (header ?? "").split(",").some((t) => { const [name, ...p] = t.trim().toLowerCase().split(";"), q = p.map((x) => x.trim()).find((x) => x.startsWith("q=")); return name!.trim() === coding && (!q || Number(q.slice(2)) > 0); });
/** JSON smaller than this is sent as it is (the gzip header and the CPU are worth more than the bytes). */
const GZIP_MIN = 1024;

/** The answer to a request of `/api/site/*`: 405, 503 while there is no `site.db`, 304 before any query, else the handler's JSON (gzipped over 1 KB when accepted). */
export function siteApiRoute(req: Request, url: URL, reader: SiteDbReader, say: (m: string) => void): Response {
  const headers = new Headers({ "cache-control": "private, no-cache", vary: "Authorization, Cookie, Accept-Encoding" });
  const fail = (status: number, code: string, error: string) => { headers.set("content-type", "application/json; charset=utf-8"); return new Response(JSON.stringify({ error, code }), { status, headers }); };
  if (req.method !== "GET" && req.method !== "HEAD") { headers.set("allow", "GET, HEAD"); return fail(405, "method_not_allowed", "GET or HEAD only"); }
  const site = reader.get();
  if (!site) { headers.set("retry-after", RETRY_AFTER); return fail(503, "building", "the site data is being built: try again shortly"); }
  const etag = siteEtag(site.buildId);
  if (matches(req.headers.get("if-none-match"), etag)) { headers.set("etag", etag); return new Response(null, { status: 304, headers }); }
  let r: ReturnType<typeof siteApi>;
  try { r = siteApi(site.db, url, { build: site.buildId }); } catch (e) { say(`api/site: ${(e as Error).message}`); return fail(500, "internal", "the site data could not be read"); }
  if (r.status === 200) headers.set("etag", etag);
  headers.set("content-type", "application/json; charset=utf-8");
  let body: Uint8Array<ArrayBuffer> = new TextEncoder().encode(JSON.stringify(r.body));
  if (body.length > GZIP_MIN && accepts(req.headers.get("accept-encoding"), "gzip")) { body = Bun.gzipSync(body); headers.set("content-encoding", "gzip"); }
  headers.set("content-length", String(body.length));
  return new Response(req.method === "HEAD" ? null : body, { status: r.status, headers });
}
