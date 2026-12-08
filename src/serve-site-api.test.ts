import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { accountsFile, addSpaceMember, createInvite, createSession, openAccounts, randomToken, setSpace, sha256, upsertUser } from "./accounts";
import { serve } from "./serve";
import { siteDbReader } from "./site-api-route";
import { SITE_DB_VERSION } from "./site-db";
import { bigWiki, fixtureWiki, siteDbOf } from "./site-api-wiki";

// `GET /api/site/*` of `cortex serve`: the mounting, the access check, ETag and 304, HEAD, compression, CORS, a missing or foreign site.db, a swap while serving.
// The site is not built for real: a small script stands for `cortex export --out` and puts the `site.db` it is told about (SITE_DB_SOURCE) in the space's `.cortex/`, renamed into place as the export does.
const dir = mkdtempSync(join(tmpdir(), "cortex-sitedb-export-"));
const script = join(dir, "export.ts");
writeFileSync(script, `
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
const [out] = Bun.argv.slice(2);
mkdirSync(out, { recursive: true });
writeFileSync(out + "/index.html", "site");
if (process.env.SHELL_404) { writeFileSync(out + "/404.html", "shell"); writeFileSync(out + "/index.html", "shell"); } // an api export: the shell is also its index.html
if (process.env.MIRROR_BODY) {
  mkdirSync(out + "/api/site/pages/concepts", { recursive: true });
  writeFileSync(out + "/api/site/pages/concepts/alpha.json", process.env.MIRROR_BODY);
  for (const f of ["tags", "meta"]) writeFileSync(out + "/api/site/" + f + ".json", process.env.MIRROR_BODY); // a list file is a mirror; meta.json is not
  mkdirSync(out + "/api/site/paths", { recursive: true });
  writeFileSync(out + "/api/site/paths/tour.json", process.env.MIRROR_BODY);
}
const source = process.env.SITE_DB_SOURCE;
if (source) {
  const cortex = process.env.CORTEX_ROOT + "/.cortex";
  mkdirSync(cortex, { recursive: true });
  copyFileSync(source, cortex + "/site.db.tmp-" + process.pid);
  renameSync(cortex + "/site.db.tmp-" + process.pid, cortex + "/site.db");
}
`);
const exportCmd = (_: string, out: string) => [process.execPath, script, out];
let data: "api" | "static" | undefined;

const SECRET = "CORTEX_GITHUB_CLIENT_SECRET", AUTH = { auth: { public_urls: ["http://localhost"], github: { client_id: "x", allow: [1] } } };
let saved: string | undefined, source: string, other: string, sourceBuild: string, otherBuild: string;
beforeAll(async () => {
  saved = process.env[SECRET];
  process.env[SECRET] = "s";
  const big = bigWiki(300);
  ({ file: source, buildId: sourceBuild } = await siteDbOf(big));
  writeFileSync(join(big, "wiki/concepts/p000.md"), "---\ntype: Concept\ntitle: Page zero, rewritten\ndescription: Changed.\ntags: [t0]\nstatus: stable\n---\nNew text.\n");
  ({ file: other, buildId: otherBuild } = await siteDbOf(big)); // the same wiki after an edit: another build
}, 60_000);
afterAll(() => { if (saved === undefined) delete process.env[SECRET]; else process.env[SECRET] = saved; delete process.env.SITE_DB_SOURCE; });

