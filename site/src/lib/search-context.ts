import { passageQuery } from "./query";
import type { Scope } from "./space-search";

/**
 * Where a search looks, as the address says it (`/search/?q=…&spaces=all` or `&spaces=a,b`; no `spaces`: this space). No SvelteKit here
 * (testable by bun test): the page gives the route and the base path.
 */
export type SearchContext = { scope: Scope; picked: string[] };
export const HERE: SearchContext = { scope: "current", picked: [] };

/** The scope of an address. `known`: the names of the spaces the visitor has, once they are loaded; what is not among them is dropped (the server checks access anyway). */
export function contextOf(params: URLSearchParams, known?: string[]): SearchContext {
	const raw = (params.get("spaces") ?? "").trim();
	if (!raw) return HERE;
	if (raw === "all") return { scope: "all", picked: [] };
	const names = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
	return known ? validContext({ scope: "set", picked: names }, known) : { scope: "set", picked: names };
}

/** The value of `spaces=` for a scope (undefined: this space, nothing to write). A choice with no space picked yet is not written. */
export function spacesParam(c: SearchContext): string | undefined {
	if (c.scope === "all") return "all";
	return c.scope === "set" && c.picked.length ? c.picked.map(encodeURIComponent).join(",") : undefined;
}

/** `?q=…` and, beyond this space, `&spaces=…`: the one way to write a search address (empty when there is neither). */
export const searchQuery = (q: string, c: SearchContext = HERE): string => {
	const sp = spacesParam(c);
	const parts = [q ? `q=${encodeURIComponent(q)}` : "", sp ? `spaces=${sp}` : ""].filter(Boolean);
	return parts.length ? `?${parts.join("&")}` : "";
};

/** A scope that names spaces, once the visitor's spaces are known: what they do not have is dropped; nothing left is this space. A choice not yet made (set, none picked) stays. */
export const validContext = (c: SearchContext, known: string[]): SearchContext => {
	if (c.scope !== "set" || !c.picked.length) return c;
	const picked = c.picked.filter((n) => known.includes(n));
	return picked.length ? { scope: "set", picked } : HERE;
};

/** Do two scopes write the same address? (`set` with nothing picked yet is written as this space, as the address cannot tell them apart) */
export const sameContext = (a: SearchContext, b: SearchContext): boolean => spacesParam(a) === spacesParam(b);

/**
 * The root of the server a multi-space site is mounted on: the base of a space's export (`/s/<name>`, `CORTEX_SITE_BASE`) without that
 * mount ("" on a plain server). The other spaces' sites live beside this one, under the same root.
 */
export const rootOf = (base: string): string => base.replace(/\/s\/[a-z0-9][a-z0-9-]*$/, "").replace(/\/$/, "");

/**
 * A return address from the address of an article (`back=`): a path of this origin that leads to a space's site (`<root>/s/…`) or to this
 * site's own base. Anything else (another origin, a scheme, `//`, a backslash, a control character) is ignored.
 * `allowed`: the prefixes a path may start with.
 */
export function safeBack(raw: string | null | undefined, allowed: string[] = ["/s/"]): string | undefined {
	if (!raw || raw.length > 2000 || /[\\\u0000-\u001f\u007f]/.test(raw)) return undefined;
	if (!raw.startsWith("/") || raw.startsWith("//")) return undefined;
	if (raw.split(/[?#]/, 1)[0]!.includes("//")) return undefined;
	return allowed.filter((p) => p.startsWith("/") && p.length > 1).some((p) => raw.startsWith(p)) ? raw : undefined;
}

/**
 * A page of a space (its own site, beside this one under the server's `root`: a full page load), opened with what the search looked for (`?q=`, the
 * article highlights it) and the way back to the results (`back=`, the address of the search page with its scope).
 */
export function hitHref(h: { space: string; id: string }, o: { root?: string; q?: string; back?: string } = {}): string {
	const pq = passageQuery(o.q ?? "");
	const params = [pq ? `q=${encodeURIComponent(pq)}` : "", o.back ? `back=${encodeURIComponent(o.back)}` : ""].filter(Boolean).join("&");
	return `${o.root ?? ""}/s/${h.space}/wiki/${h.id}/${params ? `?${params}` : ""}`;
}
