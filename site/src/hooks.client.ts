import type { ClientInit } from "@sveltejs/kit";
import { ensureAppSpace } from "#lib/app-space.js";

// The app (bundled site, instance chosen at runtime) knows its space before the first page reads anything (app-space.ts). Nothing on the web.
export const init: ClientInit = async () => { await ensureAppSpace(); };
