import { mirrorJson } from "#lib/server/site-api.js";

// The static mirror of `GET /api/site/maintenance`, the whole list (docs/SITE-API.md, section 4). Only `GET`, no `entries` and no `prerender`: see `pages/[...id].json`.
export const GET = () => mirrorJson("maintenance");
