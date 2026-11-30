import pkg from "../package.json";
import { SITE_API } from "./site-api";

/** Bump on a breaking change of the API the mobile app uses; the server stays compatible with the last two minor versions of the app. */
export const API_VERSION = 1;

/** The origins of the mobile app's WebView (Capacitor: Android `https://localhost`, iOS `capacitor://localhost`, a dev build `http://localhost`). Never `*`. The app signs in with a Bearer token, not a cookie (account-api.ts). */
export const APP_ORIGINS = ["https://localhost", "capacitor://localhost", "http://localhost"];
/** The request's Origin when it is the app's, else undefined. */
export const appOrigin = (h: Headers): string | undefined => { const o = h.get("origin"); return o && APP_ORIGINS.includes(o) ? o : undefined; };

/** The token of an `Authorization: Bearer <token>` header (the app's session), else undefined. */
export const bearerOf = (h: Headers): string | undefined => /^Bearer +(\S+)$/i.exec(h.get("authorization") ?? "")?.[1];

/** What the app calls: `/api/*` and `/share/api`, at the root or under a space (`/s/<name>/…`). */
const API_PATH = /^(?:\/s\/[a-z0-9][a-z0-9-]{0,39})?\/(?:api\/|share\/api$)/;
export const isApiPath = (pathname: string) => API_PATH.test(pathname);

/** `GET /api/version`: what the app compares with its own `APP_API` (`site`: the contract of `/api/site`, `APP_SITE`). No account, never cached. */
export function versionRoute(req: Request): Response {
  const headers = { "cache-control": "no-store" };
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers });
  return Response.json({ version: pkg.version, api: API_VERSION, site: SITE_API }, { headers });
}

/** The answer to the app's preflight: the methods and the headers the site uses (`if-none-match`: the app sets it itself on `/api/site`, and a script-set conditional request is not CORS-safelisted). */
export const preflight = (origin: string): Response =>
  new Response(null, { status: 204, headers: {
    "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "Origin",
    "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE", "access-control-allow-headers": "content-type, authorization, if-none-match", "access-control-max-age": "600",
  } });

/** The response with the CORS headers of an allowed origin (`x-ask-history-turns`: read by the site from the assistant's probe; `etag` and `retry-after`: read by the app from `/api/site`). */
export function withCors(res: Response, origin: string): Response {
  const headers = new Headers(res.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-expose-headers", "x-ask-history-turns, etag, retry-after");
  headers.append("vary", "Origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