const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.stop(true)); delete process.env.SITE_DB_SOURCE; delete process.env.MIRROR_BODY; delete process.env.SHELL_404; });
/** A served instance; `db` is the site.db the fake export puts in each space (null: the export wrote nothing). */
const start = async (root: string, db: string | null = source, mode = data) => {
  if (db) process.env.SITE_DB_SOURCE = db; else delete process.env.SITE_DB_SOURCE;
  const server = await serve(root, { port: 0, sync: false, reviewer: "t", say: () => {}, settleMs: 5, embeddings: async () => undefined, exportCmd, data: mode });
  servers.push(server);
  const origin = `http://localhost:${server.port}`;
  const get = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) => fetch(origin + path, { redirect: "manual", headers, ...init });
  return { server, origin, get };
};
const single = () => { const root = mkdtempSync(join(tmpdir(), "cortex-siteapi-single-")); writeFileSync(join(root, "cortex.json"), "{}"); mkdirSync(join(root, "wiki"), { recursive: true }); return root; };
const instance = (spaces: string[], config: object = {}) => {
  const root = mkdtempSync(join(tmpdir(), "cortex-siteapi-multi-"));
  writeFileSync(join(root, "cortex.json"), JSON.stringify(config));
  for (const n of spaces) mkdirSync(join(root, "spaces", n, "wiki"), { recursive: true });
  return root;
};
const person = (root: string, sub: string) => {
  const db = openAccounts(accountsFile(root)), now = Date.now(), user = upsertUser(db, "github", sub, sub, null, now), token = randomToken();
  createSession(db, user.id, sha256(token), now, 86_400_000);
  db.close();
  return { id: user.id, token, cookie: { cookie: `cortex_session=${token}` }, bearer: { authorization: `Bearer ${token}` } };
};
const hold = (root: string, space: string, userId: string) => { const db = openAccounts(accountsFile(root)); setSpace(db, space, { visibility: "private" }); addSpaceMember(db, space, userId, "owner"); db.close(); };
const etagOf = (build: string) => `W/"${build}-${pkg.version}"`;

test("a single-space instance serves /api/site at the root: JSON, the build, ETag, no-cache, Vary", async () => {
  const { get } = await start(single());
  const r = await get("/api/site/meta");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(r.headers.get("etag")).toBe(etagOf(sourceBuild));
  expect(r.headers.get("cache-control")).toBe("private, no-cache");
  expect(r.headers.get("vary")).toContain("Authorization");
  expect(r.headers.get("vary")).toContain("Cookie");
  expect(await r.json()).toMatchObject({ build: sourceBuild, site: 1, counts: { pages: 305 } });
  const page = await get("/api/site/pages/concepts/alpha");
  expect(page.status).toBe(200);
  expect((await page.json()).page.title).toBe("Alpha concept");
  expect((await get("/api/site/pages?limit=3&sort=degree")).status).toBe(200);
  expect((await get("/api/site/nope")).status).toBe(404);
  expect((await get("/api/site/pages?limit=0")).status).toBe(400);
  expect((await get("/api/site")).status).toBe(404);
  expect((await get("/api/sitemap")).status).toBe(404); // not a prefix match
  const err = await get("/api/site/pages/absent");
  expect([err.status, err.headers.get("etag"), (await err.json()).code]).toEqual([404, null, "page_not_found"]); // the validator is for answers worth caching
});

test("If-None-Match: 304 before any query, for the ETag of the build only (the same for every URL)", async () => {
  const { get } = await start(single());
  const etag = (await get("/api/site/meta")).headers.get("etag")!;
  for (const path of ["/api/site/meta", "/api/site/pages?sort=degree&limit=5", "/api/site/pages/concepts/alpha", "/api/site/home", "/api/site/graph/overview", "/api/site/graph/area?x0=0&y0=0&x1=1&y1=1", "/api/site/facets?q=%23alpha", "/api/site/suggest?q=type%3A"]) {
    const r = await get(path, { "if-none-match": etag });
    expect([path, r.status, await r.text(), r.headers.get("etag"), r.headers.get("cache-control")]).toEqual([path, 304, "", etag, "private, no-cache"]);
  }
  for (const header of ["*", `"x", ${etag}`, etag.slice(2)]) expect((await get("/api/site/meta", { "if-none-match": header })).status, header).toBe(304); // a list, a strong form of the same tag
  for (const header of [`W/"${sourceBuild}-0.0.0"`, `W/"0000000000000000-${pkg.version}"`, "garbage"]) expect((await get("/api/site/meta", { "if-none-match": header })).status, header).toBe(200); // another build or another cortex version
  expect((await get("/api/site/pages?cursor=!", { "if-none-match": etag })).status).toBe(304); // answered before the cursor is read
  expect((await get("/api/site/meta", { "if-none-match": etag }, { method: "HEAD" })).status).toBe(304);
});

