import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { API_VERSION, APP_ORIGINS } from "./app-api";
import { sameOrigin, serve } from "./serve";

// What the mobile app (a WebView on its own origin) needs from `cortex serve`: `GET /api/version`, and CORS for its origins only.
const dir = mkdtempSync(join(tmpdir(), "cortex-app-"));
const exporter = join(dir, "export.ts");
writeFileSync(exporter, `import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync(Bun.argv[2]!, { recursive: true }); writeFileSync(Bun.argv[2] + "/index.html", "site");`);

const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.stop(true)); });
const start = async () => {
  const root = mkdtempSync(join(tmpdir(), "cortex-app-root-"));
  mkdirSync(join(root, "wiki"), { recursive: true });
  writeFileSync(join(root, "cortex.json"), "{}");
  const server = await serve(root, { port: 0, sync: false, reviewer: "t", say: () => {}, settleMs: 5, embeddings: async () => undefined, exportCmd: (_, out) => [process.execPath, exporter, out] });
  servers.push(server);
  return `http://localhost:${server.port}`;
};
const markdown = (at: string, origin: string) => fetch(`${at}/api/markdown`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ md: "# a" }) });

test("GET /api/version answers the package version and the API version, with no account and no cache", async () => {
  const at = await start();
  const r = await fetch(`${at}/api/version`);
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ version: pkg.version, api: API_VERSION });
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(r.headers.get("access-control-allow-origin")).toBeNull(); // no Origin: nothing to allow
  expect((await fetch(`${at}/api/version`, { method: "POST" })).status).toBe(405);
});

test("an app origin gets the CORS headers on the API (the version, a POST, the share route), the others get none", async () => {
  const at = await start();
  for (const origin of APP_ORIGINS) {
    const v = await fetch(`${at}/api/version`, { headers: { origin } });
    expect([v.headers.get("access-control-allow-origin"), v.headers.get("access-control-allow-credentials"), v.headers.get("vary")]).toEqual([origin, "true", "Origin"]);
    const p = await markdown(at, origin);
    expect(p.status).toBe(200); // the origin check lets the app in
    expect(p.headers.get("access-control-allow-origin")).toBe(origin);
    expect((await fetch(`${at}/share/api`, { method: "POST", headers: { origin } })).headers.get("access-control-allow-origin")).toBe(origin);
  }
  const page = await fetch(`${at}/`, { headers: { origin: "https://localhost" } });
  expect(page.headers.get("access-control-allow-origin")).toBeNull(); // the pages are not the API
  for (const origin of ["https://evil.example", "null", "http://localhost:3000"]) {
    const v = await fetch(`${at}/api/version`, { headers: { origin } });
    expect([v.status, v.headers.get("access-control-allow-origin"), v.headers.get("access-control-allow-credentials")]).toEqual([200, null, null]);
  }
});

test("a cross-origin POST from another origin is still refused (403, no CORS headers); the preflight of an app origin answers 204", async () => {
  const at = await start();
  const evil = await markdown(at, "https://evil.example");
  expect(evil.status).toBe(403);
  expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  expect((await markdown(at, "null")).status).toBe(403);
  const pre = await fetch(`${at}/api/markdown`, { method: "OPTIONS", headers: { origin: "capacitor://localhost", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  expect(pre.status).toBe(204);
  expect(pre.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
  expect(pre.headers.get("access-control-allow-credentials")).toBe("true");
  expect(pre.headers.get("vary")).toBe("Origin");
  expect(pre.headers.get("access-control-allow-methods")).toContain("POST");
  expect(pre.headers.get("access-control-allow-headers")).toBe("content-type");
  const space = await fetch(`${at}/s/pro/api/ask`, { method: "OPTIONS", headers: { origin: "https://localhost" } });
  expect([space.status, space.headers.get("access-control-allow-origin")]).toEqual([204, "https://localhost"]); // a space's API too
  const other = await fetch(`${at}/api/markdown`, { method: "OPTIONS", headers: { origin: "https://evil.example" } });
  expect(other.headers.get("access-control-allow-origin")).toBeNull();
});

test("sameOrigin lets the app's origins through and still refuses the rest", () => {
  for (const origin of APP_ORIGINS) expect(sameOrigin(new Headers({ host: "wiki.lan", origin }))).toBe(true);
  expect(sameOrigin(new Headers({ host: "wiki.lan", origin: "https://localhost.evil.example" }))).toBe(false);
  expect(sameOrigin(new Headers({ host: "wiki.lan", origin: "http://localhost:3000" }))).toBe(false);
});
