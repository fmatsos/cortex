import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountsFile, addSpaceMember, createSession, openAccounts, randomToken, sha256, upsertUser } from "./accounts";
import { serve } from "./serve";

// `GET` and `DELETE /api/inbox` of `cortex serve`: the entries stuck in inbox/ with the reason of their last failure, and their removal.
const SECRET = "CORTEX_GITHUB_CLIENT_SECRET";
let saved: string | undefined;
beforeAll(() => { saved = process.env[SECRET]; process.env[SECRET] = "s"; });
afterAll(() => { if (saved === undefined) delete process.env[SECRET]; else process.env[SECRET] = saved; });
const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.stop(true)); });

test("GET /api/inbox lists the stuck entries with their failure, DELETE removes one with its side files; refused to anonymous and cross-origin", async () => {
  const root = mkdtempSync(join(tmpdir(), "cortex-inbox-serve-"));
  writeFileSync(join(root, "cortex.json"), JSON.stringify({ auth: { public_urls: ["http://localhost"], github: { client_id: "x", allow: [1] } } }));
  const space = join(root, "spaces/mine");
  mkdirSync(join(space, "wiki"), { recursive: true }); writeFileSync(join(space, "wiki/index.md"), "index\n");
  const refuser = Bun.serve({ port: 0, fetch: () => new Response("no", { status: 403 }) });
  mkdirSync(join(space, "inbox"));
  writeFileSync(join(space, "inbox/partage-1.url"), `${refuser.url}page extra\n`);
  writeFileSync(join(space, "inbox/partage-1.url.note"), "ma note\n");
  writeFileSync(join(space, "inbox/urls.txt"), "");
  const db = openAccounts(accountsFile(root)), user = upsertUser(db, "github", "1", "ada", null, Date.now()), token = randomToken();
  createSession(db, user.id, sha256(token), Date.now(), 86_400_000); addSpaceMember(db, "mine", user.id, "member"); db.close();
  const cookie = { cookie: `cortex_session=${token}` };
  const server = await serve(root, { port: 0, sync: false, reviewer: "t", say: () => {}, settleMs: 5, embeddings: async () => undefined, exportCmd: (_, out) => [process.execPath, "-e", `const fs = require("fs"); fs.mkdirSync(process.argv[1], { recursive: true }); fs.writeFileSync(process.argv[1] + "/index.html", "site")`, out] });
  servers.push(server);
  const origin = `http://localhost:${server.port}`, url = `${origin}/s/mine/api/inbox`;
  type List = { items: { name: string; kind?: string; url?: string; reason?: string; since: string }[] };
  try {
    expect((await fetch(url)).status).toBe(401);
    // the start-up ingest tries the share: wait for its failure to be known
    let list: List = { items: [] };
    for (let i = 0; i < 300 && !list.items[0]?.reason; i++) { list = (await (await fetch(url, { headers: cookie })).json()) as List; await Bun.sleep(20); }
    expect(list.items).toHaveLength(1); // the note and urls.txt are not entries
    expect(list.items[0]).toMatchObject({ name: "partage-1.url", kind: "url", url: refuser.url + "page" });
    expect(list.items[0]!.reason).toContain("403");
    expect(Number.isNaN(Date.parse(list.items[0]!.since))).toBe(false);
    const del = (name: string, headers: Record<string, string>) => fetch(`${url}?name=${encodeURIComponent(name)}`, { method: "DELETE", headers });
    expect((await del("partage-1.url", { cookie: cookie.cookie })).status).toBe(403); // no Origin
    expect((await del("partage-1.url", { origin: "http://evil.example", ...cookie })).status).toBe(403);
    expect((await del("../cortex.json", { origin, ...cookie })).status).toBe(400);
    expect((await del("partage-1.url.note", { origin, ...cookie })).status).toBe(400);
    expect((await del("nope.url", { origin, ...cookie })).status).toBe(404);
    const ok = await del("partage-1.url", { origin, ...cookie });
    expect([ok.status, await ok.json()]).toEqual([200, { items: [] }]);
    expect(existsSync(join(space, "inbox/partage-1.url")) || existsSync(join(space, "inbox/partage-1.url.note"))).toBe(false);
  } finally { refuser.stop(true); }
});
