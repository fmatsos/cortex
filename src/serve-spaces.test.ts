import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountsFile, addSpaceMember, createSession, getSpace, memberRole, openAccounts, randomToken, setSpace, sha256, spaceMembers, upsertUser, type Role } from "./accounts";
import { serve, type AskFn } from "./serve";

// `cortex serve` on a multi-space instance: /s/<space>/ routing, who may see a space, and creating one from the site.
// The site is not built for real: a small script stands for `cortex export --out` and writes what it was told (the space, the base path).
const dir = mkdtempSync(join(tmpdir(), "cortex-fake-export-"));
const script = join(dir, "export.ts");
writeFileSync(script, `
import { mkdirSync, writeFileSync } from "node:fs";
const [out] = Bun.argv.slice(2);
if ((process.env.CORTEX_ROOT ?? "").endsWith("boom")) { console.error("boom"); process.exit(1); }
mkdirSync(out, { recursive: true });
writeFileSync(out + "/index.html", (process.env.CORTEX_ROOT ?? "").split("/").at(-1) + "|" + (process.env.CORTEX_SITE_BASE ?? ""));
writeFileSync(out + "/service-worker.js", "// sw of " + (process.env.CORTEX_SITE_BASE ?? ""));
mkdirSync(out + "/account/invite", { recursive: true });
writeFileSync(out + "/account/invite/index.html", "invite page of " + (process.env.CORTEX_SITE_BASE ?? ""));
mkdirSync(out + "/_app/immutable", { recursive: true });
writeFileSync(out + "/_app/immutable/app.js", "// shell");
writeFileSync(out + "/favicon.svg", "<svg/>");
mkdirSync(out + "/wiki/p1", { recursive: true });
writeFileSync(out + "/wiki/p1/index.html", "page p1 of " + (process.env.CORTEX_SITE_BASE ?? ""));
mkdirSync(out + "/search", { recursive: true });
writeFileSync(out + "/search/index.html", "search of " + (process.env.CORTEX_SITE_BASE ?? ""));
`);
const exportCmd = (_: string, out: string) => [process.execPath, script, out];

const AUTH = { auth: { public_urls: ["http://localhost"], github: { client_id: "x", allow: [1] } } };
/** An entry of GET /api/spaces for a space with no title and not read-only. */
const plain = (name: string) => ({ name, title: null, read_only: false, content: ["resources"] });
const ANYONE = { ...AUTH, site_spaces: { create: "anyone" } };
const SECRET = "CORTEX_GITHUB_CLIENT_SECRET";
let saved: string | undefined;
beforeAll(() => { saved = process.env[SECRET]; process.env[SECRET] = "s"; });
afterAll(() => { if (saved === undefined) delete process.env[SECRET]; else process.env[SECRET] = saved; });

const instance = (spaces: string[], config: object = {}) => {
  const root = mkdtempSync(join(tmpdir(), "cortex-spaces-serve-"));
  writeFileSync(join(root, "cortex.json"), JSON.stringify(config));
  for (const n of spaces) mkdirSync(join(root, "spaces", n, "wiki"), { recursive: true });
  return root;
};
/** A signed-in person: a user and a session straight in the accounts database (the sign-in itself is account.test.ts). */
const person = (root: string, sub: string) => {
  const db = openAccounts(accountsFile(root)), now = Date.now(), user = upsertUser(db, "github", sub, sub, null, now), token = randomToken();
  createSession(db, user.id, sha256(token), now, 86_400_000);
  db.close();
  return { id: user.id, cookie: { cookie: `cortex_session=${token}` } };
};
const members = (root: string, space: string) => { const db = openAccounts(accountsFile(root)); try { return spaceMembers(db, space).map((m) => m.id); } finally { db.close(); } };
/** Makes `userId` a member of `space`, which becomes private (what `cortex space set --visibility private` and `member add` do). */
const hold = (root: string, space: string, userId: string, role: Role = "owner") => { const db = openAccounts(accountsFile(root)); setSpace(db, space, { visibility: "private" }); addSpaceMember(db, space, userId, role); db.close(); };