test("HEAD answers the headers of the GET (length and validator included) and no body; other methods are 405", async () => {
  const { get } = await start(single());
  const full = await get("/api/site/pages?limit=50", { "accept-encoding": "identity" }), body = await full.text();
  const head = await get("/api/site/pages?limit=50", { "accept-encoding": "identity" }, { method: "HEAD" });
  expect([head.status, await head.text(), head.headers.get("etag"), head.headers.get("content-type")]).toEqual([200, "", full.headers.get("etag"), full.headers.get("content-type")]);
  expect(Number(head.headers.get("content-length"))).toBe(new TextEncoder().encode(body).length);
  expect((await get("/api/site/pages/absent", {}, { method: "HEAD" })).status).toBe(404);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await get("/api/site/meta", { origin: "http://localhost:1" }, { method, body: method === "DELETE" ? undefined : "{}" });
    expect([method, r.status, r.headers.get("allow"), (await r.json()).code]).toEqual([method, 405, "GET, HEAD", "method_not_allowed"]);
  }
  expect((await get("/api/site/nope", {}, { method: "POST" })).status).toBe(405);
});

test("gzip: JSON over 1 KB when accepted, the ETag stays weak, the body the same; not for small answers or when refused", async () => {
  const { get } = await start(single());
  const path = "/api/site/pages?limit=100";
  const plain = await get(path, { "accept-encoding": "identity" });
  expect([plain.status, plain.headers.get("content-encoding")]).toEqual([200, null]);
  const text = await plain.text();
  expect(text.length).toBeGreaterThan(1024);
  const packed = await get(path, { "accept-encoding": "gzip, br" }, { decompress: false } as RequestInit); // Bun's fetch would decode it
  expect([packed.status, packed.headers.get("content-encoding")]).toEqual([200, "gzip"]);
  expect(packed.headers.get("vary")).toContain("Accept-Encoding");
  expect(packed.headers.get("etag")).toBe(plain.headers.get("etag"));
  expect(packed.headers.get("etag")!.startsWith("W/")).toBe(true);
  const bytes = new Uint8Array(await packed.arrayBuffer());
  expect(bytes.length).toBeLessThan(text.length / 2);
  expect(Number(packed.headers.get("content-length"))).toBe(bytes.length);
  expect(new TextDecoder().decode(Bun.gunzipSync(bytes))).toBe(text);
  expect((await get(path)).headers.get("content-encoding")).toBe("gzip"); // a plain fetch asks for it (and reads it)
  for (const refuse of ["gzip;q=0", "br", "identity", ""]) expect((await get(path, { "accept-encoding": refuse })).headers.get("content-encoding"), refuse).toBeNull();
  expect((await get("/api/site/meta", { "accept-encoding": "gzip" })).headers.get("content-encoding")).toBeNull(); // under 1 KB
  // the rest of the server is not compressed
  expect((await get("/api/status", { "accept-encoding": "gzip" })).headers.get("content-encoding")).toBeNull();
  const head = await get(path, { "accept-encoding": "gzip" }, { method: "HEAD", decompress: false } as RequestInit);
  expect([head.headers.get("content-encoding"), Number(head.headers.get("content-length"))]).toEqual(["gzip", bytes.length]);
});

test("GET /api/version tells the site contract next to the version and the API", async () => {
  const { get } = await start(single());
  expect(await (await get("/api/version")).json()).toEqual({ version: pkg.version, api: 1, site: 1 });
});

