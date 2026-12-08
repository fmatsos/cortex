import { mirrorJson } from "#lib/server/site-api.js";

// The static mirror of `GET /api/site/paths/<slug>`: prerendered for the paths that `paths/[slug]` lists. Only `GET`, see `pages/[...id].json`.
export const GET = ({ params }) => mirrorJson(`paths/${params.slug}`);