const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.stop(true)); });
const start = async (root: string, sync = false, ask?: AskFn, cmd = exportCmd) => {
  const said: string[] = [];
  const server = await serve(root, { port: 0, sync, reviewer: "t", say: (m) => said.push(m), exportCmd: cmd, settleMs: 5, embeddings: async () => undefined, ask });
  servers.push(server);
  const origin = `http://localhost:${server.port}`;
  const get = (path: string, headers: Record<string, string> = {}) => fetch(origin + path, { redirect: "manual", headers });
  const post = (path: string, body: unknown, headers: Record<string, string> = { origin }) => fetch(origin + path, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = { origin }) => fetch(origin + path, { method, redirect: "manual", headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { server, said, origin, get, post, send };
};

test("a legacy instance is served as before: the site at the root, no /s/, no /api/spaces", async () => {
  const root = mkdtempSync(join(tmpdir(), "cortex-legacy-serve-"));
  writeFileSync(join(root, "cortex.json"), "{}");
  mkdirSync(join(root, "wiki"), { recursive: true });
  const { get } = await start(root);
  expect(await (await get("/")).text()).toEndWith("|"); // no base path
  expect((await get("/s/wiki/")).status).toBe(404);
  expect((await get("/api/spaces")).status).toBe(404);
  expect((await get("/api/status")).status).toBe(200);
});

test("multi-space: each space under /s/<name>/ with its own base path and APIs, / leads to the default one", async () => {
  const root = instance(["a", "b"], { default_space: "b" });
  const { get, said } = await start(root);
  expect(await (await get("/s/a/")).text()).toBe("a|/s/a");
  expect(await (await get("/s/b/")).text()).toBe("b|/s/b");
  expect(existsSync(join(root, "spaces/a/.cortex/serve/a/index.html"))).toBe(true); // its builds are its own
  const home = await get("/");
  expect(home.status).toBe(302);
  expect(home.headers.get("location")).toBe("/s/b/");
  const bare = await get("/s/a?x=1");
  expect([bare.status, bare.headers.get("location")]).toEqual([302, "/s/a/?x=1"]);
  expect((await get("/s/nope/")).status).toBe(404);
  expect((await get("/s/a/wiki/missing/")).status).toBe(404);
  expect((await (await get("/s/a/api/status")).json()).building).toBe(false); // the space's own API
  expect((await get("/api/status")).status).toBe(404); // not at the root: the root holds the instance's routes
  expect(said.some((m) => m.includes("2 spaces: a, b"))).toBe(true);
  const spaces = await (await get("/api/spaces")).json();
  expect(spaces).toEqual({ spaces: [plain("a"), plain("b")], canCreate: false, default: "b" });
  // without default_space, the first
  const other = await start(instance(["x", "y"]));
  expect((await other.get("/")).headers.get("location")).toBe("/s/x/");
});

test("a broken first build of one space does not stop the others", async () => {
  const root = instance(["boom", "ok"]);
  const { get, said } = await start(root);
  expect((await get("/s/boom/")).status).toBe(404);
  expect(await (await get("/s/ok/")).text()).toBe("ok|/s/ok");
  expect(said.some((m) => m.startsWith("space boom:"))).toBe(true);
});

test("a private space is for its members alone: files, APIs and the listing answer 404 to anyone else; an open one is for everybody", async () => {
  const root = instance(["open", "priv"], { default_space: "priv", ...AUTH });
  const ada = person(root, "1"), bob = person(root, "2");
  hold(root, "priv", ada.id);
  const { get } = await start(root);
  const list = async (h?: Record<string, string>) => ((await (await get("/api/spaces", h)).json()) as { spaces: { name: string }[] }).spaces.map((s) => s.name);
  for (const who of [undefined, bob.cookie]) {
    expect((await get("/s/priv/", who)).status).toBe(404);
    expect((await get("/s/priv/api/status", who)).status).toBe(404);
    expect((await get("/s/priv/api/verify", who)).status).toBe(404);
    expect(await list(who)).toEqual(["open"]);
    expect((await get("/", who)).headers.get("location")).toBe("/s/open/"); // the default space is hidden: the first one visible
    expect((await get("/s/open/", who)).status).toBe(200);
  }
  // the same answer as a space that does not exist: nothing tells it is there
  expect(await (await get("/s/priv/")).text()).toBe(await (await get("/s/ghost/")).text());
  expect(await (await get("/s/priv/", { cookie: "cortex_session=forged" })).text()).toBe("Not found");
  expect(await (await get("/s/priv/", ada.cookie)).text()).toBe("priv|/s/priv");
  expect(await list(ada.cookie)).toEqual(["open", "priv"]);
  expect((await get("/", ada.cookie)).headers.get("location")).toBe("/s/priv/");
  expect(await (await get("/api/spaces", ada.cookie)).json()).toMatchObject({ canCreate: true, default: "priv" });
  expect(await (await get("/api/spaces", bob.cookie)).json()).toMatchObject({ canCreate: false, default: "open" }); // creating is for owners
  expect(await (await get("/api/spaces")).json()).toMatchObject({ canCreate: false });
});

test("without sign-in configured an open space stays open, a private one is hidden (nobody can be its member), and none can be created", async () => {
  const root = instance(["priv", "open"]);
  hold(root, "priv", "someone");
  const db = openAccounts(accountsFile(root)); addSpaceMember(db, "open", "someone", "owner"); db.close(); // members do not make a space private
  const { get, post, origin } = await start(root);
  expect(await (await get("/s/open/")).text()).toBe("open|/s/open");
  expect((await get("/s/priv/")).status).toBe(404);
  expect(((await (await get("/api/spaces")).json()) as { spaces: unknown[] }).spaces).toEqual([plain("open")]);
  expect((await post("/api/spaces", { name: "new" })).status).toBe(403);
  expect(existsSync(join(root, "spaces/new"))).toBe(false);
  expect((await post("/api/spaces", { name: "new" }, { origin })).status).toBe(403);
});

test("a private space never becomes open by losing its member rows; a broken store hides every space", async () => {
  const root = instance(["priv", "open"], AUTH);
  const ada = person(root, "1");
  hold(root, "priv", ada.id);
  const { get } = await start(root);
  expect((await get("/s/priv/", ada.cookie)).status).toBe(200);
  const db = openAccounts(accountsFile(root));
  db.run("delete from space_members"); // however the rows went (a manual edit, a bug): the space stays private
  expect(getSpace(db, "priv")?.visibility).toBe("private");
  expect((await get("/s/priv/", ada.cookie)).status).toBe(404);
  expect((await get("/s/priv/")).status).toBe(404);
  expect((await get("/s/open/")).status).toBe(200);
  db.run("drop table spaces"); // the store fails: closed for everyone, the open space too
  expect((await get("/s/open/")).status).toBe(404);
  expect((await get("/s/priv/", ada.cookie)).status).toBe(404);
  expect(((await (await get("/api/spaces", ada.cookie)).json()) as { spaces: unknown[] }).spaces).toEqual([]);
  db.close();
});

test("POST /api/spaces: same origin, signed in, a valid new name; the creator is its only member and sees it built", async () => {
  const root = instance(["first"], ANYONE);
  const ada = person(root, "1"), bob = person(root, "2");
  const { get, post, origin } = await start(root);
  const create = (name: unknown, h: Record<string, string> = { origin, ...ada.cookie }) => post("/api/spaces", { name }, h);
  expect((await post("/api/spaces", { name: "mine" }, ada.cookie)).status).toBe(403); // no Origin: a script, not the site
  expect((await create("mine", { origin: "https://evil.example", ...ada.cookie })).status).toBe(403);
  expect((await create("mine", { origin })).status).toBe(401); // not signed in
  expect((await create("mine", { origin, cookie: "cortex_session=forged" })).status).toBe(401);
  expect((await fetch(`${origin}/api/spaces`, { method: "PUT", headers: { origin, ...ada.cookie } })).status).toBe(405);
  for (const bad of ["", "A", "a b", "-a", "a/b", "..", "x".repeat(41), 3, undefined]) expect((await create(bad)).status).toBe(400);
  expect((await create("first")).status).toBe(409); // exists
  expect(existsSync(join(root, "spaces/mine"))).toBe(false); // nothing was created by the refused ones

  const ok = await create("mine");
  expect(ok.status).toBe(201);
  expect(await ok.json()).toEqual({ name: "mine", url: "/s/mine/" });
  expect(existsSync(join(root, "spaces/mine/wiki/index.md"))).toBe(true); // the same empty space `cortex space add` makes
  expect(existsSync(join(root, "spaces/mine/raw/.gitkeep"))).toBe(true);
  expect(members(root, "mine")).toEqual([ada.id]);
  const row = openAccounts(accountsFile(root)); // private, and its creator owns it
  expect([getSpace(row, "mine")?.visibility, spaceMembers(row, "mine").map((m) => m.role)]).toEqual(["private", ["owner"]]);
  row.close();
  expect(await (await get("/s/mine/", ada.cookie)).text()).toBe("mine|/s/mine"); // built, and served
  expect((await get("/s/mine/", bob.cookie)).status).toBe(404); // private by default
  expect((await get("/s/mine/")).status).toBe(404);
  expect(await (await get("/s/first/")).text()).toBe("first|/s/first"); // the others stay open
  expect((await create("mine")).status).toBe(409);
  expect(((await (await get("/api/spaces", ada.cookie)).json()) as { spaces: unknown[] }).spaces).toEqual([plain("first"), plain("mine")]);
  expect(((await (await get("/api/spaces", bob.cookie)).json()) as { spaces: unknown[] }).spaces).toEqual([plain("first")]);
});

test("POST /api/spaces is for the owners of a space unless site_spaces.create is \"anyone\"; the listing says who can", async () => {
  const root = instance(["first"], AUTH);
  const ada = person(root, "1"), bob = person(root, "2");
  hold(root, "first", ada.id); hold(root, "first", bob.id, "member");
  const { get, post, origin } = await start(root);
  const create = (who: { cookie: Record<string, string> }) => post("/api/spaces", { name: "mine" }, { origin, ...who.cookie });
  expect((await create(bob)).status).toBe(403); // a member is not an owner
  expect(await (await get("/api/spaces", bob.cookie)).json()).toMatchObject({ canCreate: false });
  expect(existsSync(join(root, "spaces/mine"))).toBe(false);
  expect(await (await get("/api/spaces", ada.cookie)).json()).toMatchObject({ canCreate: true });
  expect((await create(ada)).status).toBe(201);
  expect(existsSync(join(root, "spaces/mine"))).toBe(true);
  // the other value: anyone signed in
  const open = instance(["first"], ANYONE), eve = person(open, "3"), s2 = await start(open);
  expect(await (await s2.get("/api/spaces", eve.cookie)).json()).toMatchObject({ canCreate: true });
  expect((await s2.post("/api/spaces", { name: "eves" }, { origin: s2.origin, ...eve.cookie })).status).toBe(201);
});

test("POST /api/spaces { name, title?, content? }: content is recorded unless it is the default and writes the agent file; a schema, or a bad content or title, is a 400", async () => {
  const root = instance(["first"], ANYONE);
  const ada = person(root, "1");
  const { post, get, origin } = await start(root);
  const create = (body: object) => post("/api/spaces", body, { origin, ...ada.cookie });
  for (const extra of [{ schema: "notes" }, { schema: "schemas/x.md" }, { schema: null }, { content: [] }, { content: ["blog"] }, { content: ["notes", "notes"] }, { content: "notes" }, { content: 3 }, { title: 3 }, { title: "x".repeat(121) }]) {
    const r = await create({ name: "mine", ...extra });
    expect([JSON.stringify(extra), r.status, typeof (await r.json()).error]).toEqual([JSON.stringify(extra), 400, "string"]);
  }
  expect(existsSync(join(root, "spaces/mine"))).toBe(false);
  expect((await create({ name: "mine", title: "  Mes   notes ", content: ["notes"] })).status).toBe(201);
  expect(JSON.parse(readFileSync(join(root, "cortex.json"), "utf8")).spaces).toEqual({ mine: { content: ["notes"] } });
  expect(readFileSync(join(root, "spaces/mine/CLAUDE.md"), "utf8")).toContain("a space of personal notes");
  expect((await create({ name: "both", content: ["notes", "resources"] })).status).toBe(201);
  expect(readFileSync(join(root, "spaces/both/CLAUDE.md"), "utf8")).toContain("## From notes to pages");
  expect((await create({ name: "plain", content: null })).status).toBe(201); // resources, the default: no content key
  expect((await create({ name: "plain2", content: ["resources"] })).status).toBe(201);
  expect(JSON.parse(readFileSync(join(root, "cortex.json"), "utf8")).spaces).toEqual({ mine: { content: ["notes"] }, both: { content: ["resources", "notes"] } });
  expect(readFileSync(join(root, "spaces/plain/CLAUDE.md"), "utf8")).toContain("the second brain");
  const listed = (await (await get("/api/spaces", ada.cookie)).json()).spaces as { name: string; title: string | null; content: string[] }[];
  expect(listed.map((x) => [x.name, x.title, x.content]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([["both", null, ["resources", "notes"]], ["first", null, ["resources"]], ["mine", "Mes notes", ["notes"]], ["plain", null, ["resources"]], ["plain2", null, ["resources"]]]);
});

test("POST /api/spaces: a space whose first build fails is not left behind", async () => {
  const root = instance(["first"], ANYONE);
  const ada = person(root, "1");
  const { post, get, origin, said } = await start(root);
  const r = await post("/api/spaces", { name: "boom" }, { origin, ...ada.cookie });
  expect(r.status).toBe(500);
  expect(existsSync(join(root, "spaces/boom"))).toBe(false);
  expect(members(root, "boom")).toEqual([]);
  expect((await post("/api/spaces", { name: "boom", content: ["notes"] }, { origin, ...ada.cookie })).status).toBe(500);
  expect(JSON.parse(readFileSync(join(root, "cortex.json"), "utf8")).spaces ?? {}).toEqual({}); // its content is not left in cortex.json
  expect((await get("/s/boom/", ada.cookie)).status).toBe(404);
  expect(said.some((m) => m.startsWith("space boom:"))).toBe(true);
});

test("POST /api/sync at the root pulls and rebuilds every space (loopback only)", async () => {
  const root = instance(["a", "b"]);
  const { post, said, origin } = await start(root);
  const before = said.filter((m) => m.startsWith("site rebuilt")).length;
  expect((await post("/api/sync", {}, { origin, "x-forwarded-for": "1.2.3.4" })).status).toBe(403); // through the proxy
  expect((await post("/api/sync", {}, {})).status).toBe(200);
  const until = Date.now() + 10_000;
  while (said.filter((m) => m.startsWith("site rebuilt")).length < before + 2 && Date.now() < until) await Bun.sleep(20);
  expect(said.filter((m) => m.startsWith("site rebuilt")).length).toBe(before + 2);
});

test("the exports of several spaces never overlap: they share one build folder and its lock, so each waits for the other instead of failing", async () => {
  const root = instance(["a", "b", "c"]);
  // a stand-in for `cortex export`, which takes `site/.export.lock` (here: a folder, created atomically) and fails at once when it is held
  const lock = join(dir, "lock-" + Date.now()), guarded = join(dir, "guarded.ts");
  writeFileSync(guarded, `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
const [out, lock] = Bun.argv.slice(2);
try { mkdirSync(lock); } catch { console.error("an export is already running"); process.exit(1); }
await Bun.sleep(150);
mkdirSync(out, { recursive: true });
writeFileSync(out + "/index.html", "ok");
rmSync(lock, { recursive: true });
`);
  const { post, said } = await start(root, false, undefined, (_, out) => [process.execPath, guarded, out, lock]);
  const rebuilt = () => said.filter((m) => m.startsWith("site rebuilt")).length, before = rebuilt();
  expect((await post("/api/sync", {}, {})).status).toBe(200); // the three spaces are rebuilt at the same time
  const until = Date.now() + 10_000;
  while (rebuilt() < before + 3 && Date.now() < until) await Bun.sleep(20);
  expect(rebuilt()).toBe(before + 3);
  expect(said.filter((m) => m.startsWith("export failed"))).toEqual([]);
});

// ---- the administration of a space: /s/<space>/api/space

const manage = async (extra: object = {}) => {
  const root = instance(["open", "mine"], { ...ANYONE, ...extra });
  const ada = person(root, "1"), bob = person(root, "2"), eve = person(root, "3");
  hold(root, "mine", ada.id); hold(root, "mine", bob.id, "member");
  return { root, ada, bob, eve, ...(await start(root)) };
};
const isJson = async (r: Response) => ({ status: r.status, body: (await r.json().catch(() => undefined)) as any });

test("GET /s/<space>/api/space: members only (404 to anyone else, whatever the visibility), the title is shown in the listing", async () => {
  const { ada, bob, eve, get, root } = await manage();
  const info = await isJson(await get("/s/mine/api/space", ada.cookie));
  expect(info.status).toBe(200);
  expect(info.body).toMatchObject({ name: "mine", title: null, visibility: "private", read_only: false, content: ["resources"], custom_schema: false, storage: "instance", you: "owner" });
  expect(info.body).not.toHaveProperty("kind");
  expect(info.body.members.map((m: { id: string; role: string }) => [m.id, m.role])).toEqual([[ada.id, "owner"], [bob.id, "member"]]);
  expect((await isJson(await get("/s/mine/api/space", bob.cookie))).body.you).toBe("member"); // a member reads, never changes
  for (const who of [undefined, eve.cookie, { cookie: "cortex_session=forged" }]) expect((await get("/s/mine/api/space", who)).status).toBe(404);
  expect((await get("/s/open/api/space", eve.cookie)).status).toBe(404); // open, but not a member: nothing to administer from the web
  expect((await get("/s/open/api/space")).status).toBe(404);
  mkdirSync(join(root, "spaces/mine/.git"));
  writeFileSync(join(root, "cortex.json"), JSON.stringify({ ...ANYONE, spaces: { mine: { content: ["notes", "resources"], schema: "schemas/mine.md" } } }));
  expect((await isJson(await get("/s/mine/api/space", ada.cookie))).body).toMatchObject({ content: ["notes", "resources"], custom_schema: true, storage: "own repo" });
});

test("PATCH /s/<space>/api/space: owners set the title, the visibility and read-only; the slug never changes", async () => {
  const { ada, bob, eve, get, send, origin } = await manage();
  const patch = (body: unknown, who: Record<string, string> = ada.cookie, h: Record<string, string> = { origin }) => send("PATCH", "/s/mine/api/space", body, { ...h, ...who });
  expect((await isJson(await patch({ title: "  Ma   veille  ", name: "other" }))).body).toMatchObject({ name: "mine", title: "Ma veille" });
  expect(await (await get("/api/spaces", ada.cookie)).json()).toMatchObject({ spaces: [{ name: "mine", title: "Ma veille" }, plain("open")] });
  expect((await isJson(await patch({ read_only: true }))).body.read_only).toBe(true);
  expect((await isJson(await patch({ visibility: "open", read_only: false }))).body).toMatchObject({ visibility: "open", read_only: false });
  expect((await get("/s/mine/", eve.cookie)).status).toBe(200); // open now
  expect((await isJson(await patch({ visibility: "private", title: null }))).body).toMatchObject({ visibility: "private", title: null });
  expect((await get("/s/mine/", eve.cookie)).status).toBe(404);
  expect((await patch({ title: 3 })).status).toBe(400);
  expect((await patch({ title: "x".repeat(121) })).status).toBe(400);
  expect((await patch({ visibility: "secret" })).status).toBe(400);
  expect((await patch({ read_only: "yes" })).status).toBe(400);
  expect((await patch({})).status).toBe(400);
  expect((await patch({ title: "x" }, bob.cookie)).status).toBe(403); // a member
  expect((await patch({ title: "x" }, eve.cookie)).status).toBe(404); // a stranger
  expect((await patch({ title: "x" }, {})).status).toBe(404);
  expect((await patch({ title: "x" }, ada.cookie, {})).status).toBe(403); // no Origin
  expect((await patch({ title: "x" }, ada.cookie, { origin: "https://evil.example" })).status).toBe(403);
  expect((await isJson(await get("/s/mine/api/space", ada.cookie))).body.title).toBeNull();
  expect((await send("PUT", "/s/mine/api/space", {}, { origin, ...ada.cookie })).status).toBe(405);
});

test("PATCH /s/<space>/api/space { content }: owners only, validated before anything is applied, rewrites the agent file and cortex.json (the default leaves no entry)", async () => {
  const { ada, bob, eve, send, origin, root, said } = await manage();
  const patch = (body: unknown, who: Record<string, string> = ada.cookie, h: Record<string, string> = { origin }) => send("PATCH", "/s/mine/api/space", body, { ...h, ...who });
  const config = () => JSON.parse(readFileSync(join(root, "cortex.json"), "utf8")).spaces;
  const agent = () => readFileSync(join(root, "spaces/mine/CLAUDE.md"), "utf8");
  expect((await isJson(await patch({ content: ["notes", "resources"] }))).body).toMatchObject({ content: ["resources", "notes"], custom_schema: false }); // alone: not an empty patch
  expect(config()).toEqual({ mine: { content: ["resources", "notes"] } });
  await Bun.sleep(300); // the export knows what the space holds: its site is rebuilt
  expect(said.filter((m) => m.startsWith("site rebuilt")).length).toBeGreaterThan(2);
  expect(agent()).toContain("## From notes to pages");
  expect((await isJson(await patch({ content: ["notes"], title: "Notes" }))).body).toMatchObject({ content: ["notes"], title: "Notes" });
  expect(agent()).toContain("a space of personal notes");
  for (const bad of [[], ["blog"], ["notes", "notes"], "notes", null, 3]) expect([JSON.stringify(bad), (await patch({ content: bad })).status]).toEqual([JSON.stringify(bad), 400]);
  expect((await patch({ content: ["resources"], title: 3 })).status).toBe(400); // one bad field: nothing is applied
  expect(config()).toEqual({ mine: { content: ["notes"] } });
  expect((await patch({ content: ["resources"] }, bob.cookie)).status).toBe(403); // a member
  expect((await patch({ content: ["resources"] }, eve.cookie)).status).toBe(404); // a stranger
  expect((await patch({ content: ["resources"] }, ada.cookie, {})).status).toBe(403); // no Origin
  expect(config()).toEqual({ mine: { content: ["notes"] } });
  expect((await isJson(await patch({ content: ["resources"] }))).body.content).toEqual(["resources"]);
  expect(config()).toBeUndefined(); // the default is not recorded, the empty entry is dropped
  expect(agent()).toContain("the second brain");
});

test("members: owners change roles and remove people; the last owner stays; a stranger cannot", async () => {
  const { root, ada, bob, eve, send, origin } = await manage();
  const act = (method: string, id: string, body?: unknown, who = ada.cookie) => send(method, `/s/mine/api/space/members/${id}`, body, { origin, ...who });
  expect((await act("DELETE", ada.id)).status).toBe(409); // the last owner
  expect((await act("PATCH", ada.id, { role: "member" })).status).toBe(409);
  expect((await act("PATCH", bob.id, { role: "root" })).status).toBe(400);
  expect((await act("PATCH", eve.id, { role: "owner" })).status).toBe(404); // not a member
  expect((await act("DELETE", bob.id, undefined, bob.cookie)).status).toBe(403); // a member cannot, not even to leave
  expect((await act("PATCH", bob.id, { role: "owner" }, eve.cookie)).status).toBe(404);
  const promoted = await isJson(await act("PATCH", bob.id, { role: "owner" }));
  expect(promoted.body.members.map((m: { role: string }) => m.role)).toEqual(["owner", "owner"]);
  expect((await act("PATCH", ada.id, { role: "member" }, bob.cookie)).status).toBe(200); // bob owns it now
  expect((await act("DELETE", ada.id)).status).toBe(403); // ada is a plain member now
  expect((await act("DELETE", ada.id, undefined, bob.cookie)).status).toBe(200);
  expect(members(root, "mine")).toEqual([bob.id]);
  expect((await act("DELETE", bob.id, undefined, bob.cookie)).status).toBe(409);
});

test("invitations: a single-use link, 7 days, stored hashed; accepted from the root; a private space stays hidden until then", async () => {
  const { root, ada, bob, eve, get, send, origin } = await manage();
  const invite = (body: unknown = {}, who = ada.cookie) => send("POST", "/s/mine/api/space/invites", body, { origin, ...who });
  expect((await invite({}, bob.cookie)).status).toBe(403);
  expect((await invite({}, eve.cookie)).status).toBe(404);
  expect((await invite({ role: "root" })).status).toBe(400);
  const made = await isJson(await invite({ role: "owner" }));
  expect(made.status).toBe(201);
  expect(made.body.url).toMatch(/^\/s\/mine\/account\/invite\/\?token=[A-Za-z0-9_-]{43}$/);
  const tokenOf = (url: string) => url.split("token=")[1]!;
  const token = tokenOf(made.body.url);
  expect(Date.parse(made.body.expires_at) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
  const db = openAccounts(accountsFile(root));
  expect(JSON.stringify(db.query("select * from space_invites").all())).not.toContain(token); // only a hash
  db.close();
  expect((await isJson(await get("/s/mine/api/space/invites", ada.cookie))).body.invites.map((i: { id: string; role: string }) => [i.id, i.role])).toEqual([[made.body.id, "owner"]]);
  expect((await get("/s/mine/api/space/invites", bob.cookie)).status).toBe(403);
  // the site's own page is answered to someone who is not a member, for a valid token only
  const page = await get(made.body.url);
  expect([page.status, page.headers.get("referrer-policy"), page.headers.get("cache-control")]).toEqual([200, "no-referrer", "no-store"]);
  expect(await page.text()).toBe("invite page of /s/mine");
  expect(page.headers.get("set-cookie")).toBe(`cortex_invite=${token}; Path=/s/mine/; Max-Age=900; HttpOnly; SameSite=Lax`);
  expect((await get(`/s/mine/account/invite/?token=${"x".repeat(43)}`)).status).toBe(404);
  expect((await get("/s/mine/account/invite/")).status).toBe(404);
  expect((await get(`/s/open/account/invite/?token=${token}`)).headers.get("set-cookie")).toBeNull(); // another space: its own page (it is open), no lending for a token that is not its own
  // the link of the earlier form leads there, still hidden from caches and referrers
  const legacy = await get(`/s/mine/invite/${token}`);
  expect([legacy.status, legacy.headers.get("location"), legacy.headers.get("cache-control"), legacy.headers.get("referrer-policy")]).toEqual([302, made.body.url, "no-store", "no-referrer"]);
  expect((await get(`/s/mine/invite/${"x".repeat(43)}`)).status).toBe(404);
  // the site's shell is lent to the browser that holds the invitation, nothing else of the space is
  const holds = { cookie: `cortex_invite=${token}` };
  for (const lent of ["/s/mine/_app/immutable/app.js", "/s/mine/favicon.svg"]) expect([lent, (await get(lent, holds)).status, (await get(lent)).status]).toEqual([lent, 200, 404]);
  for (const shut of ["/s/mine/", "/s/mine/wiki/a/", "/s/mine/service-worker.js", "/s/mine/api/space", "/s/mine/api/status", "/s/mine/account/invite/"]) expect([shut, (await get(shut, holds)).status]).toEqual([shut, 404]);
  expect((await get("/s/mine/_app/immutable/app.js", { cookie: `cortex_invite=${"y".repeat(43)}` })).status).toBe(404);
  expect((await send("POST", "/s/mine/_app/immutable/app.js", undefined, { origin, ...holds })).status).toBe(404);
  expect((await get("/s/mine/", eve.cookie)).status).toBe(404);
  const accept = (t: string, h: Record<string, string> = { origin, ...eve.cookie }) => send("POST", `/api/invites/${t}/accept`, undefined, h);
  expect((await accept(token, { origin })).status).toBe(401);
  expect((await accept(token, eve.cookie)).status).toBe(403); // no Origin
  expect((await accept(token, { origin: "https://evil.example", ...eve.cookie })).status).toBe(403);
  expect((await accept("y".repeat(43))).status).toBe(404);
  expect((await isJson(await accept(token))).body).toEqual({ space: "mine", role: "owner", url: "/s/mine/" });
  expect((await get("/s/mine/", eve.cookie)).status).toBe(200);
  expect(members(root, "mine").includes(eve.id)).toBe(true);
  const frank = person(root, "4");
  expect((await accept(token, { origin, ...frank.cookie })).status).toBe(404); // single use
  expect((await get(made.body.url)).status).toBe(404);
  expect((await get("/s/mine/_app/immutable/app.js", holds)).status).toBe(404); // the cookie dies with the invitation
  expect((await get("/s/mine/api/space/invites", ada.cookie).then(isJson)).body.invites).toEqual([]);
  // someone already in keeps their role and does not spend the link
  const again = tokenOf((await isJson(await invite({ role: "owner" }))).body.url);
  expect((await isJson(await accept(again, { origin, ...bob.cookie }))).body.role).toBe("member");
  expect((await get(`/s/mine/account/invite/?token=${again}`)).status).toBe(200);
  // revoked, and expired
  const rev = await isJson(await invite()), revToken = tokenOf(rev.body.url);
  expect((await send("DELETE", `/s/mine/api/space/invites/${rev.body.id}`, undefined, { origin, ...bob.cookie })).status).toBe(403);
  expect((await send("DELETE", `/s/mine/api/space/invites/${rev.body.id}`, undefined, { origin, ...ada.cookie })).status).toBe(200);
  expect((await send("DELETE", `/s/mine/api/space/invites/${rev.body.id}`, undefined, { origin, ...ada.cookie })).status).toBe(404);
  expect((await accept(revToken, { origin, ...frank.cookie })).status).toBe(404);
  const old = tokenOf((await isJson(await invite())).body.url);
  const w = openAccounts(accountsFile(root)); w.run("update space_invites set expires_at = 1"); w.close();
  expect((await accept(old, { origin, ...frank.cookie })).status).toBe(404);
  expect((await get(`/s/mine/account/invite/?token=${old}`)).status).toBe(404);
  expect((await get(`/s/mine/invite/${old}`)).status).toBe(404);
});

test("archive: typed confirmation, out of spaces/, not served nor listed, restorable by an owner with its people; a space with its own repository is refused", async () => {
  const { root, ada, bob, eve, get, send, origin, said } = await manage();
  const archive = (confirm: unknown, who = ada.cookie, name = "mine") => send("POST", `/s/${name}/api/space/archive`, { confirm }, { origin, ...who });
  expect((await archive("nope")).status).toBe(400);
  expect((await archive(undefined)).status).toBe(400);
  expect((await archive("mine", bob.cookie)).status).toBe(403);
  expect((await archive("mine", eve.cookie)).status).toBe(404);
  mkdirSync(join(root, "spaces/mine/.git"));
  expect((await archive("mine")).status).toBe(409); // its own repository: the CLI only
  expect(existsSync(join(root, "spaces/mine/wiki"))).toBe(true);
  writeFileSync(join(root, "cortex.json"), JSON.stringify({ ...ANYONE, default_space: "mine" }));
  rmSync(join(root, "spaces/mine/.git"), { recursive: true });
  expect((await archive("mine")).status).toBe(200);
  expect(existsSync(join(root, "spaces/mine"))).toBe(false);
  const kept = readdirSync(join(root, ".cortex/archive")).filter((d) => /^mine-\d{8}-\d{6}$/.test(d));
  expect(kept.length).toBe(1);
  expect(existsSync(join(root, ".cortex/archive", kept[0]!, "wiki"))).toBe(true);
  expect(JSON.parse(readFileSync(join(root, "cortex.json"), "utf8")).default_space ?? null).toBeNull(); // the CLI no longer fails on it
  expect((await get("/s/mine/", ada.cookie)).status).toBe(404);
  expect((await get("/s/mine/api/space", ada.cookie)).status).toBe(404);
  expect(((await (await get("/api/spaces", ada.cookie)).json()) as { spaces: { name: string }[] }).spaces.map((s) => s.name)).toEqual(["open"]);
  expect(said.some((m) => m.startsWith("space mine archived"))).toBe(true);
  // the rows are kept: its owners find it, others do not, and nobody can take the name meanwhile
  const list = async (who?: Record<string, string>) => ((await (await get("/api/spaces/archived", who)).json()) as { archived?: { name: string; archived_at: string }[] }).archived;
  expect((await list(ada.cookie))?.map((a) => a.name)).toEqual(["mine"]);
  expect(Date.parse((await list(ada.cookie))![0]!.archived_at)).toBeGreaterThan(Date.now() - 60_000);
  expect(await list(bob.cookie)).toEqual([]); // a member, not an owner
  expect(await list(eve.cookie)).toEqual([]);
  expect((await get("/api/spaces/archived")).status).toBe(401);
  expect((await send("POST", "/api/spaces", { name: "mine" }, { origin, ...ada.cookie })).status).toBe(409);
  const restore = (who: Record<string, string> = ada.cookie, h: Record<string, string> = { origin }) => send("POST", "/api/spaces/mine/restore", undefined, { ...h, ...who });
  expect((await restore(eve.cookie)).status).toBe(404);
  expect((await restore(bob.cookie)).status).toBe(404);
  expect((await restore({})).status).toBe(401);
  expect((await restore(ada.cookie, {})).status).toBe(403);
  expect((await send("POST", "/api/spaces/ghost/restore", undefined, { origin, ...ada.cookie })).status).toBe(404);
  expect((await isJson(await restore())).body).toEqual({ name: "mine", url: "/s/mine/" });
  expect(await (await get("/s/mine/", ada.cookie)).text()).toBe("mine|/s/mine");
  expect(await (await get("/s/mine/", eve.cookie)).status).toBe(404); // private as before
  expect((await get("/s/mine/", bob.cookie)).status).toBe(200); // its people are back
  expect(members(root, "mine").sort()).toEqual([ada.id, bob.id].sort());
  expect(await list(ada.cookie)).toEqual([]);
  expect((await restore()).status).toBe(404); // not archived any more
});

test("restore is refused (409) when a live space has the name", async () => {
  const { root, ada, send, origin } = await manage();
  expect((await send("POST", "/s/mine/api/space/archive", { confirm: "mine" }, { origin, ...ada.cookie })).status).toBe(200);
  mkdirSync(join(root, "spaces/mine/wiki"), { recursive: true }); // what a manual `cortex space add` would leave
  expect((await send("POST", "/api/spaces/mine/restore", undefined, { origin, ...ada.cookie })).status).toBe(409);
});

test("a space's conversations, journeys and favorites are served under /s/<space>/api, behind the same visibility check", async () => {
  const root = instance(["open", "priv"], AUTH);
  const ada = person(root, "1"), bob = person(root, "2");
  hold(root, "priv", ada.id);
  const { get, send } = await start(root), origin = "http://localhost"; // the account routes accept the origins of auth.public_urls
  const turns = [{ question: "q", answer: "a" }];
  const save = (space: string, who: Record<string, string>) => send("POST", `/s/${space}/api/conversations`, { turns }, { origin, ...who });
  expect((await save("priv", ada.cookie)).status).toBe(201);
  expect((await save("priv", bob.cookie)).status).toBe(404); // not a member: the space does not exist for them
  expect((await save("priv", {})).status).toBe(404);
  expect((await get("/s/priv/api/journeys", bob.cookie)).status).toBe(404);
  expect((await get("/s/priv/api/me/state", bob.cookie)).status).toBe(404);
  expect((await save("open", bob.cookie)).status).toBe(201);
  expect((await save("open", {})).status).toBe(401); // open, but saving needs an account
  const mine = async (space: string, who: Record<string, string>) => ((await (await get(`/s/${space}/api/conversations`, who)).json()) as { conversations: unknown[] }).conversations.length;
  expect([await mine("priv", ada.cookie), await mine("open", ada.cookie), await mine("open", bob.cookie)]).toEqual([1, 0, 1]);
  expect((await send("PUT", "/s/open/api/me/state", { favs: ["wiki/x"] }, { origin, ...ada.cookie })).status).toBe(200);
  expect(await (await get("/s/open/api/me/state", ada.cookie)).json()).toEqual({ favs: ["wiki/x"] });
  expect(await (await get("/s/priv/api/me/state", ada.cookie)).json()).toEqual({});
});

test("the share target: /s/<space>/share/ delivers into that space (behind its visibility check), the root /share/ into the default one", async () => {
  const root = instance(["a", "b", "priv"], { ...AUTH, default_space: "b" });
  const ada = person(root, "1"), bob = person(root, "2");
  hold(root, "priv", ada.id);
  const { get, send } = await start(root);
  const share = (path: string, url: string, who?: Record<string, string>) => send("POST", path, { url }, who ?? {});
  const unreachable = (n: string) => `http://127.0.0.1:1/${n}`; // never fetched: a failed entry stays in the space's inbox/
  const inbox = (space: string) => { try { return readdirSync(join(root, "spaces", space, "inbox")); } catch { return []; } };
  const manifest = await (await get("/s/a/share/manifest.webmanifest")).json() as { scope: string };
  expect(manifest.scope).toBe("/s/a/share/");
  expect(await (await get("/share/manifest.webmanifest")).json()).toMatchObject({ scope: "/share/" });
  expect((await get("/s/a/share/")).status).toBe(200);
  expect((await share("/s/a/share/api", unreachable("a"))).status).toBe(200);
  expect((await share("/share/api", unreachable("root"))).status).toBe(200);
  expect((await share("/s/priv/share/api", unreachable("p"), bob.cookie)).status).toBe(404); // not a member
  expect((await get("/s/priv/share/", bob.cookie)).status).toBe(404);
  expect((await share("/s/priv/share/api", unreachable("p"), ada.cookie)).status).toBe(200);
  const until = Date.now() + 5000;
  while ((!inbox("a").length || !inbox("b").length || !inbox("priv").length) && Date.now() < until) await Bun.sleep(20);
  expect([inbox("a").length, inbox("b").length, inbox("priv").length]).toEqual([1, 1, 1]); // each in its own space; the default one got the root's
});

test("a share sent from one space's site to another's (the Add page's destination): the same visibility check as for that space's own site, in JSON and multipart", async () => {
  const root = instance(["a", "priv", "other"], { ...AUTH, default_space: "a" });
  const ada = person(root, "1"), bob = person(root, "2");
  hold(root, "priv", ada.id); // private: ada alone
  hold(root, "other", bob.id); // private: bob alone
  const { origin, send } = await start(root);
  const inbox = (space: string) => { try { return readdirSync(join(root, "spaces", space, "inbox")); } catch { return []; } };
  const form = () => { const f = new FormData(); f.set("as", "resource"); f.append("file", new File(["du texte"], "liste.txt", { type: "text/plain" })); return f; };
  const json = (space: string, who: Record<string, string>) => send("POST", `/s/${space}/share/api`, { url: "http://127.0.0.1:1/x", as: "resource" }, { origin, ...who });
  const multipart = (space: string, who: Record<string, string>) => fetch(`${origin}/s/${space}/share/api`, { method: "POST", headers: { origin, ...who }, body: form() });
  // bob (a member of "other" only) is a stranger to "priv": the space does not exist for him, whatever the page the request leaves from
  expect((await json("priv", bob.cookie)).status).toBe(404);
  expect((await multipart("priv", bob.cookie)).status).toBe(404);
  expect((await json("priv", {})).status).toBe(404); // signed out
  expect((await multipart("priv", {})).status).toBe(404);
  await Bun.sleep(50);
  expect(inbox("priv")).toEqual([]);
  // ada (a member of "priv") sends to it, and only to it
  expect((await json("priv", ada.cookie)).status).toBe(200);
  expect((await multipart("priv", ada.cookie)).status).toBe(200);
  expect((await json("other", ada.cookie)).status).toBe(404);
  const until = Date.now() + 5000;
  while (inbox("priv").length < 2 && Date.now() < until) await Bun.sleep(20);
  expect(inbox("priv").length).toBeGreaterThanOrEqual(2);
  expect(inbox("other")).toEqual([]);
  expect(inbox("a")).toEqual([]);
});

test("the browser extension (a chrome-extension:// Origin) shares to a private space with the member's session cookie, and only with it", async () => {
  const root = instance(["a", "priv"], { ...AUTH, default_space: "a" });
  const ada = person(root, "1");
  hold(root, "priv", ada.id);
  const { send } = await start(root);
  const ext = `chrome-extension://${"a".repeat(32)}`;
  expect((await send("POST", "/s/priv/share/api", { text: "Un texte capturé", title: "T" }, { origin: ext })).status).toBe(404);
  const ok = await send("POST", "/s/priv/share/api", { text: "Un texte capturé", title: "T" }, { origin: ext, ...ada.cookie });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("access-control-allow-origin")).toBe(ext);
});

test("a link or a captured page is refused (409, with the reason) by a space of notes; a typed text takes the space's content and is delivered", async () => {
  const root = instance(["a", "n"], { ...AUTH, default_space: "a", spaces: { n: { content: ["notes"] } } });
  const { send } = await start(root);
  const share = (space: string, body: object) => send("POST", `/s/${space}/share/api`, body, {});
  const link = await share("n", { url: "http://127.0.0.1:1/x" });
  expect([link.status, await link.text()]).toEqual([409, expect.stringContaining("space n holds notes, not resources")]);
  expect((await share("n", { text: "Un texte capturé", url: "http://127.0.0.1:1/y" })).status).toBe(409); // a captured page has an origin: a resource
  expect((await share("a", { text: "Une idée que je viens de taper." })).status).toBe(200); // typed: what the space holds
  expect((await share("n", { text: "Une idée tapée sur le téléphone." })).status).toBe(200);
  expect((await share("a", { url: "http://127.0.0.1:1/ok" })).status).toBe(200);
  const until = Date.now() + 5000, raws = (space: string) => { try { return readdirSync(join(root, "spaces", space, "raw", String(new Date().getFullYear()), String(new Date().getMonth() + 1).padStart(2, "0"))).length; } catch { return 0; } };
  while ((!raws("a") || !raws("n")) && Date.now() < until) await Bun.sleep(20);
  expect([raws("a"), raws("n")]).toEqual([1, 1]); // the typed texts became sources (the unreachable link stays in a's inbox/)
});

test("an explicit as on a share (the site's Add page): the source is that kind, a space that leaves it out answers 409, a bad as 400, a read-only space 409", async () => {
  const root = instance(["a", "n", "both"], { ...AUTH, default_space: "a", spaces: { n: { content: ["notes"] }, both: { content: ["notes", "resources"] } } });
  const { send } = await start(root);
  const share = (space: string, body: object) => send("POST", `/s/${space}/share/api`, body, {});
  const refused = await share("a", { title: "Idée", text: "x", as: "note" });
  expect([refused.status, await refused.text()]).toEqual([409, expect.stringContaining("space a holds resources, not notes")]);
  expect((await share("n", { title: "Idée", text: "x", as: "resource" })).status).toBe(409);
  expect((await share("both", { title: "Idée", text: "x", as: "other" })).status).toBe(400);
  const body = "Voir [la doc](https://127.0.0.1:1/doc).\n\n- [ ] à faire";
  expect((await share("both", { title: "Une note", text: body, note: "à relire", as: "note" })).status).toBe(200);
  expect((await share("both", { title: "Une ressource", text: "Un texte gardé comme ressource, tapé à la main.", as: "resource" })).status).toBe(200);
  const sources = () => { try { return (readdirSync(join(root, "spaces/both/raw"), { recursive: true }) as string[]).filter((f) => f.endsWith("source.md")).map((f) => readFileSync(join(root, "spaces/both/raw", f), "utf8")); } catch { return []; } };
  const until = Date.now() + 5000;
  while (sources().length < 2 && Date.now() < until) await Bun.sleep(20);
  const by = (title: string) => sources().find((s) => s.includes(`title: ${title}`)) ?? "";
  expect(by("Une note")).toContain("content: note");
  expect(by("Une note")).toContain(body); // the link stays in the text, in Markdown
  expect(by("Une note")).toContain("à relire");
  expect(by("Une ressource")).toContain("content: resource");
  expect(readdirSync(join(root, "spaces/both/inbox")).filter((f) => !f.startsWith("."))).toEqual([]); // the side file left with its entry
});

test("an uploaded file (multipart share): a PDF is a resource, refused by a space of notes (409); a text file takes the space's content, or the as; the note goes with it", async () => {
  const root = instance(["n", "both"], { ...AUTH, default_space: "both", spaces: { n: { content: ["notes"] }, both: { content: ["notes", "resources"] } } });
  const { origin } = await start(root);
  const upload = (space: string, files: [string, BlobPart][], fields: Record<string, string> = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    for (const [name, body] of files) form.append("file", new File([body], name));
    return fetch(`${origin}/s/${space}/share/api`, { method: "POST", body: form });
  };
  const pdf = "%PDF-1.4\nnot really a document";
  const refused = await upload("n", [["doc.pdf", pdf]]);
  expect([refused.status, await refused.text()]).toEqual([409, expect.stringContaining("space n holds notes, not resources")]);
  expect((await upload("n", [["idee.md", "# Idée\n\nUn texte"], ["doc.pdf", pdf]])).status).toBe(409); // one entry refused: nothing is delivered
  expect(existsSync(join(root, "spaces/n/inbox"))).toBe(false);
  expect((await upload("both", [["x.exe", "MZ"]])).status).toBe(415);
  expect((await upload("both", [["Ma liste.txt", "du texte brut, tapé à la main"], ["resume.md", "# Résumé\n\nUn autre texte"]], { note: "à relire" })).status).toBe(200);
  expect((await upload("both", [["encore.md", "# Encore\n\nGardé comme ressource"]], { as: "resource" })).status).toBe(200);
  const sources = () => { try { return (readdirSync(join(root, "spaces/both/raw"), { recursive: true }) as string[]).filter((f) => f.endsWith("source.md")).map((f) => readFileSync(join(root, "spaces/both/raw", f), "utf8")); } catch { return []; } };
  const until = Date.now() + 5000;
  while (sources().length < 3 && Date.now() < until) await Bun.sleep(20);
  const by = (title: string) => sources().find((s) => s.includes(`title: ${title}`)) ?? "";
  expect(by("Ma liste")).toContain("content: note"); // a text with no heading takes its file's name; a text takes the space's content
  expect(by("Ma liste")).toContain("à relire");
  expect(by("Résumé")).toContain("content: note");
  expect(by("Encore")).toContain("content: resource");
  expect(readdirSync(join(root, "spaces/both/inbox")).filter((f) => !f.startsWith("."))).toEqual([]);
});

test("a note with attachments (multipart share): each file is its own source tied to the note both ways; the attachment's own kind is checked", async () => {
  const root = instance(["n", "both"], { ...AUTH, default_space: "both", spaces: { n: { content: ["notes"] }, both: { content: ["notes", "resources"] } } });
  const { origin } = await start(root);
  const share = (space: string, files: [string, BlobPart][]) => {
    const form = new FormData();
    form.set("as", "note"); form.set("title", "Une réunion"); form.set("text", "Le compte rendu de la réunion du lundi.");
    for (const [name, body] of files) form.append("file", new File([body], name));
    return fetch(`${origin}/s/${space}/share/api`, { method: "POST", body: form });
  };
  const refused = await share("n", [["devis.pdf", "%PDF-1.4 x"]]); // a note is taken by a notes space, its PDF (a resource) is not
  expect([refused.status, await refused.text()]).toEqual([409, expect.stringContaining("space n holds notes, not resources")]);
  expect(existsSync(join(root, "spaces/n/inbox"))).toBe(false);
  expect((await share("both", [["Devis.txt", "Le devis du fournisseur, détaillé, tapé à la main."]])).status).toBe(200);
  const sources = () => { try { return (readdirSync(join(root, "spaces/both/raw"), { recursive: true }) as string[]).filter((f) => f.endsWith("source.md")).map((f) => ({ id: f.split("/").at(-2)!, text: readFileSync(join(root, "spaces/both/raw", f), "utf8") })); } catch { return []; } };
  const until = Date.now() + 5000;
  while (sources().length < 2 && Date.now() < until) await Bun.sleep(20);
  const note = sources().find((s) => s.text.includes("title: Une réunion"))!, att = sources().find((s) => s.text.includes("title: Devis"))!;
  expect(note.text).toContain(`linked: [${att.id}]`);
  expect(att.text).toContain(`linked_from: [${note.id}]`);
  expect(note.text).toContain("content: note");
  expect(readdirSync(join(root, "spaces/both/inbox")).filter((f) => !f.startsWith("."))).toEqual([]);
});

test("POST /s/<space>/api/markdown draws a Markdown text as the wiki does (sanitized), same origin only", async () => {
  const root = instance(["a"], { ...AUTH, default_space: "a" });
  const { send, origin } = await start(root);
  const r = await send("POST", "/s/a/api/markdown", { md: "# Titre\n\n**gras** <script>x</script>" }, { origin });
  const { html } = await r.json() as { html: string };
  expect(html).toContain("<h1");
  expect(html).toContain("<strong>gras</strong>");
  expect(html).not.toContain("<script");
  expect((await send("POST", "/s/a/api/markdown", { md: "x" }, {})).status).toBe(403); // no Origin
  expect((await send("POST", "/s/a/api/markdown", { md: "x" }, { origin: "http://evil.example" })).status).toBe(403);
  expect((await send("POST", "/s/a/api/markdown", { md: 1 }, { origin })).status).toBe(400);
  expect((await send("GET", "/s/a/api/markdown", undefined, { origin })).status).toBe(405);
});

test("with --sync the creation commit holds the space's wiki, raw and agent file (and cortex.json for a content)", async () => {
  const d = mkdtempSync(join(tmpdir(), "cortex-spaces-sync-")), sh = (cwd: string, ...a: string[]) => { const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stderr: "pipe", stdout: "pipe" }); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  sh(d, "init", "-q", "--bare", "-b", "main", "remote.git"); sh(d, "clone", "-q", "remote.git", "seed");
  mkdirSync(join(d, "seed/spaces/first/wiki"), { recursive: true });
  writeFileSync(join(d, "seed/spaces/first/wiki/x.md"), "x\n"); writeFileSync(join(d, "seed/cortex.json"), JSON.stringify(ANYONE));
  sh(join(d, "seed"), "add", "-A"); sh(join(d, "seed"), "commit", "-qm", "init"); sh(join(d, "seed"), "push", "-q", "-u", "origin", "main");
  sh(d, "clone", "-q", "remote.git", "work");
  const root = join(d, "work"), ada = person(root, "1");
  const { post, send, origin } = await start(root, true);
  expect((await post("/api/spaces", { name: "mine", content: ["notes"] }, { origin, ...ada.cookie })).status).toBe(201);
  const files = sh(d, "--git-dir=remote.git", "ls-tree", "-r", "--name-only", "main").split("\n");
  expect(files).toEqual(expect.arrayContaining(["spaces/mine/CLAUDE.md", "spaces/mine/wiki/index.md", "spaces/mine/raw/.gitkeep", "cortex.json"]));
  expect(sh(d, "--git-dir=remote.git", "show", "main:cortex.json")).toContain('"notes"');
  expect(sh(d, "--git-dir=remote.git", "show", "main:spaces/mine/CLAUDE.md")).toContain("a space of personal notes");
  expect((await post("/api/spaces", { name: "plain" }, { origin, ...ada.cookie })).status).toBe(201);
  expect(sh(d, "--git-dir=remote.git", "ls-tree", "-r", "--name-only", "main")).toContain("spaces/plain/CLAUDE.md");
  expect((await send("PATCH", "/s/mine/api/space", { content: ["resources", "notes"] }, { origin, ...ada.cookie })).status).toBe(200); // a change of content is committed with its agent file
  expect(sh(d, "--git-dir=remote.git", "show", "main:spaces/mine/CLAUDE.md")).toContain("the second brain");
  expect(sh(d, "--git-dir=remote.git", "show", "main:cortex.json")).toContain('"resources"');
  expect(sh(join(d, "work"), "log", "-1", "--format=%s")).toBe("space: mine holds resources and notes");
});

test("the service worker of a space answers right after its creation, and while it is rebuilt; every 404 under /s/<name>/ says which branch answered", async () => {
  const root = instance(["first"], ANYONE);
  const ada = person(root, "1");
  const { get, post, origin, said } = await start(root);
  expect((await post("/api/spaces", { name: "fresh" }, { origin, ...ada.cookie })).status).toBe(201);
  const sw = async () => (await get("/s/fresh/service-worker.js", ada.cookie)).status;
  expect(await sw()).toBe(200); // the very next request after the 201
  expect(said.filter((m) => m.startsWith("404"))).toEqual([]);
  // a rebuild swaps the build folders while the browser polls for a new service worker
  const rebuilt = () => said.filter((m) => m.startsWith("site rebuilt")).length, before = rebuilt();
  expect((await post("/api/sync", {}, {})).status).toBe(200); // both spaces are rebuilt
  const until = Date.now() + 5000, seen = new Set<number>();
  do { seen.add(await sw()); await Bun.sleep(1); } while (rebuilt() < before + 2 && Date.now() < until);
  expect([...seen]).toEqual([200]);
  // the four ways to a 404, each in the journal
  const lines = () => said.filter((m) => m.startsWith("404 "));
  await get("/s/ghost/service-worker.js", ada.cookie);
  expect(lines().at(-1)).toContain("no such site");
  await get("/s/fresh/nothing-here", ada.cookie);
  expect(lines().at(-1)).toContain("not a file nor a route");
  const db = openAccounts(accountsFile(root));
  setSpace(db, "fresh", { visibility: "private" }); db.run("delete from space_members");
  await get("/s/fresh/service-worker.js", ada.cookie);
  expect(lines().at(-1)).toContain("not allowed");
  db.run("drop table spaces");
  await get("/s/fresh/service-worker.js", ada.cookie);
  expect(lines().at(-1)).toContain("store failed");
  db.close();
  expect(lines().every((m) => /^404 (GET|HEAD) \/s\/(ghost|fresh)\//.test(m))).toBe(true);
});

test("read-only: the space stays visible and searchable, every write to its wiki and raw is refused (409), the person's own data is not one", async () => {
  const { root, ada, bob, get, send, origin, said } = await manage();
  mkdirSync(join(root, "spaces/mine/inbox"), { recursive: true });
  const patch = (body: unknown) => send("PATCH", "/s/mine/api/space", body, { origin, ...ada.cookie });
  const verify = (method = "POST") => send(method, "/s/mine/api/verify", method === "POST" ? { id: "concepts/x" } : undefined, { origin, ...ada.cookie });
  const share = () => send("POST", "/s/mine/share/api", { url: "http://127.0.0.1:1/x" }, ada.cookie);
  expect((await verify("HEAD")).status).toBe(204);
  expect((await patch({ read_only: true })).status).toBe(200);
  expect((await verify("HEAD")).status).toBe(409); // the probe: no button, the site says why
  const refused = await verify();
  expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([409, expect.stringContaining("read-only")]);
  const shared = await share();
  expect([shared.status, await shared.text()]).toEqual([409, expect.stringContaining("read-only")]);
  expect(readdirSync(join(root, "spaces/mine/inbox"))).toEqual([]); // nothing was delivered
  // reading is as visible as its visibility says
  expect((await get("/s/mine/", ada.cookie)).status).toBe(200);
  expect((await get("/s/mine/", bob.cookie)).status).toBe(200);
  expect((await get("/s/mine/api/status", ada.cookie)).status).toBe(200);
  expect(await (await get("/api/spaces", ada.cookie)).json()).toMatchObject({ spaces: [{ name: "mine", read_only: true }, { name: "open", read_only: false }] });
  expect((await (await get("/s/mine/api/space", ada.cookie)).json() as { read_only: boolean }).read_only).toBe(true);
  // the person's own conversations and favorites are theirs, not the space's content
  const o = "http://localhost";
  expect((await send("POST", "/s/mine/api/conversations", { turns: [{ question: "q", answer: "a" }] }, { origin: o, ...ada.cookie })).status).toBe(201);
  expect((await send("PUT", "/s/mine/api/me/state", { favs: ["x"] }, { origin: o, ...ada.cookie })).status).toBe(200);
  expect((await send("PATCH", "/s/mine/api/space", { read_only: true }, { origin, ...bob.cookie })).status).toBe(403); // owners only
  // and back
  expect((await patch({ read_only: false })).status).toBe(200);
  expect((await verify("HEAD")).status).toBe(204);
  expect((await share()).status).toBe(200);
  expect(said.some((m) => m.includes("read-only"))).toBe(false);
});

test("read-only: what waits in a space's inbox/ is not taken in while it is read-only", async () => {
  const root = instance(["ro"], AUTH);
  mkdirSync(join(root, "spaces/ro/inbox"), { recursive: true });
  writeFileSync(join(root, "spaces/ro/inbox/waiting.url"), "http://127.0.0.1:1/x\n");
  const db = openAccounts(accountsFile(root)); setSpace(db, "ro", { read_only: true }); db.close();
  const { said } = await start(root);
  const until = Date.now() + 3000;
  while (!said.some((m) => m.startsWith("inbox:")) && Date.now() < until) await Bun.sleep(20);
  expect(said.find((m) => m.startsWith("inbox:"))).toContain("read-only");
  expect(readdirSync(join(root, "spaces/ro/inbox"))).toEqual(["waiting.url"]);
});

test("a space served alone (--space) is read-only too", async () => {
  const root = instance(["ro", "other"], AUTH);
  const db = openAccounts(accountsFile(root)); setSpace(db, "ro", { read_only: true }); db.close();
  const alone = await start(join(root, "spaces/ro"));
  expect((await alone.send("HEAD", "/api/verify")).status).toBe(409);
  expect((await alone.send("POST", "/api/verify", { id: "x" })).status).toBe(409);
  const other = await start(join(root, "spaces/other"));
  expect((await other.send("HEAD", "/api/verify")).status).toBe(204);
});

test("archiving right after a sync leaves no export or inbox writing into the moved folder", async () => {
  const { root, ada, post, send, origin } = await manage();
  expect((await post("/api/sync", {}, {})).status).toBe(200); // both spaces start to rebuild
  expect((await send("POST", "/s/mine/api/space/archive", { confirm: "mine" }, { origin, ...ada.cookie })).status).toBe(200);
  await Bun.sleep(400); // longer than the quiet time and a fake build
  expect(existsSync(join(root, "spaces/mine"))).toBe(false); // nothing recreated it
  expect((await send("POST", "/api/spaces/mine/restore", undefined, { origin, ...ada.cookie })).status).toBe(200); // so the name is free to restore
});

test("the title given at creation survives the archive and the restore, and the archived list carries it with what the space holds", async () => {
  const root = instance(["first"], ANYONE);
  const ada = person(root, "1");
  const { get, send, origin } = await start(root);
  const as = { origin, ...ada.cookie };
  const created = await send("POST", "/api/spaces", { name: "mine", title: "Mes notes", content: ["notes"] }, as);
  expect(created.status).toBe(201);
  const row = async (path: string, key: string) => ((await (await get(path, ada.cookie)).json()) as Record<string, { name: string; title: string | null; content?: string[] }[]>)[key]!.find((s) => s.name === "mine");
  expect(await row("/api/spaces", "spaces")).toMatchObject({ title: "Mes notes", content: ["notes"] });
  expect((await send("POST", "/s/mine/api/space/archive", { confirm: "mine" }, as)).status).toBe(200);
  expect(await row("/api/spaces/archived", "archived")).toMatchObject({ title: "Mes notes", content: ["notes"] });
  expect((await send("POST", "/api/spaces/mine/restore", undefined, as)).status).toBe(200);
  expect(await row("/api/spaces", "spaces")).toMatchObject({ title: "Mes notes", content: ["notes"] });
});

test("GET /api/search?spaces=…: each space the visitor may see is searched and the hits are fused; the others are dropped silently; several spaces are for a signed-in person", async () => {
  const root = instance(["open", "priv", "second"], { ...AUTH, default_space: "open" });
  const ada = person(root, "1"), bob = person(root, "2");
  hold(root, "priv", ada.id);
  const page = (space: string, name: string, title: string) => {
    mkdirSync(join(root, "spaces", space, "wiki/concepts"), { recursive: true });
    writeFileSync(join(root, "spaces", space, `wiki/concepts/${name}.md`), `---\ntype: Concept\ntitle: ${title}\ndescription: About the zebracorn.\ntags: [t]\nstatus: stable\n---\nThe zebracorn lives here.\n`);
  };
  page("open", "a", "Open zebracorn"); page("priv", "b", "Private zebracorn"); page("second", "c", "Second zebracorn");
  const { get, server } = await start(root);
  const find = async (qs: string, who?: Record<string, string>) => { const r = await get(`/api/search?q=zebracorn&${qs}`, who); return { status: r.status, body: (await r.json()) as { hits?: { space: string; id: string; title: string; type: string }[]; spaces?: string[]; error?: string } }; };
  const spacesOf = (b: { hits?: { space: string }[] }) => [...new Set(b.hits!.map((h) => h.space))].sort();
  // a signed-in person: every space they may see, ranked together, each hit says where it comes from
  const all = await find("spaces=all", ada.cookie);
  expect([all.status, all.body.spaces?.sort(), spacesOf(all.body)]).toEqual([200, ["open", "priv", "second"], ["open", "priv", "second"]]);
  expect(all.body.hits![0]).toMatchObject({ id: expect.stringMatching(/^concepts\//), type: "Concept", title: expect.stringContaining("zebracorn"), status: "stable" }); // the row's trust: the page's status (no review in these spaces: no `verified`)
  expect(all.body.hits![0]).not.toHaveProperty("verified");
  expect(JSON.stringify(all.body)).not.toContain("score");
  // the same request from someone who may not see the private space: it is not there, and nothing says it was asked for
  const bobAll = await find("spaces=all", bob.cookie);
  expect([bobAll.status, spacesOf(bobAll.body)]).toEqual([200, ["open", "second"]]);
  const dropped = await find("spaces=open,priv,ghost", bob.cookie);
  expect([dropped.status, dropped.body.spaces, spacesOf(dropped.body)]).toEqual([200, ["open"], ["open"]]);
  expect(JSON.stringify(dropped.body)).not.toMatch(/priv|ghost/);
  // nobody signed in: one named space is that space's own search (open as it is), several are refused whatever they hold
  expect((await find("spaces=open")).body.spaces).toEqual(["open"]);
  expect((await find("spaces=priv")).body).toEqual({ hits: [], spaces: [] });
  expect((await find("spaces=all")).status).toBe(401);
  expect((await find("spaces=open,second")).status).toBe(401);
  expect((await find("spaces=open,priv")).status).toBe(401);
  // bad requests, method, probe
  expect((await find("")).status).toBe(400);
  expect((await get("/api/search?spaces=all", ada.cookie)).status).toBe(400);
  expect((await get("/api/search?q=%20&spaces=all", ada.cookie)).status).toBe(400);
  expect((await fetch(`http://localhost:${server.port}/api/search?q=x&spaces=all`, { method: "POST", headers: { origin: `http://localhost:${server.port}`, ...ada.cookie } })).status).toBe(405);
  const r = await get("/api/search?q=zebracorn&spaces=all", ada.cookie);
  expect(r.headers.get("cache-control")).toBe("no-store");
  // the fusion itself: one ranking per space, reciprocal rank, a tie to the first space listed
  const { fuseSpaces } = await import("./search");
  expect(fuseSpaces([{ space: "a", hits: [{ t: 1 }, { t: 2 }] }, { space: "b", hits: [{ t: 3 }] }], 3).map((h) => [h.space, h.t])).toEqual([["a", 1], ["b", 3], ["a", 2]]);
});

test("multi-space: a path of the site from before the spaces leads to the default space (301, query kept), never the API nor a path that is no page", async () => {
  const root = instance(["a", "b"], { default_space: "b" });
  const { get, origin } = await start(root);
  const to = async (path: string) => { const r = await get(path); return [r.status, r.headers.get("location")] as const; };
  expect(await to("/wiki/p1/")).toEqual([301, "/s/b/wiki/p1/"]);
  expect(await to("/search/?q=context%20rot&x=1")).toEqual([301, "/s/b/search/?q=context%20rot&x=1"]);
  expect(await to("/account/invite/")).toEqual([301, "/s/b/account/invite/"]);
  expect(await to("/favicon.svg")).toEqual([301, "/s/b/favicon.svg"]);
  expect((await get("/wiki/p1/")).headers.get("cache-control")).toBe("no-store"); // it depends on who asks and on the default space of the day
  expect((await fetch(`${origin}/wiki/p1/`, { method: "HEAD", redirect: "manual" })).status).toBe(301);
  const followed = await fetch(`${origin}/wiki/p1/`);
  expect(await followed.text()).toBe("page p1 of /s/b");
  expect((await get("/wiki/missing/")).status).toBe(404); // not a page of the site
  expect((await get("/graph/")).status).toBe(404);
  expect((await get("/api/status")).status).toBe(404); // the API is the instance's: not redirected
  expect((await get("/api/anything")).status).toBe(404);
  expect((await get("/s/nope/wiki/p1/")).status).toBe(404);
  expect((await get("/s/b/wiki/p1/")).status).toBe(200);
  expect((await fetch(`${origin}/wiki/p1/`, { method: "POST", redirect: "manual" })).status).toBe(404);
});

test("multi-space: a legacy path with no default_space leads to the only space; several spaces without a default give a 404", async () => {
  const one = await start(instance(["veille"]));
  expect([(await one.get("/wiki/p1/")).status, (await one.get("/wiki/p1/")).headers.get("location")]).toEqual([301, "/s/veille/wiki/p1/"]);
  const two = await start(instance(["a", "b"]));
  expect((await two.get("/wiki/p1/")).status).toBe(404);
});

test("multi-space: a legacy path is a 404 for a visitor who may not see the default space, a redirect for one who may", async () => {
  const root = instance(["priv", "open"], { ...AUTH, default_space: "priv" });
  const ada = person(root, "ada"), bob = person(root, "bob");
  hold(root, "priv", ada.id);
  const { get } = await start(root);
  expect((await get("/wiki/p1/")).status).toBe(404);
  expect((await get("/wiki/p1/", bob.cookie)).status).toBe(404);
  const r = await get("/wiki/p1/", ada.cookie);
  expect([r.status, r.headers.get("location")]).toEqual([301, "/s/priv/wiki/p1/"]);
});

test("multi-space: the root /service-worker.js retires the old worker (scope /), a space keeps its own", async () => {
  const { get } = await start(instance(["a"]));
  const root = await get("/service-worker.js");
  expect(root.status).toBe(200);
  expect(root.headers.get("content-type")).toStartWith("text/javascript");
  expect(root.headers.get("cache-control")).toBe("no-store");
  const text = await root.text();
  expect(text).toContain("registration.unregister()");
  expect(text).toContain('"cortex-wiki:/:"'); // the root site's caches, never `cortex-wiki:/s/<name>/:`
  expect(text).not.toContain("fetch"); // no fetch handler: nothing is served from a cache meanwhile
  expect(await (await get("/s/a/service-worker.js")).text()).toBe("// sw of /s/a");
});

test("a legacy instance still serves its own service-worker.js at the root", async () => {
  const root = mkdtempSync(join(tmpdir(), "cortex-legacy-serve-"));
  writeFileSync(join(root, "cortex.json"), "{}");
  mkdirSync(join(root, "wiki"), { recursive: true });
  const { get } = await start(root);
  expect(await (await get("/service-worker.js")).text()).toBe("// sw of ");
});

// --- a question that reads several spaces (`POST /s/<space>/api/ask` with `spaces`) ---
const page = (root: string, space: string, id: string, title: string) => {
  mkdirSync(join(root, "spaces", space, "wiki/concepts"), { recursive: true });
  writeFileSync(join(root, "spaces", space, `wiki/concepts/${id}.md`), `---\ntype: Concept\ntitle: ${title}\n---\n\n${title}.\n`);
};
const asking = () => {
  const root = instance(["a", "b", "c"], { ...AUTH, client: "claude", site_ask: {} });
  page(root, "a", "idea", "Idea of a"); page(root, "b", "idea", "Idea of b"); page(root, "c", "other", "Other of c");
  const ada = person(root, "ada"), bob = person(root, "bob");
  hold(root, "b", ada.id); // b is private: ada's
  return { root, ada, bob };
};
type Asked = { spaces?: string[]; root: string; q: string };
const fake = (seen: Asked[]): AskFn => async (root, q, _h, _s, spaces) => {
  seen.push({ root, q, spaces });
  return { md: "See [A](/s/a/wiki/concepts/idea.md), [B](/s/b/wiki/concepts/idea.md#x), [C](/s/c/wiki/concepts/other.md), [no](/s/c/wiki/concepts/nope.md) and [bare](/wiki/concepts/idea.md)." };
};

test("ask across spaces: someone signed in reads the spaces they may see, the others are silently left out", async () => {
  const { root, ada, bob } = asking();
  const seen: Asked[] = [];
  const { server } = await start(root, false, fake(seen)), origin = server.port;
  const post = (body: object, who: Record<string, string> = {}) => fetch(`http://localhost:${origin}/s/a/api/ask`, { method: "POST", headers: { "content-type": "application/json", origin: `http://localhost:${origin}`, ...who }, body: JSON.stringify(body) });
  expect((await post({ q: "why", spaces: ["a", "c"] })).status).toBe(401); // several spaces: for someone signed in
  expect((await post({ q: "why", spaces: "all" })).status).toBe(401);
  expect(seen).toEqual([]);

  const r = await post({ q: "why", spaces: ["a", "b", "c"] }, ada.cookie);
  expect(r.status).toBe(200);
  expect(seen).toEqual([{ root: join(root, "spaces/a"), q: "why", spaces: ["a", "b", "c"] }]);
  const body = await r.json() as { segments: { html: string }[]; cited: string[]; refs: { space: string; id: string; title: string }[]; retained: string[] };
  const html = body.segments.map((x) => x.html).join("");
  expect(html).toContain('href="/s/a/wiki/concepts/idea/"');
  expect(html).toContain('href="/s/b/wiki/concepts/idea/#x"'); // the same id in two spaces: two pages
  expect(html).toContain('href="/s/c/wiki/concepts/other/"');
  expect(html).not.toContain("nope/"); // a page that does not exist, and a link with no space: never a link
  expect(html).not.toContain('href="/wiki/');
  expect((html.match(/missing-link/g) ?? []).length).toBe(2);
  expect(body.refs).toEqual([{ space: "a", id: "concepts/idea", title: "Idea of a" }, { space: "b", id: "concepts/idea", title: "Idea of b" }, { space: "c", id: "concepts/other", title: "Other of c" }]);
  expect(body.cited).toEqual(["concepts/idea"]); // the ids of the space the question was asked in: what the conversation saves
  expect(body.retained).toEqual([]);

  seen.length = 0;
  const b = await post({ q: "why", spaces: ["a", "b", "c"] }, bob.cookie); // b is private and bob is not a member
  expect(b.status).toBe(200);
  expect(seen[0]!.spaces).toEqual(["a", "c"]);
  const hb = ((await b.json()) as { segments: { html: string }[]; refs: unknown[] });
  expect(hb.segments.map((x) => x.html).join("")).not.toContain('href="/s/b/'); // what b held does not come back through a citation either
  expect(hb.refs).toHaveLength(2);
  seen.length = 0;
  await post({ q: "why", spaces: "all" }, bob.cookie);
  expect(seen[0]!.spaces).toEqual(["a", "c"]);
  await post({ q: "why", spaces: ["a", "ghost", "c"] }, bob.cookie); // an unknown space is dropped the same way
  expect(seen[1]!.spaces).toEqual(["a", "c"]);
  seen.length = 0;
  expect((await post({ q: "why", spaces: ["b"] }, bob.cookie)).status).toBe(400); // nothing left to read: not an answer from nothing
  expect((await post({ q: "why", spaces: ["ghost", "b"] }, bob.cookie)).status).toBe(400);
  expect((await post({ q: "why", spaces: "everything" }, bob.cookie)).status).toBe(400);
  expect((await post({ q: "why", spaces: [1] }, bob.cookie)).status).toBe(400);
  expect(seen).toEqual([]);
  // one space of the list alone, signed out: that space's own question, open as it is
  expect((await post({ q: "why", spaces: ["c"] })).status).toBe(200);
  expect(seen[0]!.spaces).toEqual(["c"]);
  // the space the question is asked in, alone, is the ordinary question
  seen.length = 0;
  await post({ q: "why", spaces: ["a"] });
  expect(seen[0]!.spaces).toBeUndefined();
  await post({ q: "why" });
  expect(seen[1]!.spaces).toBeUndefined();
  // not from another site
  expect((await fetch(`http://localhost:${origin}/s/a/api/ask`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ q: "why", spaces: "all" }) })).status).toBe(403);
});

test("ask across spaces: a saved answer is drawn again with the spaces its reader may see", async () => {
  const { root, ada, bob } = asking();
  const { server } = await start(root, false, fake([]));
  const render = (who: Record<string, string>, answers: string[]) => fetch(`http://localhost:${server.port}/s/a/api/ask/render`, { method: "POST", headers: { "content-type": "application/json", origin: `http://localhost:${server.port}`, ...who }, body: JSON.stringify({ answers }) }).then((r) => r.json() as Promise<{ answers: { segments: { html: string }[]; refs?: unknown[] }[] }>);
  const md = "See [B](/s/b/wiki/concepts/idea.md) and [C](/s/c/wiki/concepts/other.md).";
  const mine = (await render(ada.cookie, [md])).answers[0]!.segments.map((x) => x.html).join("");
  expect(mine).toContain('href="/s/b/wiki/concepts/idea/"');
  const his = (await render(bob.cookie, [md])).answers[0]!.segments.map((x) => x.html).join("");
  expect(his).not.toContain('href="/s/b/');
  expect(his).toContain('href="/s/c/wiki/concepts/other/"');
  // an answer of one space keeps its own links
  expect((await render(ada.cookie, ["See [A](/wiki/concepts/idea.md)."])).answers[0]!.segments.map((x) => x.html).join("")).toContain("idea/");
  // one that mixes both forms (a conversation that changed scope) was written for one space: its links with no space are that space's
  const mixed = (await render(ada.cookie, ["See [A](/wiki/concepts/idea.md) and [B](/s/b/wiki/concepts/idea.md)."])).answers[0]!.segments.map((x) => x.html).join("");
  expect(mixed).toContain('href="wiki/concepts/idea/"');
  expect(mixed).toContain('href="/s/b/wiki/concepts/idea/"');
  expect(mixed).not.toContain("missing-link");
});