test("the app's origin reads the answers: CORS, the ETag and Retry-After exposed, If-None-Match allowed in the preflight; another origin gets nothing", async () => {
  const { get } = await start(single());
  const origin = "capacitor://localhost";
  const r = await get("/api/site/meta", { origin });
  expect([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("access-control-allow-credentials")]).toEqual([200, origin, "true"]);
  const expose = r.headers.get("access-control-expose-headers")!.split(/,\s*/);
  expect(expose).toEqual(expect.arrayContaining(["etag", "retry-after"]));
  expect(r.headers.get("vary")).toContain("Origin");
  expect(r.headers.get("vary")).toContain("Authorization");
  const cached = await get("/api/site/meta", { origin, "if-none-match": r.headers.get("etag")! });
  expect([cached.status, cached.headers.get("access-control-allow-origin")]).toEqual([304, origin]);
  const pre = await get("/api/site/meta", { origin: "https://localhost", "access-control-request-method": "GET", "access-control-request-headers": "if-none-match, authorization" }, { method: "OPTIONS" });
  expect([pre.status, pre.headers.get("access-control-allow-origin")]).toEqual([204, "https://localhost"]);
  expect(pre.headers.get("access-control-allow-headers")).toContain("if-none-match");
  expect(pre.headers.get("access-control-allow-headers")).toContain("authorization");
  const evil = await get("/api/site/meta", { origin: "https://evil.example" });
  expect([evil.status, evil.headers.get("access-control-allow-origin")]).toEqual([200, null]); // readable by no script of another site
});

test("a space with no site.db yet, or a file of another version or of another application, answers 503 building with Retry-After", async () => {
  const none = await start(single(), null);
  const r = await none.get("/api/site/meta");
  expect([r.status, r.headers.get("retry-after"), r.headers.get("cache-control"), r.headers.get("etag")]).toEqual([503, expect.stringMatching(/^\d+$/), "private, no-cache", null]);
  expect(await r.json()).toEqual({ error: expect.any(String), code: "building" });
  expect((await none.get("/api/site/meta", {}, { method: "HEAD" })).status).toBe(503);
  expect((await none.get("/api/site/meta", { origin: "https://localhost" })).headers.get("access-control-expose-headers")).toContain("retry-after");
  expect((await none.get("/api/site/meta", { "if-none-match": "*" })).status).toBe(503); // nothing to be "not modified" against
  expect((await none.get("/")).status).toBe(200); // the site itself is served

  const retag = (pragma: string) => { const f = join(mkdtempSync(join(tmpdir(), "cortex-siteapi-bad-")), "site.db"); copyFileSync(source, f); const d = new Database(f); d.run(pragma); d.close(); return f; };
  for (const [name, file] of [["another user_version", retag(`PRAGMA user_version = ${SITE_DB_VERSION - 1}`)], ["another application", retag("PRAGMA application_id = 1")]] as const) {
    const bad = await start(single(), file);
    const res = await bad.get("/api/site/pages");
    expect([name, res.status, (await res.json()).code, res.headers.get("retry-after") !== null]).toEqual([name, 503, "building", true]);
  }
  const garbage = join(mkdtempSync(join(tmpdir(), "cortex-siteapi-bad-")), "site.db");
  writeFileSync(garbage, "not a database");
  expect((await (await start(single(), garbage)).get("/api/site/meta")).status).toBe(503);
});

test("serve never writes site.db: no side file, the file untouched by reads", async () => {
  const root = single(), { get } = await start(root);
  const file = join(root, ".cortex/site.db"), before = Bun.file(file).lastModified;
  for (let i = 0; i < 20; i++) await get("/api/site/pages?limit=5");
  expect(readdirSync(join(root, ".cortex")).filter((f) => f.startsWith("site.db")).sort()).toEqual(["site.db"]); // no -wal, -shm, -journal
  expect(Bun.file(file).lastModified).toBe(before);
});

test("a new site.db is picked up: after a rebuild, and when the file is replaced from outside; the old build's cursor and ETag stop matching", async () => {
  const root = single(), { get, origin } = await start(root);
  const first = await get("/api/site/pages?limit=5"), one = await first.json();
  expect(one.build).toBe(sourceBuild);
  const etag = first.headers.get("etag")!;

  // 1. a rebuild: the export puts the other site.db in place, the swap of the build folder reopens it
  process.env.SITE_DB_SOURCE = other;
  expect((await fetch(`${origin}/api/sync`, { method: "POST" })).status).toBe(200);
  for (let i = 0; i < 100 && (await (await get("/api/status")).json()).building; i++) await Bun.sleep(50);
  const two = await (await get("/api/site/pages?limit=5")).json();
  expect(two.build).toBe(otherBuild);
  expect((await get("/api/site/meta", { "if-none-match": etag })).status).toBe(200); // the old validator no longer matches
  const stale = await get(`/api/site/pages?limit=5&cursor=${one.next}`);
  expect([stale.status, await stale.json()]).toEqual([409, { build: otherBuild, error: expect.any(String), code: "stale_cursor" }]);
  expect((await (await get("/api/site/pages/concepts/p000")).json()).page.title).toBe("Page zero, rewritten");

  // 2. an external export (the CI, `cortex export` by hand): a new file renamed onto site.db, no rebuild of serve
  const tmp = join(root, ".cortex/site.db.tmp-ext");
  copyFileSync(source, tmp);
  renameSync(tmp, join(root, ".cortex/site.db"));
  expect((await (await get("/api/site/meta")).json()).build).toBe(sourceBuild);
  // 3. the file removed: unavailable until the next export, not an error 500
  rmFile(join(root, ".cortex/site.db"));
  expect((await get("/api/site/meta")).status).toBe(503);
  renameSync(copyTo(other, join(root, ".cortex/site.db.tmp-back")), join(root, ".cortex/site.db"));
  expect((await (await get("/api/site/meta")).json()).build).toBe(otherBuild);
});
const rmFile = (f: string) => { Bun.spawnSync(["rm", "-f", f]); expect(existsSync(f)).toBe(false); };

test("the reader keeps a handle usable for a request that took it before the swap, and reopens by inode", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "cortex-siteapi-reader-")), "site.db");
  copyFileSync(source, file);
  const reader = siteDbReader(file);
  const a = reader.get()!;
  expect(a.buildId).toBe(sourceBuild);
  expect(reader.get()).toBe(a); // the same handle while the file is the same
  const tmp = `${file}.tmp-1`;
  copyFileSync(join(source, "../site.db"), tmp);
  renameSync(tmp, file); // same content, another inode
  const b = reader.get()!;
  expect(b).not.toBe(a);
  expect((a.db.query("SELECT count(*) AS n FROM pages").get() as { n: number }).n).toBe(305); // the old handle still answers (closed a while later)
  expect((b.db.query("SELECT count(*) AS n FROM pages").get() as { n: number }).n).toBe(305);
  reader.close();
});

test("the reader reopens a file rewritten in place (same inode, as when a filesystem reuses one), and a refused file replaced in place", () => {
  const file = join(mkdtempSync(join(tmpdir(), "cortex-siteapi-ino-")), "site.db");
  writeFileSync(file, "not a database, at all");
  const reader = siteDbReader(file);
  expect(reader.get()).toBeUndefined(); // refused, and remembered
  const ino = statSync(file).ino;
  writeFileSync(file, readFileSync(source)); // same inode, other size and mtime
  expect(statSync(file).ino).toBe(ino);
  const a = reader.get()!;
  expect(a.buildId).toBe(sourceBuild);
  writeFileSync(file, readFileSync(other));
  expect(statSync(file).ino).toBe(ino);
  expect(reader.get()!.buildId).toBe(otherBuild);
  reader.close();
});

test("a private space: 404 to an anonymous visitor, 200 to a member with a cookie or a Bearer, 404 to another signed-in person", async () => {
  const root = instance(["mine", "open"], AUTH);
  const ada = person(root, "ada"), eve = person(root, "eve");
  hold(root, "mine", ada.id);
  const { get } = await start(root);
  expect((await get("/s/mine/api/site/meta")).status).toBe(404);
  expect((await get("/s/mine/api/site/pages/concepts/alpha")).status).toBe(404);
  expect((await get("/s/mine/api/site/meta", eve.cookie)).status).toBe(404);
  expect((await get("/s/mine/api/site/meta", eve.bearer)).status).toBe(404);
  expect((await get("/s/mine/api/site/meta", { authorization: "Bearer nonsense" })).status).toBe(404);
  const cookie = await get("/s/mine/api/site/meta", ada.cookie), bearer = await get("/s/mine/api/site/meta", ada.bearer);
  expect([cookie.status, bearer.status]).toEqual([200, 200]);
  expect((await cookie.json()).build).toBe(sourceBuild);
  expect(bearer.headers.get("vary")).toContain("Authorization");
  expect((await get("/s/mine/api/site/meta", { ...ada.bearer, "if-none-match": cookie.headers.get("etag")! })).status).toBe(304);
  expect((await get("/s/mine/api/site/meta", { "if-none-match": "*" })).status).toBe(404); // the check comes before the 304
  expect((await get("/s/open/api/site/meta")).status).toBe(200); // an open space: anyone
  expect((await get("/s/mine/api/site/meta", { ...ada.bearer, origin: "capacitor://localhost" })).headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
});

test("the static mirror of a page (`api/site/pages/<id>.json` and the list files, files of the build) are served as the file, ahead of the live route; the live endpoints are untouched", async () => {
  process.env.MIRROR_BODY = '{"mirror":"alpha"}';
  const root = mkdtempSync(join(tmpdir(), "cortex-siteapi-mirror-"));
  writeFileSync(join(root, "cortex.json"), "{}");
  mkdirSync(join(root, "wiki"), { recursive: true });
  const { get } = await start(root);
  const file = await get("/api/site/pages/concepts/alpha.json");
  expect([file.status, file.headers.get("content-type")?.split(";")[0], await file.json()]).toEqual([200, "application/json", { mirror: "alpha" }]);
  expect((await get("/api/site/pages/concepts/alpha.json", {}, { method: "HEAD" })).status).toBe(200);
  const live = await get("/api/site/pages/concepts/alpha"); // no `.json`: the live handler, from site.db
  expect(live.status).toBe(200);
  expect((await live.json()).page.id).toBe("concepts/alpha");
  expect(live.headers.get("etag")).toBe(etagOf(sourceBuild));
  const none = await get("/api/site/pages/concepts/beta.json"); // not a file of the build: the live handler (no page has that id)
  expect([none.status, (await none.json()).code]).toEqual([404, "page_not_found"]);
  expect((await get("/api/site/meta.json")).status).toBe(404); // not a mirror even where a file is: the list of mirror files is closed
  for (const p of ["/api/site/tags.json", "/api/site/paths/tour.json"]) expect([p, (await get(p)).status, await (await get(p)).json()]).toEqual([p, 200, { mirror: "alpha" }]);
  expect((await get("/api/site/tags")).status).toBe(200); // the live list, from site.db
  expect((await get("/api/site/log.json")).status).toBe(404); // no file: the live handler has no such endpoint
  expect((await get("/api/site/pages/..%2F..%2Fcortex.json")).status).toBe(404); // never a file outside the build
});

test("the mirror file of a page of a private space is page content: 404 to an anonymous visitor, to an invitation cookie and to another person, the file to a member", async () => {
  process.env.MIRROR_BODY = '{"mirror":"alpha"}';
  const root = instance(["mine"], AUTH);
  const ada = person(root, "ada"), eve = person(root, "eve");
  hold(root, "mine", ada.id);
  const db = openAccounts(accountsFile(root)), invite = createInvite(db, "mine", "member", ada.id, Date.now());
  db.close();
  const { get } = await start(root), path = "/s/mine/api/site/pages/concepts/alpha.json";
  for (const headers of [{}, { cookie: `cortex_invite=${invite.token}` }, eve.cookie, eve.bearer]) expect([(await get(path, headers)).status, JSON.stringify(headers).slice(0, 20)]).toEqual([404, JSON.stringify(headers).slice(0, 20)]);
  const member = await get(path, ada.cookie);
  expect([member.status, await member.json()]).toEqual([200, { mirror: "alpha" }]);
  expect((await get(path, ada.bearer)).status).toBe(200);
});

test("an invitation cookie lends the site's shell, never /api/site", async () => {
  const root = instance(["mine"], AUTH);
  const ada = person(root, "ada");
  hold(root, "mine", ada.id);
  const db = openAccounts(accountsFile(root)), invite = createInvite(db, "mine", "member", ada.id, Date.now());
  db.close();
  // the fake export writes no shell: the only thing lent is checked on a path of the site that exists in the build (the index); /api/site must stay shut whatever the cookie
  const { get } = await start(root), holds = { cookie: `cortex_invite=${invite.token}` };
  for (const path of ["/s/mine/api/site/meta", "/s/mine/api/site/pages", "/s/mine/api/site/pages/concepts/alpha", "/s/mine/api/site/home"]) expect([path, (await get(path, holds)).status]).toEqual([path, 404]);
  expect((await get("/s/mine/api/site/meta", { ...holds, ...ada.cookie })).status).toBe(200); // the member, with both
});

test("a multi-space instance mounts /api/site under each space, never at the root; each space has its own site.db", async () => {
  const root = instance(["a", "b"]);
  const { get } = await start(root);
  for (const space of ["a", "b"]) {
    const r = await get(`/s/${space}/api/site/meta`);
    expect([space, r.status, (await r.json()).build]).toEqual([space, 200, sourceBuild]);
  }
  expect((await get("/api/site/meta")).status).toBe(404); // the root holds the instance's routes
  expect((await get("/api/site/pages")).status).toBe(404);
  expect((await get("/s/nope/api/site/meta")).status).toBe(404);
  expect(existsSync(join(root, "spaces/a/.cortex/site.db"))).toBe(true);
  // another build in one space only: the spaces do not share a file
  renameSync(copyTo(other, join(root, "spaces/b/.cortex/site.db.tmp-x")), join(root, "spaces/b/.cortex/site.db"));
  expect([(await (await get("/s/a/api/site/meta")).json()).build, (await (await get("/s/b/api/site/meta")).json()).build]).toEqual([sourceBuild, otherBuild]);
  expect((await get("/s/a/api/site/meta", {}, { method: "POST" })).status).toBe(405);
  expect((await get("/s/a/api/version")).status).toBe(404); // /api/version is the instance's, at the root
  const fixtureOnly = await get("/s/a/api/site/home");
  expect(fixtureOnly.status).toBe(200);
});
const copyTo = (from: string, to: string) => { mkdirSync(join(to, ".."), { recursive: true }); copyFileSync(from, to); return to; };

test("a fixture-sized site.db answers the whole API (smoke): every endpoint of the doc is a 200 JSON", async () => {
  const { file } = await siteDbOf(fixtureWiki());
  const { get } = await start(single(), file);
  for (const path of ["meta", "home", "pages", "pages?ids=concepts/alpha&include=html", "pages/concepts/alpha", "revs", "tags", "log", "changes", "review", "paths", "paths/learn-the-fixture", "path-nav", "maintenance", "maintenance/orphans", "facets", "facets?q=%23alpha", "suggest?q=type%3A"]) {
    const r = await get(`/api/site/${path}`);
    expect([path, r.status, r.headers.get("content-type")]).toEqual([path, 200, "application/json; charset=utf-8"]);
    expect((await r.json()).build).toEqual(expect.any(String));
  }
});

// step 6a: in an api build the client routes that are not files answer the shell with 200 (the same document as 404.html)
test("api mode: the known client routes answer the shell with 200, a page or a path by existence, never `/api/`, `/_app/` or a file", async () => {
  process.env.SHELL_404 = "1";
  const { get } = await start(single(), source, "api");
  const shell = async (path: string, status: number) => { const r = await get(path); expect([path, r.status, await r.text()]).toEqual([path, status, "shell"]); };
  for (const p of ["/", "/search/", "/search/?q=alpha", "/tags/", "/log/", "/changes/", "/review/", "/maintenance/", "/paths/", "/paths/learn-the-fixture/", "/wiki/concepts/alpha/", "/wiki/concepts/alpha"]) await shell(p, 200);
  for (const p of ["/wiki/concepts/absent/", "/paths/absent/", "/foo/", "/search/x/"]) await shell(p, 404);
  for (const p of ["/api/x", "/api/site/nope", "/_app/missing.js", "/foo.png"]) { const r = await get(p); expect([p, r.status, (await r.text()) === "shell"]).toEqual([p, 404, false]); }
});

test("static mode keeps the shell with 404 for a route that is not a file", async () => {
  process.env.SHELL_404 = "1";
  const { get } = await start(single(), source, "static");
  for (const p of ["/search/", "/tags/", "/wiki/concepts/alpha/", "/paths/learn-the-fixture/"]) expect([p, (await get(p)).status]).toEqual([p, 404]);
  expect((await get("/")).status).toBe(200); // the fake export wrote an index.html
});

test("api mode in a multi-space instance: the same under /s/<name>/, and a private space stays 404 to a visitor without access", async () => {
  process.env.SHELL_404 = "1";
  const root = instance(["mine", "open"], AUTH);
  const ada = person(root, "ada");
  hold(root, "mine", ada.id);
  const { get } = await start(root, source, "api");
  for (const p of ["/s/open/search/", "/s/open/wiki/concepts/alpha/"]) { const r = await get(p); expect([p, r.status, await r.text()]).toEqual([p, 200, "shell"]); }
  expect((await get("/s/open/wiki/concepts/absent/")).status).toBe(404);
  expect((await get("/s/open/_app/missing.js")).status).toBe(404);
  expect((await get("/s/mine/search/")).status).toBe(404);
  expect((await get("/s/mine/wiki/concepts/alpha/")).status).toBe(404);
  const member = await get("/s/mine/wiki/concepts/alpha/", ada.cookie);
  expect([member.status, await member.text()]).toEqual([200, "shell"]);
});

test("a legacy un-prefixed path leads to the default space in api mode by the same rule as the 200 (route known, page and path by existence); a static build only for a file", async () => {
  process.env.SHELL_404 = "1";
  const api = await start(instance(["veille"]), source, "api");
  const to = async (path: string) => { const r = await api.get(path); return [r.status, r.headers.get("location")]; };
  for (const p of ["/search/?q=a", "/tags/", "/wiki/concepts/alpha/", "/paths/learn-the-fixture/"]) expect(await to(p), p).toEqual([301, `/s/veille${p}`]);
  for (const p of ["/wiki/concepts/absent/", "/paths/absent/", "/foo/", "/foo.png"]) expect((await to(p))[0], p).toBe(404);
  const stat = await start(instance(["veille"]), source, "static");
  expect((await stat.get("/wiki/concepts/alpha/")).status).toBe(404); // no such file in this static build
  expect((await stat.get("/index.html")).status).toBe(301); // a file: redirected as before
});
